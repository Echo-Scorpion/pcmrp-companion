"""Make a one-time, password-protected download from an authorized retained PDF."""

import base64
from hashlib import sha256
from io import BytesIO
from secrets import token_urlsafe
from threading import BoundedSemaphore
from typing import Annotated, Literal

from pydantic import ConfigDict, Field, SecretStr, field_validator, model_validator
from pypdf import PdfReader, PdfWriter

from . import sop_approval_pdfs, sop_copies, sop_lifecycle, sop_sites
from .api_contract import Revision
from .lean_values import LeanBody, LeanConflict, LeanId, LeanResponse
from .sop_access import require_reader
from .sop_approval_values import SopApprovalPdfsQuery, SopApprovalPdfState, SopApprovalVolume
from .sop_copy_values import CopyId, Pages, SopCopyQuery, SopCopyState
from .sop_values import SopDigest
from .systems import require_system

MAX_ORIGINAL = 8 * 1024 * 1024
# Allow the PDF writer to add the encryption dictionary and per-stream padding.
MAX_PROTECTED = 9 * 1024 * 1024
_WRITER = BoundedSemaphore(1)


def _check_password(secret: SecretStr):
    # Use the same printable subset on desktop and offline PDF readers.
    value = secret.get_secret_value()
    if not (12 <= len(value) <= 64 and value.isascii() and value.isprintable() and value == value.strip()):
        raise ValueError("Enter a file password")
    return secret


class SopProtectedQuery(LeanBody):
    model_config = ConfigDict(hide_input_in_errors=True)
    procedure_id: LeanId
    revision: Revision
    copy_id: CopyId | None = None
    file: SopApprovalVolume | None = None
    expected_state: SopCopyState | SopApprovalPdfState
    original_sha256: SopDigest
    password: SecretStr = Field(exclude=True, repr=False)

    @field_validator("password")
    @classmethod
    def downloadable_password(cls, secret):
        return _check_password(secret)

    @model_validator(mode="after")
    def reviewed_selection(self):
        if (self.copy_id is None) == (self.file is None) or isinstance(self.expected_state, SopCopyState) != (
            self.copy_id is not None
        ):
            raise ValueError("Select one reviewed file")
        return self


class SopProtectedPdf(LeanResponse):
    procedure_id: LeanId
    revision: Revision
    copy_id: CopyId | None = Field(default=None, exclude_if=lambda value: value is None)
    file: SopApprovalVolume | None = Field(default=None, exclude_if=lambda value: value is None)
    original_sha256: SopDigest
    algorithm: Literal["AES-256"]
    sha256: SopDigest
    size: Annotated[int, Field(ge=1, le=MAX_PROTECTED)]
    pages: Pages
    data: str = Field(repr=False, max_length=(MAX_PROTECTED + 2) // 3 * 4)


class _Download(BytesIO):
    def write(self, data):
        if self.tell() + len(data) > MAX_PROTECTED:
            raise ValueError("Protected file too large")
        return super().write(data)


def protect(raw: bytes, secret: SecretStr) -> tuple[bytes, int]:
    try:
        _check_password(secret)
        if len(raw) > MAX_ORIGINAL or not raw.startswith(b"%PDF-") or not raw.rstrip().endswith(b"%%EOF"):
            raise ValueError
        document = PdfReader(BytesIO(raw), strict=True)
        if document.is_encrypted or not 1 <= len(document.pages) <= 64:
            raise ValueError
        pages = len(document.pages)
        with _Download() as output:
            writer = PdfWriter(clone_from=document, strict=True)
            # Older station masters may declare PDF 1.3. Advertise the protected
            # derivative's modern encryption level without rewriting the master.
            writer.pdf_header = "%PDF-2.0"
            writer.encrypt(secret.get_secret_value(), owner_password=token_urlsafe(32), algorithm="AES-256")
            writer.write(output)
            output.seek(0)
            check = PdfReader(output, strict=True)
            if (
                not check.is_encrypted
                or check.trailer["/Encrypt"]["/R"] != 6
                or check.trailer["/Encrypt"]["/Length"] != 256
                or not check.decrypt(secret.get_secret_value())
                or len(check.pages) != pages
            ):
                raise ValueError
            return output.getvalue(), pages
    except Exception:
        # No library diagnostic, password, request or clear copy can become a reply.
        raise LeanConflict("sop_copy_pdf") from None


def _original(db, actor, query: SopProtectedQuery, role):
    require_reader(db, actor, role, query.procedure_id, output=True)
    selected = dict(procedure_id=query.procedure_id, revision=query.revision)
    if query.file:
        selected["file"] = query.file
        original = sop_approval_pdfs.read(
            db, actor, SopApprovalPdfsQuery(expected_context=query.expected_context, **selected), role
        )
        item = original["items"][0]
    else:
        selected["copy_id"] = query.copy_id
        original = sop_copies.read(db, actor, SopCopyQuery(expected_context=query.expected_context, **selected), role)
        item = original
    if item["sha256"] != query.original_sha256 or original["state"] != query.expected_state.model_dump():
        raise LeanConflict("stale_lean")
    return selected, item.get("pages"), original["data"]


def prepare(store, actor, query: SopProtectedQuery):
    # Bound parser memory and release the read snapshot before doing CPU work. The
    # normal endpoint dispatch below then sees changes made during encryption.
    with store.transaction(write=False) as db:
        role = require_system(db, actor, "procedures", supervise=True)
        sop_sites.authorize(db, actor, role, query)
        if query.copy_id:
            sop_lifecycle.active(db, query.procedure_id)
        _, expected_pages, data = _original(db, actor, query, role)
    if not _WRITER.acquire(blocking=False):
        raise LeanConflict("sop_copy_busy")
    try:
        protected, pages = protect(base64.b64decode(data, validate=True), query.password)
    finally:
        _WRITER.release()
    if expected_pages is not None and expected_pages != pages:
        raise LeanConflict("sop_copy_pdf")
    return protected, pages


def read(db, actor, query: SopProtectedQuery, role, prepared):
    # The second, fresh read must still allow the exact original and disposition.
    selected, expected_pages, _ = _original(db, actor, query, role)
    protected, pages = prepared
    if expected_pages is not None and expected_pages != pages:
        raise LeanConflict("sop_copy_pdf")
    return dict(
        **selected,
        original_sha256=query.original_sha256,
        algorithm="AES-256",
        sha256=sha256(protected).hexdigest(),
        size=len(protected),
        pages=pages,
        data=base64.b64encode(protected).decode("ascii"),
    )

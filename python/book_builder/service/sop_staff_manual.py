"""A stable staff link resolves the current approval under the scanning employee's own grants."""

from base64 import b64decode
from io import BytesIO
from zipfile import BadZipFile, ZipFile

from pydantic import model_validator

from . import controlled_read, sop_access, sop_sources
from .api_contract import Digest, DocumentNotFound, Revision
from .controlled_values import WORD_MIME, Code, ControlledContentQuery, ControlledFile
from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, LeanResponse, scan_grid
from .store import StoreConflict
from .systems import employee_systems, require_system


class SopStaffManualQuery(LeanBody):
    procedure_id: LeanId
    expected_revision: Revision | None = None
    expected_sha256: Digest | None = None

    @model_validator(mode="after")
    def exact_match(self):
        if (self.expected_revision is None) != (self.expected_sha256 is None):
            raise ValueError("Read the current approval before asking for the file")
        return self


class SopStaffManual(LeanResponse):
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    code: Code
    document_revision: Revision
    file: ControlledFile
    can_export: bool
    data_base64: str | None = None
    paragraphs: tuple[str, ...] | None = None


def offer(key):
    from .skills_station import training_origin

    origin = training_origin()
    if not origin:
        return {}
    url = f"{origin}/training/#manual={key}"
    # Stay within the existing station printer's 57-module symbol limit even on long host names.
    if len(url) > 160:
        return {}
    return {"staff_manual_url": url, "staff_manual_grid": scan_grid(url)}


def _text(encoded):
    """Optional reading aid for a validated DOCX. Never interpret fields, links or HTML."""
    from .controlled_word import DOCUMENT, MAIN, xml_tree

    try:
        with ZipFile(BytesIO(b64decode(encoded, validate=True))) as package:
            if package.getinfo(MAIN).file_size > 8 * 1024 * 1024:
                return None
            tree = xml_tree(package.read(MAIN))
    except (KeyError, ValueError, BadZipFile, SyntaxError):
        return None
    result = []
    remaining = 180_000
    for paragraph in tree.iter(DOCUMENT + "p"):
        text = "".join(child.text or "" for child in paragraph.iter(DOCUMENT + "t")).strip()
        if text:
            remaining -= len(text)
            if remaining < 0 or len(result) >= 4096:
                return None
            result.append(text)
    return tuple(result) or None


def read(db, actor, query, role):
    from . import lean_instructions

    key = query.procedure_id
    require_system(db, actor, "documents")
    sop_access.require_reader(db, actor, role, key)
    access = employee_systems(db, actor, role)
    current = lean_instructions._latest(db, key, approved=True)
    if not current or not offer(key) or lean_instructions._library_held(db, key):
        raise LeanConflict("lean_missing")
    content = lean_instructions._content(db, key, current.revision)
    visible = sop_sources.for_read(db, content, current, access, current_revision=current.revision)
    manual = visible.get("manual")
    if not manual:
        raise LeanConflict("lean_missing")
    if query.expected_revision and (
        query.expected_revision != current.revision or query.expected_sha256 != manual.sha256
    ):
        raise LeanConflict("stale_lean")
    # The staff request cannot name a document. It must resolve through the same
    # current source association as the desktop, including withdrawals and permissions.
    row = db.execute(
        "SELECT definition FROM companion_service.controlled_publications "
        "WHERE system_id='documents' AND code=%s AND revision=%s AND file_sha256=%s",
        (manual.code, int(manual.revision), manual.sha256),
    ).fetchone()
    file = controlled_read.definition(row).file if row else None
    if not file or file.sha256 != manual.sha256 or file.media_type not in (WORD_MIME, "application/pdf"):
        raise LeanConflict("lean_missing")
    response = {
        "procedure_id": key,
        "revision": current.revision,
        "title": content.title,
        "station": content.station,
        "code": manual.code,
        "document_revision": manual.revision,
        "file": file,
        "can_export": sop_access.reader_print(db, "procedures" in access.supervised),
    }
    if not query.expected_revision:
        return response
    exact = ControlledContentQuery(
        expected_context=query.expected_context, code=manual.code, revision=manual.revision, sha256=manual.sha256
    )
    try:
        original = controlled_read.content(db, {"contract": "companion-v1", "context": query.expected_context}, exact)
    except (DocumentNotFound, StoreConflict) as error:
        raise LeanConflict("lean_missing") from error
    if original.file != file:
        raise LeanConflict("lean_missing")
    response["data_base64"] = original.data_base64
    if file.media_type == WORD_MIME:
        response["paragraphs"] = _text(original.data_base64)
    return response

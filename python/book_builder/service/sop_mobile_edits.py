"""One author, one staff ticket, one saved source. Edits always create a new draft."""

import base64
from typing import NamedTuple

from pydantic import Field, model_validator

from . import lean_instructions, sop_capture, sop_handoff, sop_media, sop_review, sop_routing, sop_sites
from .api_contract import Revision
from .lean_procedures import ProcedureContent, ProcedureStatus, SaveProcedure
from .lean_values import LeanBody, LeanConflict, LeanResponse
from .policy_values import Identity
from .sop_capture_values import Part, SopCapturePiece, SopCaptureScope, Ticket
from .sop_values import SopDigest


class SopMobileSourceQuery(LeanBody):
    ticket: Ticket
    sha256: SopDigest | None = None
    part: Part | None = None

    @model_validator(mode="after")
    def transfer(self):
        if bool(self.sha256) != (self.part is not None):
            raise ValueError("Request the revision or a single part of one attachment")
        return self


class SopMobileSource(LeanResponse):
    expected_revision: Revision
    expected_status: ProcedureStatus
    content: ProcedureContent | None = Field(default=None, exclude_if=lambda value: value is None)
    approvers: tuple[Identity, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    piece: SopCapturePiece | None = Field(default=None, exclude_if=lambda value: value is None)


class Edition(NamedTuple):
    pair: str
    scope: SopCaptureScope
    previous: ProcedureContent
    saved: str | None
    role: str


def prepare(db, actor, role, command):
    # Receipts are private to the same supervisor and still require the live
    # pairing, site and document access. Only the exact command can replay.
    pair, scope, previous, saved = sop_capture.edit_pair(db, actor, role, command)
    if saved and not isinstance(command, SaveProcedure):
        raise LeanConflict("sop_pair")
    return Edition(pair, scope, previous, saved, role)


def _review(db, edit):
    key, revision = edit.scope.procedure_id, edit.scope.expected_revision
    policy = sop_routing.snapshot(db, key, revision)
    assigned, invite = sop_handoff.for_review(db, key, revision, sop_review.routing(db, key, revision))
    handoff = None
    if invite:
        handoff = sop_handoff.SopHandoff(
            contributors=tuple(member.sid for member in invite.contributors),
            note=invite.note,
            ordered=invite.ordered,
        )
    # The new preview must come from the current policy. Never turn a
    # frozen pool of eligible people into a list of fixed signatures.
    if policy and policy.pool_preview:
        return (), handoff, True
    return tuple(person.sid for person in assigned), handoff, False


def _piece(db, previous, query):
    media = next((item for step in previous.steps for item in step.media if item.sha256 == query.sha256), None)
    start = query.part * sop_media.CHUNK
    if not media or start >= media.size:
        raise LeanConflict("sop_media")
    # Stored media are immutable and validated on binding. Recheck the entire
    # retained digest in PostgreSQL while returning only the requested range:
    # an 8 MiB clip can take 47 reads. The phone verifies the reassembled file
    # before decoding, and bind_media verifies it again in the save transaction.
    block = db.execute(
        "SELECT substring(bytes FROM %s FOR %s) AS piece FROM companion_service.sop_media "
        "WHERE sha256=%s AND octet_length(bytes)=%s AND encode(sha256(bytes),'hex')=sha256",
        (start + 1, sop_media.CHUNK, media.sha256, media.size),
    ).fetchone()
    if not block or len(block["piece"]) != min(sop_media.CHUNK, media.size - start):
        raise LeanConflict("sop_media")
    data = base64.b64encode(block["piece"]).decode("ascii")
    return SopCapturePiece(sha256=media.sha256, size=media.size, part=query.part, data=data)


def read(db, actor, query, role, edit):
    result = dict(expected_revision=edit.scope.expected_revision, expected_status=edit.scope.expected_status)
    if query.sha256:
        return result | {"piece": _piece(db, edit.previous, query)}
    return result | {"content": edit.previous, "approvers": _review(db, edit)[0]}


def check_route(edit, scope):
    original = edit.previous
    if any(getattr(scope, key) != getattr(original, key) for key in ("procedure_id", "folder", "tags", "signoffs")):
        raise LeanConflict("sop_pair")


def _protected(content):
    # The staff editor can update and rearrange translated text and captions.
    # It cannot turn on machine suggestions, remove a language, move a
    # document reference, change the shop context or weaken the sign-off.
    return (
        content.procedure_id,
        content.folder,
        content.tags,
        content.language,
        content.signoffs,
        content.part_number,
        content.operation,
        content.occurrence,
        content.requires_reverification,
        content.paper,
        content.review_on,
        tuple((t.language, t.auto_translate_on_save) for t in content.translations),
        tuple((i, s.link, s.document_source) for i, s in enumerate(content.steps) if s.link or s.document_source),
    )


def revise(db, actor, command, edit):
    if edit.saved or (command.expected_revision, command.expected_status) != (
        edit.scope.expected_revision,
        edit.scope.expected_status,
    ):
        raise LeanConflict("stale_lean")
    if _protected(edit.previous) != _protected(command.content):
        raise LeanConflict("sop_pair")
    expected, invite, pooled = _review(db, edit)
    if command.approvers != expected or (pooled and not command.pool_preview):
        raise LeanConflict("sop_approver")
    if invite:
        command = command.model_copy(update={"handoff": invite})
        # Recheck the preserved contributors too, without exposing their notes.
        sop_sites.authorize(db, actor, edit.role, command)
    receipt = lean_instructions.save(db, actor, command)
    sop_capture.confirm_edit(db, edit.pair, receipt[1])
    return receipt

"""Create a staff draft or make a new draft of a separately paired revision."""

from typing import Literal

from pydantic import Field, model_validator

from . import lean_instructions, sop_media, sop_mobile_edits, sop_review
from .lean_procedures import SaveProcedure
from .lean_values import LeanConflict, LeanReceipt, scan_grid
from .skills_station import training_origin
from .sop_capture_values import TicketCode
from .sop_routing import SopReviewersQuery
from .store import Forbidden


class SopMobileRoute(SopReviewersQuery):
    ticket: TicketCode | None = Field(default=None, repr=False, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def new_scope(self):
        if (self.ticket and not self.scope) or self.scope and (self.scope.copy_from or not self.scope.procedure_id):
            raise ValueError("Check a new procedure reference")
        return self


class SopMobileUpload(sop_media.SopUpload):
    purpose: Literal["instruction"]
    ticket: TicketCode | None = Field(default=None, repr=False, exclude_if=lambda value: value is None)


class SopMobileSave(SaveProcedure):
    ticket: TicketCode | None = Field(default=None, repr=False, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def staff_draft(self):
        content = self.content
        if self.tracking or self.clear_tracking:
            raise ValueError("Use the supervisor review to change proposed task assignments")
        if self.site_copy or self.accountable_owner or self.handoff or self.expected_source_snapshot:
            raise ValueError("Use the desktop to change routing or document references")
        if self.ticket:
            if self.expected_revision == "0" or not self.expected_status or not self.expect_no_holds:
                raise ValueError("Edit only the paired saved revision with current holds checked")
            return self
        if (
            self.expected_revision != "0"
            or self.expected_status is not None
            or not content.requires_reverification
            or content.operation
            or content.occurrence
            or content.part_number
            or content.translations
            or content.paper
            or any(step.document_source or step.link for step in content.steps)
        ):
            raise ValueError("Create a new standalone draft for review")
        return self


def endpoints(endpoint):
    return {
        "/lean/sop-mobile-source": endpoint(
            "sopMobileSource",
            sop_mobile_edits.SopMobileSourceQuery,
            sop_mobile_edits.SopMobileSource,
            "procedures",
            sop_mobile_edits.read,
            True,
        ),
        "/lean/sop-mobile-route": endpoint(
            "sopMobileRoute", SopMobileRoute, sop_review.SopReviewers, "procedures", route, True
        ),
        "/lean/sop-mobile-upload": endpoint(
            "sopMobileUpload", SopMobileUpload, LeanReceipt, "procedures", sop_media.upload, True
        ),
        "/lean/sop-mobile-save": endpoint("sopMobileSave", SopMobileSave, LeanReceipt, "procedures", save, True),
    }


def _url():
    origin = training_origin("PCMRP_CAPTURE_ORIGIN")
    return origin + "/capture/#procedure" if origin and len(origin) <= 120 else None


def desktop_reviewers(db, actor, query, role):
    result = sop_review.reviewers(db, actor, query, role)
    if query.scope is None and actor.session_digest is None and (url := _url()):
        result.update(mobile_url=url, mobile_grid=scan_grid(url))
    return result


def authorize(db, actor, role, body):
    # Check before receipt lookup. The normal procedure supervisor, site and
    # source checks still apply because these are narrower types of those commands.
    if isinstance(body, (SopMobileRoute, SopMobileUpload, SopMobileSave, sop_mobile_edits.SopMobileSourceQuery)):
        if actor.session_digest is not None or not _url():
            raise Forbidden("Use a Windows identity on the configured staff site")
        if body.ticket:
            paired = sop_mobile_edits.prepare(db, actor, role, body)
            if not isinstance(body, SopMobileUpload):
                return paired
    return None


def save(db, actor, command, edit=None):
    if command.ticket:
        return sop_mobile_edits.revise(db, actor, command, edit)
    return lean_instructions.save(db, actor, command)


def route(db, actor, query, role, edit=None):
    if query.ticket:
        sop_mobile_edits.check_route(edit, query.scope)
        return sop_review.reviewers(db, actor, query, role)
    # A review preview for an existing reference can include its authors.
    # Only a paired author may see this. Unpaired saves require revision zero.
    if (
        query.scope
        and db.execute(
            "SELECT 1 FROM companion_service.lean_procedures WHERE procedure_id=%s LIMIT 1",
            (query.scope.procedure_id,),
        ).fetchone()
    ):
        raise LeanConflict("stale_lean")
    return sop_review.reviewers(db, actor, query, role)

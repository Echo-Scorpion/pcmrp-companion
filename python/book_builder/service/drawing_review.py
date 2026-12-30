"""Append-only Companion drawing decisions. No native write, Vault input or packet selection."""

from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace

from book_builder.production_catalog import PrintPart, print_exclusion
from pcmrp.classifier import is_raw_material
from pcmrp.production_planning import planning_as_of_date

from .bom_editor import _digest, source_structure
from .bom_workspace import IDENTITY, active_approval, event, last_event, receipt, reject
from .drawing_review_values import (
    DRAWING_WRITES,
    DrawingBasis,
    DrawingCopiesResult,
    DrawingCopyReview,
    DrawingEdition,
    DrawingOriginal,
    DrawingRelease,
    DrawingReviewResult,
)
from .store import Forbidden
from .users import authorize_permission


@dataclass(frozen=True)
class Basis:
    """Opaque revision guard plus the scope an operator can review."""

    key: str
    revision: int
    display: DrawingBasis


def _basis(db, reader, number):
    part = reader.get_part(number)
    if not part:
        return None
    identity = last_event(db, number, "", 0, IDENTITY)
    if identity and identity["status"] == "retired":
        return None
    header, _ = source_structure(reader, number, analysis_only=True)
    series = header["source_revision"]
    approved = active_approval(db, number, series)
    # A new design, retired approval or recalled revision is not a captured part baseline.
    if not approved and (
        part.get("new_design")
        or db.execute(
            "SELECT 1 FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
            "AND source_revision=%s AND action='approve' LIMIT 1",
            (number, series),
        ).fetchone()
    ):
        return None
    version = approved["revision"] if approved else 0
    approval = last_event(db, number, series, version, ["approve"]) if approved else None
    display = DrawingBasis(
        description=part.get("DESCRIPT") or "",
        source_revision=series,
        bom_revision=approved["revision_label"] if approved else None,
        effective_date=approved["effective_date"] if approved else None,
        serial_scope=approved["serial_scope"] if approved else "",
    )
    key = _digest(
        [
            number,
            display.model_dump(),
            header["source_fingerprint"],
            version,
            part.get("PART_ASSY"),
            part.get("UOM"),
            str(approval["event_id"]) if approval else None,
            str(identity["event_id"]) if identity else None,
        ]
    )
    return Basis(key, version, display)


def _last(db, number):
    return db.execute(
        "SELECT event_id, action, details FROM companion_service.bom_workspace_events "
        "WHERE parent_part_number=%s AND action=ANY(%s) ORDER BY saved_at DESC,event_id DESC LIMIT 1",
        (number, sorted(DRAWING_WRITES)),
    ).fetchone()


def _guard(basis, last, evidence):
    return _digest([basis.key, str(last["event_id"]) if last else None, evidence.selection.model_dump()])


def _print_basis(reader, number, evidence, original):
    # Use the same exclusions and exact-name / part-number resolution as Document Preparation.
    # The lookup does not decide whether the part gets a Work Order or a forced-root override.
    override = next((row for row in reader.policy.overrides if row.part_number == number), None)
    part = reader.get_part(number)
    node = SimpleNamespace(
        description=part.get("DESCRIPT") or "",
        locate=(override.locate if override else None) or part.get("LOCATE") or "",
    )
    fields = PrintPart(
        number,
        reader.categories.get(number, ""),
        is_raw_material(node),
        override.has_print if override else None,
        (override.print_file if override else None) or "",
    )
    return print_exclusion(fields) or evidence.catalog.print_basis(number, fields.print_file, original.item_id)


def _future(basis):
    return bool(basis.effective_date and basis.effective_date > planning_as_of_date())


def _current(reader, number, basis, last, evidence, *, published_only):
    if not last or last["action"] == "withdraw_drawing" or not basis:
        return None
    data = last["details"]
    if data["basis_key"] != basis.key or (published_only and (not data["published_at"] or _future(basis.display))):
        return None
    original = DrawingOriginal.model_validate(data["original"])
    if not evidence.same_content(original):
        return None
    return DrawingRelease(
        part_number=number,
        drawing_number=data["drawing_number"],
        drawing_revision=data["drawing_revision"],
        original=original,
        basis=basis.display,
        approved_at=data["approved_at"],
        published_at=data["published_at"],
        print_basis=_print_basis(reader, number, evidence, original),
    )


def _permitted(db, actor, permission):
    try:
        authorize_permission(db, actor, permission)
        return True
    except Forbidden:
        return False


def read_review(db, reader, actor, query, evidence):
    number = query.part_number
    can_release = not query.published_only and _permitted(db, actor, "release_boms")
    engineering = can_release or (not query.published_only and _permitted(db, actor, "edit_bom_drafts"))
    last = _last(db, number)
    basis = _basis(db, reader, number) if last or can_release else None
    release = _current(reader, number, basis, last, evidence, published_only=not engineering)
    attention = None
    if can_release and last and last["action"] == "withdraw_drawing":
        attention = "withdrawn"
    elif can_release and last and not release:
        attention = "recheck"
    elif can_release and basis and _future(basis.display):
        attention = "future"
    return DrawingReviewResult(
        action=query.action,
        part_number=number,
        release=release,
        basis=basis.display if can_release and basis else None,
        review_token=_guard(basis, last, evidence) if can_release and basis else None,
        attention=attention,
    ).model_dump(mode="json")


def decide(db, reader, actor, command, evidence):
    authorize_permission(db, actor, "release_boms")
    number = command.part_number
    basis = _basis(db, reader, number)
    last = _last(db, number)
    if not basis or command.review_token != _guard(basis, last, evidence):
        reject()
    now = datetime.now(UTC).isoformat()
    if command.action == "approve_drawing":
        if evidence.verified != command.original:
            reject()
        # Keep an immutable pointer to the inspected PDF. A replacement approval always
        # requires a separate Publish decision, even if it keeps the same drawing number.
        fields = dict(
            basis_key=basis.key,
            basis=basis.display.model_dump(),
            drawing_number=command.drawing_number,
            drawing_revision=command.drawing_revision,
            original=evidence.current(command.original.item_id).model_dump(),
            approved_at=now,
            published_at=None,
        )
        status = "approved"
    elif command.action == "publish_drawing":
        current = _current(reader, number, basis, last, evidence, published_only=False)
        if (
            not current
            or current.published_at
            or _future(basis.display)
            or evidence.verified != command.original
            or not evidence.same_content(current.original)
            or any(getattr(current.original, key) != value for key, value in command.original.model_dump().items())
        ):
            reject()
        fields = {**last["details"], "published_at": now}
        fields.pop("actor_name", None)
        status = "published"
    else:
        if not last or last["action"] == "withdraw_drawing":
            reject()
        fields = {}
        status = "withdrawn"
    fields.update(reason=command.reason, prior_id=str(last["event_id"]) if last else None)
    event(db, actor, number, basis.display.source_revision, basis.revision, command.action, status, fields)
    return receipt(command.action, status, [number], revision=basis.revision)


def _editions(db, saved):
    # Only previously *published* associations can carry a saved copy to a different item.
    rows = db.execute(
        """SELECT DISTINCT parent_part_number AS part_number, details->>'drawing_number' AS drawing_number,
                details->>'drawing_revision' AS drawing_revision
            FROM companion_service.bom_workspace_events WHERE action='publish_drawing'
             AND details->'original'->>'resource_id'=%s AND details->'original'->>'item_id'=%s
             AND details->'original'->>'sha256'=%s AND details->'original'->>'byte_length'=%s LIMIT 2""",
        (saved.resource_id, saved.item_id, saved.sha256, str(saved.byte_length)),
    )
    return [DrawingEdition(**row) for row in rows]


def _compare_copy(db, reader, evidence, saved):
    original = evidence.copies.get(saved)
    fields = dict(saved=saved, filename=original.filename if original else None, edition=None, replacement=None)
    if not original:
        return DrawingCopyReview(**fields, outcome="unverified", current=None)
    editions = _editions(db, saved)
    if len(editions) > 1:
        return DrawingCopyReview(**fields, outcome="ambiguous", current=None)
    if editions:
        old = editions[0]
        fields["edition"] = old
        number = old.part_number
        published = _current(
            reader, number, _basis(db, reader, number), _last(db, number), evidence, published_only=True
        )
        if not published or published.drawing_number != old.drawing_number:
            return DrawingCopyReview(**fields, outcome="no_release", current=None)
        current = published.original
        fields["replacement"] = DrawingEdition(
            part_number=number, drawing_number=published.drawing_number, drawing_revision=published.drawing_revision
        )
        outcome = (
            "unchanged"
            if fields["replacement"] == old and evidence.same_content(saved) and (current.item_id == saved.item_id)
            else "superseded"
        )
    else:
        current = evidence.current(saved.item_id)
        outcome = "missing" if not current else "unchanged" if evidence.same_content(saved) else "changed"
    return DrawingCopyReview(**fields, outcome=outcome, current=current)


def compare_copies(db, reader, query, evidence):
    if (query.resource_id, query.generation_id) != (evidence.selection.resource_id, evidence.selection.generation_id):
        reject()
    rows = tuple(_compare_copy(db, reader, evidence, saved) for saved in query.copies)
    return DrawingCopiesResult(
        action=query.action,
        **evidence.selection.model_dump(),
        checked_at=datetime.now(UTC).isoformat(),
        observed_at=evidence.observed_at,
        rows=rows,
    ).model_dump(mode="json")

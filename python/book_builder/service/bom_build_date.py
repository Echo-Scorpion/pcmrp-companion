"""Resolve one captured BOM series for a proposed build day, without changing release state."""

from pcmrp.source_dates import parse_source_date

from .bom_items import approved_lines
from .bom_revision_history import RevisionLabels
from .bom_values import EngineeringBomLine
from .bom_workspace import REVIEW, active_approval, last_event, reject, revision, structure


def _effect(line, day):
    raw_start, raw_end = line["effective_from"], line["effective_to"]
    start, end = parse_source_date(raw_start), parse_source_date(raw_end)
    if (raw_start and raw_start.strip() and not start) or (raw_end and raw_end.strip() and not end):
        return "unknown"
    if start and end and start > end:
        return "unknown"
    if start and start > day:
        return "upcoming"
    if end and end < day:
        return "expired"
    return "included"


def dated_lines(lines, day):
    keys = (*EngineeringBomLine.model_fields, "description", "unit")
    return [{key: line[key] for key in keys} | {"effect": _effect(line, day)} for line in lines]


def _prior_dates(db, number, series, version):
    return [
        parse_source_date(row["effective"])
        for row in db.execute(
            "SELECT details->>'effective_date' AS effective FROM companion_service.bom_workspace_events "
            "WHERE parent_part_number=%s AND source_revision=%s AND action='approve' AND revision<%s",
            (number, series, version),
        )
    ]


def build_date(db, reader, query):
    number, series, day = query.parent_part_number, query.source_revision, query.as_of
    header, _, latest = structure(reader, db, number)
    if header["source_revision"] != series:
        reject()
    labels = RevisionLabels(db, [number])
    current = active_approval(db, number, series, labels)
    captured = approval = pending = None
    earlier = []
    if header["source_lines"]:
        captured = dict(
            revision=0,
            revision_label=series,
            status="source",
            effective_date=None,
            serial_scope="",
            source_changed=False,
            lines=dated_lines(header["source_lines"], day),
        )

    if current:
        version = current["revision"]
        saved = revision(db, number, series, version)
        event = last_event(db, number, series, version, ("approve",))
        approval = dict(
            revision=version,
            revision_label=current["revision_label"],
            status=current["status"],
            effective_date=current["effective_date"],
            serial_scope=current["serial_scope"],
            source_changed=saved["source_fingerprint"] != header["source_fingerprint"],
            lines=dated_lines(approved_lines(saved, event), day),
        )
        earlier = _prior_dates(db, number, series, version)

    if latest and (not approval or latest["revision"] != approval["revision"]):
        version = latest["revision"]
        stage = last_event(db, number, series, version, REVIEW)
        status = stage["status"] if stage else "preliminary"
        submission = stage["details"] if status == "submitted" else {}
        pending = dict(
            revision=version,
            revision_label=labels.current(number, series, version),
            status=status,
            effective_date=submission.get("effective_date"),
            serial_scope=submission.get("serial_scope", ""),
            source_changed=latest["source_fingerprint"] != header["source_fingerprint"],
            lines=dated_lines(latest["lines"], day),
        )

    return query.model_dump(mode="json") | resolve_date(day, captured, approval, pending, earlier)


def resolve_date(day, captured, approval, pending, earlier):
    """A proposal never replaces a known structure. Scope and competing dates need Engineering."""
    effective = "captured" if captured else "none"
    warnings = []
    if approval:
        start = parse_source_date(approval["effective_date"])
        if not start or any(not prior or prior >= start for prior in earlier):
            warnings.append("approval_overlap")
        elif day >= start:
            effective = "approval"
        elif any(prior <= day for prior in earlier):
            # A superseded approval is not a new authority. The capture may already
            # contain it, but the date alone cannot establish an exact match.
            warnings.append("prior_approval")
        if approval["serial_scope"]:
            warnings.append("serial_scope")
        if approval["source_changed"]:
            warnings.append("source_changed")
        if warnings:
            effective = "unresolved"

    if pending:
        due = parse_source_date(pending["effective_date"])
        if due and due <= day:
            warnings.append("pending_due")
        if pending["status"] == "retired":
            effective = "unresolved"
            warnings.append("retired")

    for key, view in (("captured", captured), ("approval", approval), ("pending", pending)):
        if view and any(line["effect"] == "unknown" for line in view["lines"]):
            if "unknown_dates" not in warnings:
                warnings.append("unknown_dates")
            if key == effective:
                effective = "unresolved"

    return dict(captured=captured, approval=approval, pending=pending, effective=effective, warnings=warnings)

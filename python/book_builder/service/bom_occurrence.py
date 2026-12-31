"""Resolve an occurrence from its root before reading or recording Companion-only decisions."""

from dataclasses import dataclass
from uuid import uuid4

from pcmrp.source_dates import bom_line_effective, parse_source_date

from .bom_compare import raw
from .bom_dispatch_evidence import routing_for
from .bom_editor import _digest, source_structure
from .bom_revision_history import RevisionLabels
from .bom_substitutes import substitute_decision, substitute_rows
from .bom_values import EngineeringBomLine
from .bom_workspace import REVIEW, event, last_event, receipt, reject, revision
from .part_ecn import actor_time


@dataclass(frozen=True)
class ResolvedOccurrence:
    scope_hash: str
    path: list[str]
    positions: list[int]
    versions: list[str]
    line: EngineeringBomLine
    unit: str
    first: str | None
    last: str | None

    def applies(self, day):
        return bom_line_effective(self.first, self.last, day)

    def describe(self):
        return dict(
            scope_hash=self.scope_hash,
            path=self.path,
            positions=self.positions,
            versions=self.versions,
            line=self.line.model_dump(),
            unit=self.unit,
        )


def resolve_occurrence(db, reader, scope):
    """Resolve all parent line IDs. Shared child line IDs alone cannot identify a placement."""
    parents = [scope.parent_part_number]
    positions, snapshots, facts = [], [], []
    starts, ends = [], []
    saved_units = []
    versions = (scope.revision, *scope.branch_revisions)
    for depth, (line_id, version) in enumerate(zip(scope.occurrence_path, versions, strict=True)):
        parent = parents[-1]
        source = source_structure(reader, parent, analysis_only=True)
        if source is None:
            reject()
        header, lines = source
        series = header["source_revision"]
        basis = header["source_fingerprint"]
        if not depth and (scope.source_revision != series or scope.source_fingerprint != basis):
            reject()
        if version:
            saved = revision(db, parent, series)
            if not saved or saved["revision"] != version or saved["source_fingerprint"] != basis:
                reject()
            state = last_event(db, parent, series, version, REVIEW)
            if state and state["status"] in {"retired", "verified"}:
                reject()
            rows = saved["lines"]
            match = next(((i, r) for i, r in enumerate(rows, 1) if r["line_id"] == line_id), None)
            if not match:
                reject()
            position, row = match
            line = EngineeringBomLine.model_validate(raw(row))
            saved_units.append((line.part_number, (row.get("unit") or "").strip()))
        else:
            match = next(((i, r) for i, r in enumerate(lines, 1) if r.line_id == line_id), None)
            if not match:
                reject()
            position, line = match
        if line.part_number in parents:
            reject(409, "recursive_bom")
        parents.append(line.part_number)
        positions.append(position)
        snapshots.append((parent, series, version))
        facts.append((parent, series, version, basis, line.model_dump()))
        for value, bounds in ((line.effective_from, starts), (line.effective_to, ends)):
            if value:
                day = parse_source_date(value)
                if not day:
                    reject(409, "invalid_bom_component")
                bounds.append(day.isoformat())
    if scope.component != parents[-1] or not reader.get_part(scope.component):
        reject(409, "invalid_bom_component")
    units = reader.stock_units(sorted({scope.component} | {part for part, _ in saved_units}))
    for number, recorded in saved_units:
        current = units.get(number) or (reader.get_part(number) or {}).get("UOM") or ""
        if not recorded or recorded.casefold() != current.strip().casefold():
            reject(409, "bom_unit_confirmation")
    unit = units.get(scope.component) or reader.get_part(scope.component).get("UOM") or ""
    labels = RevisionLabels(db, [n for n, _, v in snapshots if v])
    names = []
    for number, series, version in snapshots:
        label = labels.current(number, series, version) if version else ""
        names.append(
            ("Preliminary " if "." in label else "Revision ") + label if version else "pc/MRP " + (series or "source")
        )
    return ResolvedOccurrence(
        _digest([facts, unit]),
        parents,
        positions,
        names,
        line,
        unit,
        max(starts, default=None),
        min(ends, default=None),
    )


def records(db, scope, digest):
    return [
        r["details"]
        for r in db.execute(
            "SELECT details FROM companion_service.bom_workspace_events "
            "WHERE parent_part_number=%s AND source_revision=%s AND revision=%s "
            "AND left(action,11)='occurrence_' AND details->>'scope_hash'=%s "
            "ORDER BY (details->>'sequence')::int",
            (scope.parent_part_number, scope.source_revision, scope.revision, digest),
        )
    ]


def _operation_key(name, routing):
    if routing:
        return routing["job_id"], routing["routing_revision"], routing["operation_id"]
    return name.strip().casefold()


def visible_events(events, options):
    """A routed link and its audit text stay within the same job visibility as its routing."""
    targets = {_operation_key(option["name"], option): option for option in options}
    visible = []
    for item in events:
        ref = item.get("instruction") or {}
        target = ref.get("routing")
        if target and targets.get(_operation_key(ref["operation"], target)) != target:
            continue
        visible.append(item)
    return visible


def active_instructions(events):
    live = {}
    for item in events:
        if ref := item.get("instruction"):
            key = _operation_key(ref["operation"], ref.get("routing"))
            if item["decision"] == "unlink_instruction":
                live.pop(key, None)
            else:
                live[key] = ref
    return live


def read_occurrence(db, reader, q, actor=None):
    occurrence = resolve_occurrence(db, reader, q.scope)
    options = routing_for(db, actor, q.scope, occurrence)
    events = visible_events(records(db, q.scope, occurrence.scope_hash), options)
    return dict(
        action=q.action,
        **occurrence.describe(),
        active=occurrence.applies(q.as_of),
        effective_from=occurrence.first,
        effective_to=occurrence.last,
        routing_options=options,
        instructions=list(active_instructions(events).values()),
        substitutes=list(substitute_rows(db, reader, occurrence, events, q.as_of)),
        history=[r["evidence"] for r in reversed(events)],
    )


def _instruction(q, events, actor, now, options):
    live = active_instructions(visible_events(events, options))
    if q.action == "unlink_instruction":
        ref = next((v for v in live.values() if v["link_id"] == q.previous_id), None)
        if not ref:
            reject()
        verb = "Removed"
    else:
        target = q.routing.model_dump(mode="json") if q.routing else None
        if target and (target not in options or q.operation != target["name"]):
            reject()
        operation = target["name"] if target else q.operation.strip()
        existing = live.get(_operation_key(operation, target))
        if (existing or {}).get("link_id") != q.previous_id:
            reject()
        ref = dict(
            operation=operation,
            instruction_id=q.instruction_id.strip(),
            instruction_version=q.instruction_version.strip(),
            fallback=q.fallback,
            link_id=str(uuid4()),
            recorded_by=actor,
            recorded_at=now,
        )
        if q.procedure:
            ref["procedure"] = True
        if target:
            ref["routing"] = target
        verb = "Updated" if existing else "Linked"
    summary = f"{verb} {ref['instruction_id']} v{ref['instruction_version']} · {ref['operation']}"
    if route := ref.get("routing"):
        summary += (
            f" · {route['job_id']} · Route {route['routing_revision']}"
            f" · Operation {route['operation_id']} · {route['work_center']}"
        )
    return ref["link_id"], summary, {"instruction": ref}


def change_occurrence(db, reader, actor, q):
    scope = q.scope
    occurrence = resolve_occurrence(db, reader, scope)
    if occurrence.scope_hash != q.expected_scope:
        reject()
    events = records(db, scope, occurrence.scope_hash)
    name, now = actor_time(db, actor)
    if q.action in {"link_instruction", "unlink_instruction"}:
        if q.action == "link_instruction" and q.procedure:
            # Cross-system pins are checked under the same lock as the event. Do not
            # copy the procedure's title, instructions or attachments into the BOM.
            from .lean_instructions import matches_approved_instruction

            if not matches_approved_instruction(
                db, actor, q.instruction_id, q.instruction_version, q.operation, occurrence.path
            ):
                reject(409, "sop_link")
        routed = q.action == "unlink_instruction" or q.routing is not None
        options = routing_for(db, actor, scope, occurrence) if routed else []
        record_id, summary, payload = _instruction(q, events, name, now, options)
    else:
        record_id, summary, payload = substitute_decision(db, reader, occurrence, q, events, name, now)
    details = dict(
        scope=scope.model_dump(mode="json"),
        scope_hash=occurrence.scope_hash,
        sequence=len(events) + 1,
        decision=q.action,
        evidence=dict(description=summary, actor=name, at=now, reason=q.reason.strip()),
        **payload,
    )
    event(
        db,
        actor,
        scope.parent_part_number,
        scope.source_revision,
        scope.revision,
        "occurrence_" + q.action,
        "recorded",
        details,
    )
    return receipt(q.action, "recorded", [scope.parent_part_number], revision=scope.revision, proposal_id=record_id)

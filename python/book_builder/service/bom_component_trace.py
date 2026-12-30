"""Trace only explicit saved Engineering component requests in the active service transaction."""

from dataclasses import dataclass
from functools import cache

from .bom_component_ecns import _part_requests, current_requirements
from .bom_editor import source_structure
from .bom_workspace import REVIEW, last_event, reject, revision

MAX_BOMS = 128
MAX_LINES = 20000


class _TraceLimit(Exception):
    """A partial projection must never claim an item is ready to review."""


@dataclass(frozen=True)
class Dependency:
    number: str
    request: dict
    stage: str
    empty: bool = False


_NEXT = {
    "preliminary": "submit",
    "submitted": "review",
    "approved": "release",
    "capture": "capture",
    "changed": "check",
}


def trace(parent, children, *, path_limit=2000):
    """Visit repeated placements independently but resolve each saved BOM just once."""
    groups = {}
    visited = 0
    segments = 0
    complete = True

    def walk(numbers, positions, ids):
        nonlocal visited, segments, complete
        for position, line_id, item in children(numbers[-1]):
            visited += 1
            segments += len(numbers)
            if visited > path_limit or segments > 20000 or len(numbers) > 64 or item.number in numbers:
                complete = False
                return
            key = item.number, item.request["kind"], item.request.get("proposal_id")
            if key not in groups:
                groups[key] = dict(
                    part_number=item.number,
                    request=item.request,
                    stage=item.stage,
                    next_step="finish" if item.empty else _NEXT[item.stage],
                    paths=[],
                )
            row = groups[key]
            path = dict(
                numbers=[*numbers, item.number],
                positions=[*positions, position],
                line_ids=[*ids, line_id],
            )
            row["paths"].append(path)
            if row["stage"] != item.stage:
                # A caller saved a different identity or unit for the same request.
                # Require reconciliation rather than selecting one of the paths.
                row.update(stage="changed", next_step="check")
            if item.request["kind"] == "bom" and item.stage not in ("changed", "capture"):
                before = visited
                walk(path["numbers"], path["positions"], path["line_ids"])
                if not complete:
                    return
                if visited != before and row["stage"] != "changed":
                    row["next_step"] = "dependencies"

    try:
        walk([parent], [], [])
    except _TraceLimit:
        complete = False
    # Preserve source order within each stage. The first submitted leaf is ready
    # for individual review. No path can authorize a transition on its own.
    order = ("review", "submit", "finish", "release", "capture", "check", "dependencies")
    rows = sorted(groups.values(), key=lambda row: order.index(row["next_step"]))
    return dict(complete=complete, rows=rows)


def component_blockers(db, reader, query):
    loaded = 0
    line_count = 0

    @cache
    def saved(number):
        nonlocal loaded
        if loaded >= MAX_BOMS:
            raise _TraceLimit
        loaded += 1
        source = source_structure(reader, number, analysis_only=True)
        if source is None:
            return None
        header, _ = source
        current = revision(db, number, header["source_revision"])
        if not current or current["source_fingerprint"] != header["source_fingerprint"]:
            return None
        return current

    parent = saved(query.parent_part_number)
    if (
        not parent
        or parent["revision"] != query.expected_revision
        or parent["source_revision"] != query.source_revision
        or parent["source_fingerprint"] != query.source_fingerprint
    ):
        reject()

    @cache
    def bom_stage(number):
        row = saved(number)
        if row is None:
            return "changed", False
        event = last_event(db, number, row["source_revision"], row["revision"], REVIEW)
        stage = event["status"] if event else "preliminary"
        if stage not in {"preliminary", "submitted", "approved"}:
            return "changed", False
        return stage, not row["lines"] and stage == "preliminary"

    @cache
    def children(number):
        nonlocal line_count
        lines = saved(number)["lines"]
        line_count += len(lines)
        if line_count > MAX_LINES:
            raise _TraceLimit
        states = current_requirements(db, reader, lines)
        selected = [
            (position, line, line["component_request"])
            for position, line in enumerate(lines, 1)
            if line.get("component_request") and states.get(line["part_number"])
        ]
        needed = {
            line["part_number"]
            for _, line, ref in selected
            if ref["kind"] == "part" and states[line["part_number"]] == "approval"
        }
        parts = _part_requests(db, list(needed))
        edges = []
        for position, line, ref in selected:
            part = line["part_number"]
            stage = states[part]
            empty = False
            if stage == "approval":
                if ref["kind"] == "part":
                    proposal = parts.get(part)
                    stage = "changed"
                    if proposal and proposal["proposal_id"] == ref["proposal_id"]:
                        if proposal["status"] in {"preliminary", "submitted", "approved"}:
                            stage = proposal["status"]
                else:
                    stage, empty = bom_stage(part)
            edges.append((position, line["line_id"], Dependency(part, ref, stage, empty)))
        return edges

    return query.model_dump(mode="json") | trace(query.parent_part_number, children)

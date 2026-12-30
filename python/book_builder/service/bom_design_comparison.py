"""Align two complete projections one parent at a time. Never key a component by position."""

import json
from collections import defaultdict

from .bom_analysis import AnalysisLimit, BomGraph, StaleDraft, project, saved_analysis_line, select_graph_versions
from .bom_analysis_values import BomAnalysisQuery
from .bom_compare import moved_keys
from .bom_revision_history import RevisionLabels
from .bom_workspace import reject, revision

COMPARED = ("part_number", "item_number", "quantity", "extended", "unit", "reference", "effective_from", "effective_to")


def _children(rows):
    groups = defaultdict(list)
    for row in rows:
        groups[row["occurrence_path"][:-1]].append(row)
    return groups


def _siblings(left, right, rule, same_parent):
    """Pair surviving line identities before applying a user-selected structural match."""
    previous = {r["occurrence_path"][-1]: r for r in left}
    current = {r["occurrence_path"][-1]: r for r in right}
    stable = previous.keys() & current.keys() if same_parent else set()
    moved = moved_keys(previous, current) if stable else set()
    matches = {k: (k, "Same occurrence") for k in stable}
    paired = set(stable)
    uncertain_left, uncertain_right = set(), set()

    def group(table, used, fields):
        result = defaultdict(list)
        for key, row in table.items():
            value = tuple(row[f] for f in fields)
            if key not in used and all(value):
                result[value].append(key)
        return result

    def match(fields, reason):
        a, b = group(previous, matches, fields), group(current, paired, fields)
        for key in a.keys() & b.keys():
            if len(a[key]) == len(b[key]) == 1:
                matches[a[key][0]] = b[key][0], reason
                paired.add(b[key][0])
            else:
                uncertain_left.update(a[key])
                uncertain_right.update(b[key])

    if rule == "part":
        match(("part_number",), "Same part under matched parent")
        match(("part_number", "item_number"), "Repeated part with a unique matching item")
    elif rule == "item":
        match(("item_number",), "Same item under matched parent")

    # With strict identity, re-created or renumbered lines are possible matches, never proven moves.
    a, b = group(previous, matches, ("part_number",)), group(current, paired, ("part_number",))
    for key in a.keys() & b.keys():
        uncertain_left.update(a[key])
        uncertain_right.update(b[key])

    for key, old in previous.items():
        if key not in matches:
            review = key in uncertain_left
            yield (
                old,
                None,
                "review" if review else "removed",
                "Check unmatched occurrence" if review else "Left only",
                (),
            )
            continue
        other, reason = matches[key]
        new = current[other]
        fields = [name for name in COMPARED if old[name] != new[name]]
        if key in moved:
            fields.append("position")
        if "item_number" in fields or (same_parent and key not in stable):
            change = "review"
            reason += " · Item renumbered" if "item_number" in fields else " · Occurrence identity changed"
        elif key in moved:
            change = "moved"
            reason += " · Relative order changed"
        else:
            change = "changed" if fields else "unchanged"
        if not old["unit"].strip() or not new["unit"].strip():
            change = "review"
            reason += " · Unit unavailable. Confirm quantity."
            if "unit" not in fields:
                fields.append("unit")
        elif old["unit"].strip().casefold() != new["unit"].strip().casefold():
            change = "review"
            reason += " · Units differ. No conversion applied."
        yield old, new, change, reason, fields
    for key, new in current.items():
        if key not in paired:
            review = key in uncertain_right
            yield (
                None,
                new,
                "review" if review else "added",
                "Check unmatched occurrence" if review else "Right only",
                (),
            )


def align_designs(before, after, rule, *, same_root):
    """Return pre-order pairs, including all descendants of unmatched branches."""
    left, right = _children(before), _children(after)
    pairs = []

    def visit(previous, current, same_parent, parent_index, check_parent_unit=False):
        for old, new, change, reason, fields in _siblings(previous, current, rule, same_parent):
            check_unit = check_parent_unit or (change == "review" and "unit" in fields)
            if check_parent_unit and old and new:
                change = "review"
                reason += " · Confirm the parent unit before comparing extended quantities."
            index = len(pairs)
            pairs.append(
                dict(before=old, after=new, change=change, reason=reason, fields=fields, parent_index=parent_index)
            )
            old_children = left.get(old["occurrence_path"], ()) if old else ()
            new_children = right.get(new["occurrence_path"], ()) if new else ()
            if old_children or new_children:
                same = bool(old and new and old["part_number"] == new["part_number"])
                visit(old_children, new_children, same, index, check_unit)

    visit(left[()], right[()], same_root, None)
    return pairs


def _project_state(db, reader, selection, query):
    number = selection.parent_part_number
    series = selection.source_revision
    graph = BomGraph(reader, {}, {})
    source = graph.source(number)
    if source is None:
        reject(404, "not_found")
    if source[0]["source_fingerprint"] != selection.source_fingerprint:
        raise StaleDraft(number)
    lines = selection.working_lines
    notices = set()
    if selection.revision:
        saved = revision(db, number, series, selection.revision)
        if not saved:
            raise StaleDraft(number)
        lines = tuple(saved_analysis_line(row) for row in saved["lines"])
        label = RevisionLabels(db, [number]).current(number, series, selection.revision)
        version = f"Preliminary {label}" if "." in label else f"Revision {label}"
        if saved["source_fingerprint"] != selection.source_fingerprint:
            notices.add(f"{number} · Earlier root snapshot. Unselected children use the current capture.")
    else:
        if source[0]["source_revision"] != series:
            raise StaleDraft(number)
        version = "Working copy" if lines is not None else "pc/MRP source"
    select_graph_versions(
        graph,
        db,
        BomAnalysisQuery(
            mode="structure" if query.as_of else "find",
            parent_part_number=number,
            source_fingerprint=selection.source_fingerprint,
            editor_revision=selection.editor_revision,
            lines=lines,
            use_child_drafts=selection.use_child_drafts,
            branch_choices=selection.branch_choices,
        ),
    )
    if lines is not None:
        graph.revisions[number] = version
    rows, numbers, warnings = project(graph, number, query.as_of, query.build_quantity, True)
    notices.update(warnings)
    if not rows:
        notices.add(f"{number} · No components in this selection. The comparison may be incomplete.")
    parents = {row["path"][-2] for row in rows}
    for part in numbers:
        master = reader.get_part(part)
        if not master:
            notices.add(f"{part} · Missing part master. Branch and unit comparison are incomplete.")
        elif master.get("PART_ASSY") == "A" and part not in parents:
            notices.add(f"{part} · No children visible for this assembly. Structure may be incomplete.")
        elif not graph.units.get(part):
            notices.add(f"{part} · Stock unit unavailable. Quantity comparison is incomplete.")
    label = f"{number} · {version} · Source {series or 'unspecified'}"
    if selection.use_child_drafts:
        label += " · Preliminary children"
    if selection.branch_choices:
        label += " · Selected branch versions"
    return label, rows, notices


def compare_designs(db, reader, query):
    """Resolve both sides under a single source, policy and transaction. No change to a saved BOM."""
    try:
        left, before, old = _project_state(db, reader, query.before, query)
        right, after, new = _project_state(db, reader, query.after, query)
    except StaleDraft:
        reject()
    except AnalysisLimit:
        reject(400, "bom_analysis_limit")
    same = query.before.parent_part_number == query.after.parent_part_number
    rows = align_designs(before, after, query.match, same_root=same)
    result = dict(
        action=query.action,
        before_label=left,
        after_label=right,
        build_quantity=query.build_quantity,
        as_of=query.as_of.isoformat() if query.as_of else None,
        match=query.match,
        rows=rows,
        warnings=sorted(old | new),
    )
    # Never return a clipped branch in the desktop's 17 MiB response envelope.
    remaining = 16 * 1024 * 1024
    for chunk in json.JSONEncoder(separators=(",", ":"), allow_nan=False).iterencode(result):
        remaining -= len(chunk)
        if remaining < 0:
            reject(400, "bom_analysis_limit")
    return result

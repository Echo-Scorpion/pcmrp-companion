"""Copy from one complete, unfiltered pc/MRP capture, never other users' Preliminaries."""

import re
from decimal import Decimal

from pcmrp.models import AERIAL_PREFIXES

from .bom_editor import _digest, source_structure
from .bom_workspace import IDENTITY, last_event, reject
from .part_ecn import check_category, source_master, validate_text


def copy_identity(reader, number):
    """One representation for capture, approval and the locked native comparison."""
    row = reader.get_part(number)
    if not row:
        return None
    return dict(
        number=number,
        description=row.get("DESCRIPT") or "",
        unit=reader.master_units.get(number, row.get("UOM") or ""),
        location=row.get("LOCATE") or "",
        kind=row.get("PART_ASSY") or "",
        revision=row.get("REV_LEVEL") or "",
        model=row.get("MODEL_NO") or "",
    )


def copy_source(reader, root):
    """Send each assembly once. Expand every placement for the limit, including duplicate and dated rows."""
    reader = getattr(reader, "base", reader)
    # A copied master needs the source spelling, even when planning normalizes the unit.
    units = reader.master_units
    assemblies = {}
    count = 0

    def visit(number, ancestors):
        nonlocal count
        if number in ancestors:
            reject(409, "recursive_bom")
        if len(ancestors) >= 128:
            reject(409, "bom_analysis_limit")
        if number not in assemblies:
            result = source_structure(reader, number)
            if not result or not result[1]:
                reject(409, "invalid_bom_component")
            header, rows = result
            routing = header["source_routing"]
            if routing["state"] == "ambiguous":
                reject(409, "bom_native_group_ambiguous")
            # None means the table was absent from this capture. [] means no header for this BOM.
            comments = None
            if routing["state"] == "available":
                comments = routing["records"][0] if routing["records"] else []
            numbers = list({row.part_number for row in rows})
            parts = reader.get_parts_batch(numbers)
            children = reader.parents_with_components(numbers)
            lines = []
            for row in rows:
                child = row.part_number
                part = parts.get(child) or {}
                lines.append(
                    row.model_dump()
                    | dict(
                        description=part.get("DESCRIPT") or "",
                        unit=units.get(child, part.get("UOM") or ""),
                        part_kind=part.get("PART_ASSY") or "",
                        part_category=reader.categories.get(child, ""),
                        has_children=child in children,
                    )
                )
            assemblies[number] = dict(
                part_number=number,
                description=header["description"],
                unit=units.get(number, header["unit"]),
                part_type=header["part_category"],
                revision=header["source_revision"],
                model=reader.get_part(number).get("MODEL_NO") or "",
                comments=comments,
                lines=lines,
            )
        lines = assemblies[number]["lines"]
        count += len(lines)
        if count > 20000:
            reject(409, "bom_analysis_limit")
        for line in lines:
            if line["has_children"]:
                visit(line["part_number"], (*ancestors, number))

    visit(root, ())
    for number, assembly in assemblies.items():
        assembly["parents"] = reader.copy_parents.get(number, [])
    eligible = bool(re.fullmatch(rf"(?:{'|'.join(AERIAL_PREFIXES)})[0-9]+", root))
    try:
        native = reader.copy_fingerprint(frozenset(assemblies))
    except (OSError, ValueError) as exc:
        from .bom_workspace import BomProblem

        raise BomProblem(409, "bom_native_export_unsupported") from exc
    # A part can change revision, model or location without changing a
    # single visible row of its parent's BOM. Include the leaves as well.
    numbers = set(assemblies)
    for assembly in assemblies.values():
        numbers.update(line["part_number"] for line in assembly["lines"])
    masters = [copy_identity(reader, n) for n in sorted(numbers)]
    return dict(
        action="copy_source",
        source_fingerprint=_digest([root, eligible, assemblies, native, masters]),
        serial_eligible=eligible,
        occurrence_count=count,
        assemblies=list(assemblies.values()),
    )


def copy_candidate(reader, number):
    """Bind the selected part and any BOM below it, even before saving the copy."""
    reader = getattr(reader, "base", reader)
    master, stamp = source_master(reader, number)
    if not master:
        return master, stamp
    nested = None
    if reader.parents_with_components([number]):
        nested = copy_source(reader, number)["source_fingerprint"]
    return master, _digest(["copy_candidate", stamp, copy_identity(reader, number), nested])


def current_candidates(reader, choices):
    """Check each distinct candidate once, including repeated placements."""
    checked = {}
    for number, expected in choices:
        if not number:
            continue
        if number not in checked:
            checked[number] = copy_candidate(reader, number)
        master, stamp = checked[number]
        if not master or not master["unit"]:
            reject(400, "invalid_bom_component")
        if expected != stamp:
            reject()
    return {number: item[0] for number, item in checked.items()}


def replacement_sources(reader, plan):
    """Include existing assemblies introduced by a substitution, preserving each shared source once."""
    reader = getattr(reader, "base", reader)
    considered = {s["part_number"] for s in plan["source"]["assemblies"]}
    replacements = {edit["replacement"] for edit in plan["changes"] if edit["replacement"]}
    count = plan["source"]["occurrence_count"]
    for number in sorted(reader.parents_with_components(replacements)):
        if number in considered:
            continue
        additional = copy_source(reader, number)
        count += additional["occurrence_count"]
        if count > 20000:
            reject(409, "bom_analysis_limit")
        considered.update(s["part_number"] for s in additional["assemblies"])
        yield additional


def approval_hash(reader, mode, serial, plan):
    """Bind both sides of an edit without changing the Part ECN contract."""
    reader = getattr(reader, "base", reader)
    replacements = sorted({e["replacement"] for e in plan["changes"] if e["replacement"]})
    masters = [copy_identity(reader, number) for number in replacements]
    families = [source["source_fingerprint"] for source in replacement_sources(reader, plan)]
    return _digest([mode, serial, plan, masters, families])


def _resolve_path(assemblies, root, path):
    numbers = [root]
    line = None
    for key in path:
        parent = assemblies.get(numbers[-1])
        if not parent:
            reject()
        line = next((row for row in parent["lines"] if row["line_id"] == key), None)
        if not line:
            reject()
        numbers.append(line["part_number"])
    return numbers, line


def _edit_line(db, reader, path, line, edit, candidates):
    after = line.copy()
    if bool(edit.replacement) != bool(edit.replacement_fingerprint):
        reject(400, "invalid_bom_component")
    if edit.replacement:
        number = edit.replacement
        if number in path:
            reject(400, "recursive_bom" if number != path[-1] else "invalid_bom_component")
        master = candidates[number]
        if (last_event(db, number, "", 0, IDENTITY) or {}).get("status") == "retired":
            reject(409, "invalid_bom_transition")
        after.update(
            part_number=number,
            description=master["description"],
            part_kind=master["part_kind"],
            unit=master["unit"],
            part_category=master["part_type"],
            has_children=bool(reader.parents_with_components([number])),
        )
    if edit.quantity is not None:
        qty = Decimal(str(edit.quantity))
        text = format(qty, ".4f")
        if not qty or Decimal(text) != qty or len(text) > 12:
            reject(400, "invalid_bom_component")
        after["quantity"] = edit.quantity
    if edit.reference is not None:
        try:
            edit.reference.encode("cp1252")
        except UnicodeError:
            reject(400, "bom_native_export_unsupported")
        after["reference"] = edit.reference
    confirmation = edit.unit_confirmation
    if line["unit"].casefold() != after["unit"].casefold():
        if (
            not confirmation
            or edit.quantity is None
            or (confirmation.from_unit, confirmation.to_unit, confirmation.quantity)
            != (line["unit"], after["unit"], after["quantity"])
        ):
            reject(400, "bom_unit_confirmation")
    elif confirmation:
        reject(400, "bom_unit_confirmation")
    if line == after:
        reject(400, "invalid_bom_component")
    return after


def plan_copy(db, reader, actor, q):
    """Resolve every path from the capture. The client supplies decisions, never complete replacement BOMs."""
    source = copy_source(reader, q.source_part_number)
    if source["source_fingerprint"] != q.source_fingerprint:
        reject()
    if q.mode == "serial":
        if not source["serial_eligible"] or q.serial_number != q.source_part_number or not q.changes:
            reject(400, "invalid_bom_transition")
    elif q.serial_number is not None:
        reject(400, "invalid_bom_transition")
    assemblies = {a["part_number"]: a for a in source["assemblies"]}
    candidates = current_candidates(reader, ((c.replacement, c.replacement_fingerprint) for c in q.changes))
    affected = {()}
    edits = {}
    for change in q.changes:
        path = change.occurrence_path
        if not path or path in edits:
            reject(400, "invalid_bom_component")
        numbers, line = _resolve_path(assemblies, q.source_part_number, path)
        edits[path] = _edit_line(db, reader, numbers, line, change, candidates)
        affected.update(path[:n] for n in range(1, len(path)))
    selected = {branch.occurrence_path: branch for branch in q.branches}
    if (
        len(q.branches) != len(selected)
        or selected.keys() != affected
        or any(edit.replacement and edit.occurrence_path in affected for edit in q.changes)
    ):
        reject(400, "invalid_bom_component")
    if len({branch.new_part_number for branch in q.branches}) != len(selected):
        reject(409, "bom_number_exists")

    planned = {}
    for path in sorted(affected, key=lambda p: (-len(p), p)):
        branch = selected[path]
        numbers, _ = _resolve_path(assemblies, q.source_part_number, path)
        original = assemblies[numbers[-1]]
        if branch.part_type is not None:
            check_category(db, reader, actor, None, {"part_type": branch.part_type})
        lines = []
        for row in original["lines"]:
            key = (*path, row["line_id"])
            row = edits.get(key, row)
            if child := planned.get(key):
                row = row | dict(
                    part_number=child["new_part_number"],
                    description=child["description"],
                    part_kind="A",
                    part_category=child["part_type"] or row["part_category"],
                )
            lines.append(row)
        planned[path] = dict(
            occurrence_path=list(path),
            source_part_number=numbers[-1],
            new_part_number=validate_text(branch.new_part_number, 31, True),
            description=validate_text(branch.description, 90, True),
            part_type=branch.part_type,
            unit=original["unit"],
            lines=lines,
        )
    return dict(
        source=source,
        branches=list(planned.values()),
        changes=[c.model_dump(mode="json") for c in q.changes],
        serial_link=None,
    )

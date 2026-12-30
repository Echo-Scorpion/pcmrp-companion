"""Engineering can inspect reference BOMs. Material impact stays in Production Planning."""

from collections import Counter, defaultdict
from dataclasses import replace
from datetime import date
from decimal import Context, Decimal

from pcmrp.models import AERIAL_PREFIXES
from pcmrp.production_planning import (
    BomLineSnapshot,
    inventory_demand_roots,
    inventory_material_positions,
    planning_as_of_date,
)
from pcmrp.purchase_sizing import PartOrderTerms, purchase_sizing
from pcmrp.source_dates import bom_line_effective

from .bom_compare import moved_keys, raw
from .bom_editor import source_structure
from .bom_revision_history import RevisionLabels
from .bom_values import EngineeringBomLine


class AnalysisLimit(ValueError):
    """A report must be complete to print or export."""


class StaleDraft(ValueError):
    """A replaced parent has changed since its Preliminary was saved."""


class IncompatibleUnit(ValueError):
    """An effective saved usage cannot be applied to today's stock ledger."""


class _RetainedLine(EngineeringBomLine):
    """Private projection only. A caller cannot nominate a stock unit for a working line."""

    saved_unit: str


def saved_analysis_line(row):
    return _RetainedLine(**raw(row), saved_unit=(row.get("unit") or "").strip())


def _same_unit(saved, current):
    return bool(saved) and saved.casefold() == current.strip().casefold()


class BomGraph:
    def __init__(self, reader, overlays, revisions):
        self.reader = reader
        self.overlays = overlays
        self.revisions = revisions
        self.sources = {}
        self.units = {}
        self.incomparable = set()
        self.draft_bases = {}
        self.branches = {}

    def validate_parent(self, number):
        if number in self.draft_bases:
            source = self.source(number)
            if not source or source[0]["source_fingerprint"] != self.draft_bases[number]:
                raise StaleDraft(number)

    def source(self, number):
        if number not in self.sources:
            self.sources[number] = source_structure(self.reader, number, analysis_only=True)
        return self.sources[number]

    def lines(self, number, proposed, path=()):
        choice = self.branches.get(path) if proposed else None
        if choice:
            part, revision, lines, base = choice
            if part != number:
                raise StaleDraft(number)
            if revision:
                if self.source(number)[0]["source_fingerprint"] != base:
                    raise StaleDraft(number)
                return lines
            proposed = False
        if proposed and number in self.overlays:
            self.validate_parent(number)
            return self.overlays[number]
        if number not in self.sources and not self.reader.parents_with_components([number]):
            return ()
        source = self.source(number)
        return source[1] if source else ()

    def material_lines(self, number, proposed, _path):
        if proposed and number in self.overlays:
            self.validate_parent(number)
            return self.overlays[number]
        if number in self.sources:
            return self.sources[number][1] if self.sources[number] else ()
        # Edited Preliminary parents still validate above; ordinary parts have no source rows.
        if not self.reader.parents_with_components([number]) or self.reader.get_part(number) is None:
            return ()
        return self.reader.material_lines(number)

    def stock_units(self, numbers):
        missing = set(numbers).difference(self.units)
        if missing:
            resolved = self.reader.stock_units(sorted(missing))
            self.units.update({n: resolved.get(n) or (self.reader.get_part(n) or {}).get("UOM") or "" for n in missing})


def effective(line, as_of):
    return bom_line_effective(line.effective_from, line.effective_to, as_of)


def project(graph, root, as_of, build_quantity, proposed, *, structure=True, levels=None, working_usage=None):
    totals = defaultdict(Decimal)
    rows = []
    warnings = set()
    retained = set()
    visits = 0
    # One exact working usage, followed by at most 127 captured usages
    # and a build quantity, each with at most 17 significant float digits.
    arithmetic = Context(prec=80 + 17 * 128) if levels is not None else None
    lines = graph.lines if structure else graph.material_lines
    stack = [(root, (root,), (), (), Decimal(str(build_quantity)), enumerate(lines(root, proposed, ()), 1))]
    while stack:
        parent, path, ids, positions, amount, iterator = stack[-1]
        entry = next(iterator, None)
        if entry is None:
            stack.pop()
            continue
        position, line = entry
        visits += 1
        if visits > 20000 or len(path) > 128:
            raise AnalysisLimit("This structure exceeds the report size")
        if as_of is not None and not effective(line, as_of):
            continue
        number = line.part_number
        next_path = (*path, number)
        next_ids = (*ids, line.line_id) if structure else ()
        next_positions = (*positions, position) if structure else ()
        if arithmetic is None:
            extended = amount * Decimal(str(line.quantity))
        else:
            exact = working_usage.get(line.line_id) if working_usage and not ids else None
            extended = arithmetic.multiply(amount, Decimal(exact or str(line.quantity)))
        if extended.copy_abs() > Decimal("1e100"):
            raise AnalysisLimit("The extended quantity exceeds the supported range")
        totals[number] += extended
        if isinstance(line, _RetainedLine):
            retained.add((number, line.saved_unit))
        master = graph.reader.get_part(number) or {}
        if structure:
            source = graph.source(parent)
            selected = graph.branches.get(ids) if proposed else None
            chosen_revision = selected[1] if selected else graph.revisions.get(parent)
            revision = (chosen_revision if proposed else None) or (source[0]["source_revision"] if source else "")
            rows.append(
                {
                    "path": next_path,
                    "position": position,
                    "position_path": next_positions,
                    "occurrence_path": next_ids,
                    "part_number": number,
                    "description": master.get("DESCRIPT") or "",
                    "category": graph.reader.categories.get(number, ""),
                    "quantity": line.quantity,
                    "extended": float(extended),
                    "item_number": line.item_number,
                    "reference": line.reference,
                    "effective_from": line.effective_from,
                    "effective_to": line.effective_to,
                    "revision": revision,
                    "unit": line.saved_unit if isinstance(line, _RetainedLine) else None,
                }
            )
            if levels is not None:
                rows[-1]["extended_text"] = str(extended)
                if number in path:
                    rows[-1]["review"] = "Cycle · Expansion stopped at this part"
                elif not master:
                    rows[-1]["review"] = "Missing part record · Check this branch"
        if number in path:
            warnings.add(
                "Structural expansion stops at this repeated part. Totals cover the displayed occurrences: "
                + " → ".join(next_path)
            )
        elif levels in (None, "all") or len(path) < levels:
            stack.append(
                (
                    number,
                    next_path,
                    next_ids,
                    next_positions,
                    extended,
                    enumerate(lines(number, proposed, next_ids), 1),
                )
            )
    if not structure:
        # Planning computes in today's stock units. Never apply a retained
        # quantity to a new unit, even when the BOM fingerprint is unchanged.
        graph.stock_units(n for n, _ in retained)
        for number, unit in retained:
            if not _same_unit(unit, graph.units[number]):
                raise IncompatibleUnit(number)
        return rows, totals, warnings
    graph.stock_units(totals)
    unverified_paths = set()
    for row in rows:
        number = row["part_number"]
        current = graph.units[number]
        path = row["occurrence_path"]
        saved = row["unit"]
        if saved is None:
            row["unit"] = current
        elif not _same_unit(saved, current):
            unverified_paths.add(path)
            warnings.add(
                f"{number} · Saved unit {saved or 'unknown'}, current unit {current or 'unknown'}. "
                "Confirm usage. No conversion was applied."
            )
        if levels is not None:
            if path in unverified_paths:
                row.setdefault("review", "Check saved unit against the current stock unit")
            if not row["unit"].strip() or row["unit"].strip().casefold() in {"unknown", "n/a", "—", "-"}:
                row.setdefault("review", "Missing stock unit")
            if path[:-1] in unverified_paths:
                row.setdefault("review", "Check parent usage or unit")
            if row.get("review"):
                unverified_paths.add(path)
        if path in unverified_paths or path[:-1] in unverified_paths:
            unverified_paths.add(path)
            graph.incomparable.add(number)
    return rows, totals, warnings


def reverse_usage(graph, target, as_of):
    native, orders = graph.reader.analysis_index.usage(graph.reader, as_of)
    edited = defaultdict(set)
    for parent, lines in graph.overlays.items():
        for line in lines:
            if effective(line, as_of):
                edited[line.part_number].add(parent)

    def parents(number):
        return native.get(number, frozenset()).difference(graph.overlays) | edited[number]

    # A stale child draft might have removed the only path from the target.
    # Inspect both graphs for the dependency, then return only the selected one.
    if graph.draft_bases:
        frontier, seen = [target], set()
        while frontier:
            part = frontier.pop()
            if part in seen:
                continue
            seen.add(part)
            graph.validate_parent(part)
            frontier.extend((native.get(part, frozenset()) | edited[part]) - seen)
    graph.stock_units([target])
    direct = [
        {
            "part_number": parent,
            "line_id": line.line_id,
            "item_number": line.item_number,
            "quantity": line.quantity,
            "unit": line.saved_unit if isinstance(line, _RetainedLine) else graph.units[target],
            "reference": line.reference,
        }
        for parent in sorted(parents(target))
        for line in graph.lines(parent, True)
        if line.part_number == target and effective(line, as_of)
    ]
    paths, warnings = [], set()
    stack = [(target,)]
    while stack:
        path = stack.pop()
        number = path[0]
        aerial = number.startswith(AERIAL_PREFIXES)
        if len(path) > 1 or number in orders:
            paths.append({"path": path, "sales_orders": list(orders.get(number, ())), "aerial": aerial})
        if len(paths) > 20000 or len(path) > 128:
            raise AnalysisLimit("This where-used list exceeds the report size")
        for parent in sorted(parents(number), reverse=True):
            if parent in path:
                warnings.add("Recursive BOM: " + " → ".join((parent, *path)))
            else:
                stack.append((parent, *path))
    return direct, paths, warnings


def compare_rows(before, after):
    def sibling_order(rows):
        groups = defaultdict(list)
        for row in rows:
            key = row["occurrence_path"]
            groups[key[:-1]].append(key)
        return groups

    previous, current = sibling_order(before), sibling_order(after)
    moved = {k for parent in previous.keys() & current.keys() for k in moved_keys(previous[parent], current[parent])}
    old, new = ({r["occurrence_path"]: r for r in rows} for rows in (before, after))
    differences = []
    for key in dict.fromkeys((*old, *new)):
        a, b = old.get(key), new.get(key)
        fields = []
        if a and b:
            fields = [
                f
                for f in (
                    "part_number",
                    "item_number",
                    "quantity",
                    "extended",
                    "reference",
                    "effective_from",
                    "effective_to",
                    "unit",
                )
                if a[f] != b[f]
            ]
            if key in moved:
                fields.append("position")
            if not fields:
                continue
        change = "added" if a is None else "removed" if b is None else "moved" if fields == ["position"] else "edited"
        differences.append({"change": change, "fields": fields, "before": a, "after": b})
    return differences


MATERIAL_FIELDS = ("order_demand", "shelf_demand", "planning_eligible_on_hand", "open_purchase_supply", "to_make")


def _material_lines(overlays, as_of):
    return {
        parent: tuple(
            BomLineSnapshot(parent, line.part_number, line.quantity, line.item_number)
            for line in lines
            if effective(line, as_of)
        )
        for parent, lines in overlays.items()
    }


def compare_materials(baseline, overlays, as_of, connection=None):
    if not overlays:
        return []
    return MaterialPreview(lambda: baseline).compare(overlays, as_of, connection)


def overlay_snapshot(baseline, overlays):
    """Change only the effective BOM relationships. All supply, demand and policy is shared."""
    retained = [row for row in baseline.bom_lines if row.parent_part_number not in overlays]
    for lines in overlays.values():
        retained.extend(lines)
    return replace(baseline, snapshot_id=baseline.snapshot_id + ":engineering-preview", bom_lines=tuple(retained))


def _compare_positions(baseline, overlays, connection, before):
    proposed = overlay_snapshot(baseline, overlays)
    after = inventory_material_positions(proposed)
    changed = []
    for number in sorted(before):
        old, new = before[number], after[number]
        if baseline.sourcing[number] != proposed.sourcing[number] or any(old[k] != new[k] for k in MATERIAL_FIELDS):
            changed.append(
                {
                    "part_number": number,
                    "before": {k: old[k] for k in MATERIAL_FIELDS} | {"method": baseline.sourcing[number]},
                    "after": {k: new[k] for k in MATERIAL_FIELDS} | {"method": proposed.sourcing[number]},
                }
            )
    terms = {}
    if connection is not None:
        numbers = [row["part_number"] for row in changed]
        for start in range(0, len(numbers), 500):
            terms.update(PartOrderTerms.read_page(connection, numbers[start : start + 500]))
    for change in changed:
        n = change["part_number"]
        for side, plan in (("before", before), ("after", after)):
            pos = change[side]
            sizing = purchase_sizing(plan[n], terms.get(n), sourcing=pos["method"])
            status = sizing["status"]
            if status == "no_shortage":
                label = "None"
            elif status == "make_in_house":
                label = f"Make {pos['to_make']:g} {sizing['stock_unit'] or ''}".strip()
            elif sizing["purchase_quantity"] is not None:
                label = f"Buy {sizing['purchase_quantity']:g} {sizing['purchase_unit'] or ''}".strip()
            else:
                label = {
                    "unknown_pack": "Pack size unknown",
                    "review_sourcing": "Review sourcing",
                    "review_supply": "Review supply",
                    "review_units": "Review units",
                }.get(status, "Review sizing")
            pos["recommendation"] = label
    return changed


class MaterialComparisonScope:
    """Keep every potential demand path and edited parent in both scenarios, even reference and signed rows."""

    def __init__(self, snapshot):
        self.snapshot = snapshot
        self.children = defaultdict(list)
        for line in snapshot.bom_lines:
            self.children[line.parent_part_number].append(line.component_part_number)
        roots = inventory_demand_roots(snapshot)
        self.active = self.reachable(roots, {}, buildable=snapshot.material_assemblies)
        self.baseline_numbers = self.reachable(roots, {})

    def reachable(self, roots, overlays, buildable=None):
        seen = set(roots)
        pending = list(seen)
        while pending:
            parent = pending.pop()
            if buildable is not None and parent not in buildable:
                continue
            for child in self.children.get(parent, ()):
                if child not in seen:
                    seen.add(child)
                    pending.append(child)
            for line in overlays.get(parent, ()):
                if line.component_part_number not in seen:
                    seen.add(line.component_part_number)
                    pending.append(line.component_part_number)
        return seen

    def scoped(self, numbers):
        source = self.snapshot
        return replace(
            source,
            parts=tuple(p for p in source.parts if p.part_number in numbers),
            part_records={n: p for n, p in source.part_records.items() if n in numbers},
            bom_lines=tuple(row for row in source.bom_lines if row.parent_part_number in numbers),
            inventory=tuple(i for i in source.inventory if i.part_number in numbers),
            purchase_supply=tuple(p for p in source.purchase_supply if p.part_number in numbers),
        )


class MaterialPreview:
    """Reuse one scoped baseline and the last successful scenario for this source, policy and date."""

    def __init__(self, capture, *, inventory=None):
        self.capture = capture
        self.inventory = inventory
        self.scope = None
        self.numbers = self.scoped = self.before = self.previous = self.result = None

    def compare(self, overlays, as_of, connection):
        return self.compare_lines(_material_lines(overlays, as_of), connection)

    def compare_lines(self, lines, connection):
        capture = self.capture()
        if self.scope is None or capture is not self.scope.snapshot:
            self.scope = MaterialComparisonScope(capture)
            self.numbers = self.scoped = self.before = self.previous = self.result = None
        if self.previous == lines:
            return self.result
        # Only these parents can have a source-method change. Classification inspects their
        # child part identities. A quantity-only edit on an entirely unreachable parent
        # cannot affect any demand, supply, or sourcing decision.
        if self.scope.active.isdisjoint(lines) and all(
            Counter(self.scope.children.get(parent, ())) == Counter(row.component_part_number for row in rows)
            for parent, rows in lines.items()
        ):
            self.previous, self.result = lines, []
            return self.result
        # All demand roots, all of their descendants and all old/new descendants of
        # each edited BOM stay together. A common component retains every competitor.
        numbers = self.scope.baseline_numbers | self.scope.reachable(lines, lines)
        if self.numbers != numbers:
            scoped = self.scope.scoped(numbers)
            if self.inventory is not None and self.inventory.view["snapshot_id"] == capture.snapshot_id:
                positions = self.inventory.view["parts"]
                before = {part.part_number: positions[part.part_number] for part in scoped.parts}
            else:
                before = inventory_material_positions(scoped)
            self.numbers, self.scoped, self.before = numbers, scoped, before
        result = _compare_positions(self.scoped, lines, connection, self.before)
        self.previous, self.result = lines, result
        return self.result


def _editor_lines(graph, connection, command):
    if not command.editor_revision:
        return command.lines
    root = command.parent_part_number
    header, native = graph.source(root)
    saved = connection.execute(
        "SELECT lines FROM companion_service.preliminary_bom_revisions "
        "WHERE parent_part_number=%s AND source_revision=%s AND revision=%s",
        (root, header["source_revision"], command.editor_revision),
    ).fetchone()
    if not saved:
        raise StaleDraft(root)
    # The editor can omit a working list identical to the captured lines.
    # Text or quantity edits keep a recorded unit, replacement parts do not.
    units = {(row["line_id"], row["part_number"]): (row.get("unit") or "").strip() for row in saved["lines"]}
    lines = command.lines if command.lines is not None else native
    return tuple(
        _RetainedLine(**line.model_dump(), saved_unit=units[key])
        if (key := (line.line_id, line.part_number)) in units
        else line
        for line in lines
    )


def select_graph_versions(graph, connection, command):
    """Apply the same child-version and branch rules to reports and independent comparisons."""
    reader = graph.reader
    root = command.parent_part_number

    records = []
    if command.use_child_drafts:
        records = connection.execute(
            "SELECT d.* FROM (SELECT DISTINCT ON(parent_part_number,source_revision) parent_part_number,source_revision,"
            "source_fingerprint,revision,lines FROM companion_service.preliminary_bom_revisions "
            "ORDER BY parent_part_number,source_revision,revision DESC) AS d "
            "LEFT JOIN LATERAL (SELECT status FROM companion_service.bom_workspace_events e "
            "WHERE e.parent_part_number=d.parent_part_number AND e.source_revision=d.source_revision AND e.revision=d.revision "
            "AND e.action=ANY(%s) ORDER BY e.saved_at DESC,e.event_id DESC LIMIT 1) AS review ON true "
            "WHERE COALESCE(review.status,'preliminary') NOT IN ('retired','verified')",
            (["submit", "approve", "verify", "retire_bom", "recall_bom"],),
        ).fetchall()
    label_parents = {r["parent_part_number"] for r in records} | {c.part_number for c in command.branch_choices}
    labels = RevisionLabels(connection, label_parents if command.mode in ("find", "structure") else [])

    def report_label(number, series, version):
        label = labels.current(number, series, version)
        if not label:
            return "Preliminary"
        return f"Preliminary {label}" if "." in label else f"Revision {label}"

    for row in records:
        number = row["parent_part_number"]
        if number == root or (reader.get_part(number) or {}).get("REV_LEVEL", "") != row["source_revision"]:
            continue
        graph.overlays[number] = tuple(saved_analysis_line(line) for line in row["lines"])
        graph.revisions[number] = report_label(number, row["source_revision"], row["revision"])
        graph.draft_bases[number] = row["source_fingerprint"]
    lines = _editor_lines(graph, connection, command)
    if lines is not None:
        graph.overlays[root] = lines
        graph.revisions[root] = "Working copy"
    for choice in command.branch_choices:
        if not choice.revision:
            graph.branches[choice.occurrence_path] = (choice.part_number, 0, (), None)
            continue
        master = reader.get_part(choice.part_number)
        if not master:
            raise StaleDraft(choice.part_number)
        saved = connection.execute(
            "SELECT lines,source_fingerprint FROM companion_service.preliminary_bom_revisions "
            "WHERE parent_part_number=%s AND source_revision=%s AND revision=%s",
            (choice.part_number, master.get("REV_LEVEL") or "", choice.revision),
        ).fetchone()
        if not saved:
            raise StaleDraft(choice.part_number)
        graph.branches[choice.occurrence_path] = (
            choice.part_number,
            report_label(choice.part_number, master.get("REV_LEVEL") or "", choice.revision),
            tuple(saved_analysis_line(r) for r in saved["lines"]),
            saved["source_fingerprint"],
        )


def analysis(reader, connection, state, actor, command, *, material_impact=None):
    as_of = command.as_of or date.fromisoformat(planning_as_of_date())
    root = command.parent_part_number
    graph = BomGraph(reader, {}, {})
    source = graph.source(root)
    if source is None:
        return 404, {"error": "not_found"}
    if command.source_fingerprint and command.source_fingerprint != source[0]["source_fingerprint"]:
        return 409, {"error": "stale_bom"}
    if command.replacement_part:
        from .bom_bulk_review import replacement_comparison

        result = replacement_comparison(connection, reader, root, command.replacement_part, as_of)
        return 200, {"analysis": dict(mode="where_used", parent_part_number=root, build_quantity=1, **result)}
    try:
        select_graph_versions(graph, connection, command)
    except StaleDraft:
        return 409, {"error": "stale_bom"}
    report = {
        "parent_part_number": root,
        "as_of": as_of.isoformat(),
        "build_quantity": command.build_quantity,
        "mode": command.mode,
    }
    if command.mode == "structure":
        workflow = connection.execute(
            "SELECT status,details FROM companion_service.bom_workspace_events "
            "WHERE parent_part_number=%s AND source_revision=%s "
            "AND revision=COALESCE((SELECT max(revision) FROM companion_service.preliminary_bom_revisions "
            "WHERE parent_part_number=%s AND source_revision=%s),0) "
            "AND action=ANY(%s) ORDER BY saved_at DESC,event_id DESC LIMIT 1",
            (
                root,
                source[0]["source_revision"],
                root,
                source[0]["source_revision"],
                ["submit", "approve", "verify", "retire_bom", "recall_bom"],
            ),
        ).fetchone()
        if workflow:
            report.update(review_status=workflow["status"], effective_date=workflow["details"].get("effective_date"))
    try:
        if command.mode == "where_used":
            parents, paths, warnings = reverse_usage(graph, root, as_of)
            numbers = {n for p in paths for n in p["path"]} | {p["part_number"] for p in parents}
            descriptions = {
                n: master["DESCRIPT"] for n, master in reader.get_parts_batch(numbers).items() if master.get("DESCRIPT")
            }
            report.update(parents=parents, paths=paths, part_descriptions=descriptions, warnings=sorted(warnings))
        elif command.mode == "find":
            rows, _, warnings = project(graph, root, None, command.build_quantity, True)
            report.update(rows=rows, warnings=sorted(warnings))
        elif command.mode == "planning":
            # Reachability and cycle warnings use the same dated walk as the structure report;
            # Material Impact needs neither occurrence metadata nor unit lookups for that walk.
            _, after, warnings = project(graph, root, as_of, command.build_quantity, True, structure=False)
            overlays = {n: ls for n, ls in graph.overlays.items() if n == root or n in after}
            changes = []
            if overlays:
                _, _, previous_warnings = project(graph, root, as_of, command.build_quantity, False, structure=False)
                warnings |= previous_warnings
                try:
                    lines = _material_lines(overlays, as_of)
                    changes = (
                        material_impact(state["active_generation"], state["policy_revision"], as_of, lines)
                        if material_impact is not None
                        else None
                    )
                    if changes is None:
                        changes = reader.compare_materials(lines, as_of)
                except ValueError as exc:
                    if str(exc).startswith("BOM cycle detected at "):
                        return 409, {"error": "recursive_bom"}
                    raise
            numbers = [change["part_number"] for change in changes]
            graph.stock_units(numbers)
            materials = []
            for change in changes:
                number = change["part_number"]
                materials.append(
                    change
                    | {
                        "description": (reader.parts.get(number) or {}).get("DESCRIPT") or "",
                        "category": reader.categories.get(number, ""),
                        "unit": graph.units.get(number, ""),
                    }
                )
            report.update(materials=materials, warnings=sorted(warnings))
        elif command.structure_levels is not None:
            rows, _, warnings = project(
                graph,
                root,
                as_of,
                command.build_quantity,
                True,
                levels=command.structure_levels,
                working_usage=command.structure_usage,
            )
            report.update(
                structure_levels=command.structure_levels,
                structure_count=len(rows),
                rows=rows,
                warnings=sorted(warnings),
            )
        else:
            rows, after, warnings = project(graph, root, as_of, command.build_quantity, True)
            old_rows, before, old_warnings = project(graph, root, as_of, command.build_quantity, False)
            if graph.incomparable:
                warnings.add("Totals exclude components affected by missing or incompatible saved units.")
            report.update(
                rows=rows,
                changes=compare_rows(old_rows, rows),
                totals=[
                    {"part_number": n, "unit": graph.units[n], "before": float(before[n]), "after": float(after[n])}
                    for n in sorted((before.keys() | after.keys()) - graph.incomparable)
                ],
                warnings=sorted(warnings | old_warnings),
            )
    except StaleDraft:
        return 409, {"error": "stale_bom"}
    except IncompatibleUnit:
        return 409, {"error": "bom_unit_confirmation"}
    except AnalysisLimit:
        return 400, {"error": "bom_analysis_limit"}
    return 200, {"analysis": report}

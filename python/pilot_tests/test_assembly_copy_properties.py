"""Bounded checks over the production copy planner using an in-memory source and no database."""

import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service import assembly_copy as planner
from book_builder.service import assembly_copy_workspace as workspace
from book_builder.service import bom_design, bom_number_offers, bom_workspace
from book_builder.service.assembly_copy_values import ReadCopy, SaveCopy
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_number_rule import ApprovedNumberRule
from book_builder.service.bom_workspace import BomProblem
from book_builder.service.bom_workspace_values import CloneBomBranch, DuplicateBom, OfferBomNumber


class EmptyHistory:
    """No saved revisions, reservations or prior events. No SQL execution."""

    def execute(self, *_args):
        return self

    def fetchone(self):
        return None

    def __iter__(self):
        return iter(())


class Capture:
    numeric_items = False

    def __init__(self, children):
        numbers = set(children).union(*children.values())
        self.parts = {
            n: {"DESCRIPT": f"Part {n}", "PART_ASSY": "A" if n in children else "P", "REV_LEVEL": "B", "MODEL_NO": "M1"}
            for n in numbers
        }
        self.master_units = dict.fromkeys(numbers, "EA")
        self.categories = dict.fromkeys(numbers, "FAB")
        self.headers = {}
        self.copy_parents = {}
        self.rows = {}
        for parent, entries in children.items():
            self.rows[parent] = []
            for pos, child in enumerate(entries):
                self.rows[parent].append(
                    dict(
                        PARTNO=child,
                        ITEMNO="4",
                        QTYPER=1.5 if pos % 2 else -2,
                        REFDESMEMO=f"Mount {pos}",
                        EFFDTE="2099-01-01" if pos % 2 else None,
                        EFFENDDTE=None if pos % 2 else "2000-01-01",
                    )
                )
                self.copy_parents.setdefault(child, set()).add(parent)
        self.copy_parents = {n: sorted(parents) for n, parents in self.copy_parents.items()}

    def get_part(self, number):
        return self.parts.get(number)

    def get_parts_batch(self, numbers):
        return {n: self.parts[n] for n in numbers if n in self.parts}

    def parents_with_components(self, numbers):
        return {n for n in numbers if self.rows.get(n)}

    def stock_units(self, numbers):
        return {n: self.master_units[n] for n in numbers if n in self.master_units}

    def get_bom_components(self, number):
        return self.rows.get(number, [])

    def routing(self, number):
        return {"state": "available", "records": self.headers.get(number, [])}

    def copy_fingerprint(self, _numbers):
        return "unchanged synthetic native columns"


def test_duplicate_and_copy_agree_on_orphan_numbers_before_any_design_event(monkeypatch):
    class WouldSave(Exception):
        pass

    def stop_at_event(*_args):
        raise WouldSave

    monkeypatch.setattr(bom_design, "source_template", lambda *_args: {})
    monkeypatch.setattr(bom_workspace, "event", stop_at_event)
    db = EmptyHistory()
    for master, has_lines, referenced, routing in product([False, True], repeat=4):
        children = {"SOURCE": ["LEAF"]}
        if has_lines:
            children["TARGET"] = ["LEAF"]
        if referenced:
            children["OTHER"] = ["TARGET"]
        reader = Capture(children)
        if master:
            reader.parts["TARGET"] = {"PART_ASSY": "P"}
        else:
            reader.parts.pop("TARGET", None)
        if routing:
            reader.headers["TARGET"] = [["Keep this instruction"] + [""] * 19]
        header, _ = source_structure(reader, "SOURCE")
        q = DuplicateBom(
            action="duplicate",
            parent_part_number="SOURCE",
            source_revision="B",
            source_fingerprint=header["source_fingerprint"],
            expected_revision=0,
            new_part_number=" target ",
            description="Independent frame",
        )
        occupied = master or has_lines or referenced or routing
        assert workspace.number_conflicts_for_bom(db, reader, ["FREE", q.new_part_number]) == (
            ["TARGET"] if occupied else []
        )
        with pytest.raises(BomProblem if occupied else WouldSave) as err:
            bom_design.change_design(db, reader, None, q)
        if occupied:
            assert (err.value.status, err.value.code) == (409, "bom_number_exists")


ROOT = "UJI99000001"
OTHER = "UJI99000002"


def family():
    reader = Capture(
        {
            ROOT: ["PANEL", "PANEL"],
            OTHER: ["PANEL"],
            "PANEL": ["LABEL", "LABEL"],
            "ALTERNATE": ["PIN"],
            "UNRELATED": ["LABEL-ES"],
        }
    )
    reader.headers["PANEL"] = [["First", *([""] * 18), "Last"]]
    return reader


def request(source, changes, numbers, mode="design"):
    root = source["assemblies"][0]["part_number"]
    return SaveCopy.model_validate_json(
        json.dumps(
            dict(
                action="save_copy",
                expected_revision=0,
                source_part_number=root,
                source_fingerprint=source["source_fingerprint"],
                mode=mode,
                serial_number=root if mode == "serial" else None,
                branches=[
                    dict(occurrence_path=p, new_part_number=n, description=f"Copy {n}") for p, n in numbers.items()
                ],
                changes=changes,
            )
        )
    )


@pytest.fixture
def recorded(monkeypatch):
    """Replace only the DB boundary. Round trip the plan as a JSON record, with no shared data."""
    events = []
    monkeypatch.setattr(workspace, "parent_lock", lambda *_: True)
    monkeypatch.setattr(workspace, "actor_time", lambda *_: ("Designer", "2026-01-01T00:00:00Z"))
    monkeypatch.setattr(workspace, "event", lambda *args: events.append(json.loads(json.dumps(args[-1]))))
    monkeypatch.setattr(workspace, "load_copy", lambda *_: deepcopy(events[-1]))
    return events


def test_copy_isolates_all_subsets_of_repeated_paths_through_save_and_reopen(recorded):
    db = EmptyHistory()
    reader = family()
    source = planner.copy_source(reader, ROOT)
    second = planner.copy_source(reader, OTHER)
    root, panel = source["assemblies"]
    assert panel["parents"] == [ROOT, OTHER]
    assert source["occurrence_count"] == 6
    _, stamp = planner.copy_candidate(reader, "LABEL-ES")
    # The oracle uses physical positions, independent of line ID sorting and branch order.
    for mask, mode, reverse in product(range(16), ("design", "serial"), (False, True)):
        selected = {(i, j) for i, j in product(range(2), repeat=2) if mask & (1 << (2 * i + j))}
        edits = []
        branches = {(): "FRAME-NEW"}
        for i, j in sorted(selected):
            child_id = root["lines"][i]["line_id"]
            branches[(child_id,)] = f"PANEL-{i}"
            edits.append(
                dict(
                    occurrence_path=[child_id, panel["lines"][j]["line_id"]],
                    replacement="LABEL-ES",
                    replacement_fingerprint=stamp,
                )
            )
        if reverse:
            edits.reverse()
            branches = dict(reversed(branches.items()))
        q = request(source, edits, branches, mode)
        if not selected and mode == "serial":
            prior = len(recorded)
            with pytest.raises(BomProblem) as err:
                workspace.save_copy(db, reader, None, q)
            assert err.value.code == "invalid_bom_transition" and len(recorded) == prior
            continue
        receipt = workspace.save_copy(db, reader, None, q)
        record = recorded[-1]
        workspace.validate_plan(db, reader, None, record["summary"], record["plan"])
        detail = workspace.read_copy(db, reader, ReadCopy(action="copy_detail", proposal_id=receipt["proposal_id"]))
        assert not detail["source_changed"] and detail["conflicts"] == []
        saved = detail["proposal"]
        assert saved["source"] == source and saved["serial_link"] is None
        assert saved["serial_number"] == (ROOT if mode == "serial" else None)
        assert receipt["parents"] == [b["new_part_number"] for b in saved["branches"]]
        assert receipt["parents"][-1] == "FRAME-NEW"
        result = {b["new_part_number"]: b for b in saved["branches"]}
        assert len(result) == len(saved["branches"]) == 1 + len({i for i, _ in selected})
        for i, original in enumerate(root["lines"]):
            actual = result["FRAME-NEW"]["lines"][i]
            if not any(row == i for row, _ in selected):
                assert actual == original
                continue
            number = f"PANEL-{i}"
            assert actual == original | {"part_number": number, "description": f"Copy {number}"}
            assert result[number]["occurrence_path"] == [original["line_id"]]
            for j, before in enumerate(panel["lines"]):
                expected = before
                if (i, j) in selected:
                    expected = before | {"part_number": "LABEL-ES", "description": "Part LABEL-ES"}
                assert result[number]["lines"][j] == expected
        assert planner.copy_source(reader, ROOT) == source
        assert planner.copy_source(reader, OTHER) == second


def test_one_edited_label_requires_exactly_its_own_panel_number_before_save(recorded):
    db = EmptyHistory()
    reader = family()
    source = planner.copy_source(reader, ROOT)
    root, panel = source["assemblies"]
    paths = [(row["line_id"],) for row in root["lines"]]
    for mode, side, label, mask in product(("design", "serial"), range(2), range(2), range(4)):
        recorded.clear()
        edit = dict(occurrence_path=[*paths[side], panel["lines"][label]["line_id"]], reference="Inside")
        numbers = {(): "NEW-FRAME"}
        for index in range(2):
            if mask & (1 << index):
                numbers[paths[index]] = f"NEW-{index}"
        command = request(source, [edit], numbers, mode)
        if mask != 1 << side:
            with pytest.raises(BomProblem) as err:
                workspace.save_copy(db, reader, None, command)
            assert (err.value.status, err.value.code) == (400, "invalid_bom_component")
            assert not recorded
            continue
        receipt = workspace.save_copy(db, reader, None, command)
        assert receipt["parents"] == [f"NEW-{side}", "NEW-FRAME"]
        assert len(recorded) == 1
        copied, frame = recorded[0]["plan"]["branches"]
        assert frame["lines"][side]["part_number"] == f"NEW-{side}"
        assert frame["lines"][1 - side] == root["lines"][1 - side]
        assert copied["lines"][label] == panel["lines"][label] | {"reference": "Inside"}
        assert copied["lines"][1 - label] == panel["lines"][1 - label]
    assert planner.copy_source(reader, ROOT) == source


def test_copy_group_cannot_save_partial_numbers_after_contention_or_a_late_reference(recorded, monkeypatch):
    db = EmptyHistory()
    order = ["A-LEFT", "M-FRAME", "Z-RIGHT"]

    def unavailable(reader, seen, number, reason):
        def lock(_db, requested):
            seen.append(requested)
            if reason == "busy":
                return requested != number
            # A routing appears after planning, just as the last number is locked.
            if len(seen) == len(order):
                reader.headers[number] = [["Retained instruction", *([""] * 19)]]
            return True

        return lock

    for mode, reverse, blocked, cause in product(("design", "serial"), (False, True), order, ("busy", "routing")):
        recorded.clear()
        reader = family()
        source = planner.copy_source(reader, ROOT)
        root, panel = source["assemblies"]
        left, right = (line["line_id"] for line in root["lines"])
        label = panel["lines"][0]["line_id"]
        edits = [dict(occurrence_path=[line, label], reference="Translated") for line in (left, right)]
        numbers = {(): "m-frame", (left,): "a-left", (right,): "z-right"}
        if reverse:
            edits.reverse()
            numbers = dict(reversed(numbers.items()))
        command = request(source, edits, numbers, mode)
        calls = []
        monkeypatch.setattr(workspace, "parent_lock", unavailable(reader, calls, blocked, cause))
        with pytest.raises(BomProblem) as err:
            workspace.save_copy(db, reader, None, command)
        assert err.value.status == 409
        assert err.value.code == ("stale_bom" if cause == "busy" else "bom_number_exists")
        assert calls == (order[: order.index(blocked) + 1] if cause == "busy" else order)
        assert not recorded

        # After the external obstruction clears, one explicit retry saves the entire group.
        reader.headers.pop(blocked, None)
        monkeypatch.setattr(workspace, "parent_lock", lambda *_: True)
        receipt = workspace.save_copy(db, reader, None, command)
        assert len(recorded) == 1 and receipt["revision"] == 1
        assert sorted(receipt["parents"]) == order and receipt["parents"][-1] == "M-FRAME"
        assert recorded[0]["numbers"] == receipt["parents"]
        assert planner.copy_source(reader, ROOT) == source


def test_reopened_copy_cannot_overwrite_newer_edits_or_change_its_original_scope(recorded):
    db = EmptyHistory()
    reader = family()
    sources = {number: planner.copy_source(reader, number) for number in (ROOT, OTHER)}
    modes = ("design", "serial")

    def change(number, mode, version, proposal_id=None):
        source = sources[number]
        line = source["assemblies"][0]["lines"][0]
        edit = dict(occurrence_path=[line["line_id"]], reference=f"Edit {version}")
        command = request(source, [edit], {(): f"FRAME-{version}"}, mode)
        return command.model_copy(update={"proposal_id": proposal_id, "expected_revision": version - 1})

    for initial, proposed, number, expected in product(modes, modes, sources, (1, 2)):
        recorded.clear()
        first = workspace.save_copy(db, reader, None, change(ROOT, initial, 1))
        identity = first["proposal_id"]
        query = ReadCopy(action="copy_detail", proposal_id=identity)
        workspace.save_copy(db, reader, None, change(ROOT, initial, 2, identity))
        before = workspace.read_copy(db, reader, query)
        assert before["proposal"]["root_part_number"] == "FRAME-2"
        command = change(number, proposed, 3, identity).model_copy(update={"expected_revision": expected})
        if expected == 1 or initial != proposed or number != ROOT:
            with pytest.raises(BomProblem) as err:
                workspace.save_copy(db, reader, None, command)
            assert err.value.status == 409
            assert err.value.code == ("stale_bom" if expected == 1 else "invalid_bom_transition")
            assert len(recorded) == 2
            assert workspace.read_copy(db, reader, query) == before
        else:
            workspace.save_copy(db, reader, None, command)
            saved = workspace.read_copy(db, reader, query)["proposal"]
            assert len(recorded) == 3 and saved["revision"] == 3
            assert saved["proposal_id"] == identity and saved["root_part_number"] == "FRAME-3"
            assert saved["branches"][0]["lines"][0]["reference"] == "Edit 3"
            assert saved["mode"] == initial and saved["source_part_number"] == ROOT
            assert saved["serial_number"] == (ROOT if initial == "serial" else None)


def test_saved_replacement_tracks_nested_changes_but_ignores_unrelated_masters(recorded):
    db = EmptyHistory()
    for number, field in product(("LABEL", "PIN", "ALTERNATE", "UNRELATED"), ("REV_LEVEL", "MODEL_NO", "LOCATE")):
        reader = family()
        source = planner.copy_source(reader, ROOT)
        _, stamp = planner.copy_candidate(reader, "ALTERNATE")
        edits = [
            dict(occurrence_path=[row["line_id"]], replacement="ALTERNATE", replacement_fingerprint=stamp)
            for row in source["assemblies"][0]["lines"]
        ]
        q = request(source, edits, {(): "NEW"})
        saved = workspace.save_copy(db, reader, None, q)
        record = recorded[-1]
        detail = ReadCopy(action="copy_detail", proposal_id=saved["proposal_id"])
        assert not workspace.read_copy(db, reader, detail)["source_changed"]
        reader.parts[number][field] = "DIFFERENT"
        changed = number != "UNRELATED"
        assert workspace.read_copy(db, reader, detail)["source_changed"] is changed
        if changed:
            with pytest.raises(BomProblem) as err:
                workspace.validate_plan(db, reader, None, record["summary"], record["plan"])
            assert err.value.code == "stale_bom"
        else:
            workspace.validate_plan(db, reader, None, record["summary"], record["plan"])


def test_copy_unit_changes_require_an_exact_confirmation_at_native_quantity_boundaries():
    db = EmptyHistory()
    reader = family()
    source = planner.copy_source(reader, ROOT)
    path = [source["assemblies"][0]["lines"][0]["line_id"]]
    for unit, confirmation, (qty, fits) in product(
        ("EA", "ea", "FT"),
        ("omit", "exact", "wrong unit", "wrong quantity"),
        (
            (0, False),
            (0.00001, False),
            (0.0001, True),
            (-999999.9999, True),
            (-1000000, False),
            (9999999.9999, True),
            (10000000, False),
        ),
    ):
        reader.master_units["LABEL-ES"] = unit
        _, stamp = planner.copy_candidate(reader, "LABEL-ES")
        edit = dict(occurrence_path=path, replacement="LABEL-ES", replacement_fingerprint=stamp, quantity=qty)
        if confirmation != "omit":
            edit["unit_confirmation"] = dict(
                from_unit="EA",
                to_unit="KG" if confirmation == "wrong unit" else unit,
                quantity=qty + 1 if confirmation == "wrong quantity" else qty,
            )
        q = request(source, [edit], {(): "NEW"})
        confirmed = confirmation == ("exact" if unit == "FT" else "omit")
        if not (confirmed and fits):
            with pytest.raises(BomProblem) as err:
                planner.plan_copy(db, reader, None, q)
            assert err.value.code == ("bom_unit_confirmation" if fits else "invalid_bom_component")
        else:
            lines = planner.plan_copy(db, reader, None, q)["branches"][0]["lines"]
            assert (lines[0]["unit"], lines[0]["quantity"]) == (unit, qty)
            assert lines[1] == source["assemblies"][0]["lines"][1]


def test_selected_branch_rewrites_only_one_parent_occurrence_and_keeps_source_order(monkeypatch):
    reader = family()
    db = EmptyHistory()
    reader._reader = SimpleNamespace(snapshot=SimpleNamespace(conn=EmptyHistory()))
    reader.parts["UNUSED"] = {"PART_ASSY": "A", "DESCRIPT": "Empty assembly"}
    parent, rows = source_structure(reader, ROOT)
    child, parts = source_structure(reader, "PANEL")
    submitted = []
    events = []

    def capture_candidate(_db, _reader, _actor, candidate):
        submitted.append(candidate)
        return None, {"revision": 1}

    monkeypatch.setattr(bom_workspace, "append", capture_candidate)
    monkeypatch.setattr(bom_workspace, "event", lambda *args: events.append(args[-1]))
    for index, choice in product(range(2), (None, (0,), (1,), (1, 0))):
        submitted.clear()
        events.clear()
        q = CloneBomBranch(
            action="clone",
            parent_part_number=ROOT,
            expected_revision=0,
            line_id=rows[index].line_id,
            source_revision="B",
            source_fingerprint=parent["source_fingerprint"],
            component_revision=0,
            component_fingerprint=child["source_fingerprint"],
            variant_part_number="UNUSED",
            reason="One position",
            selected_line_ids=None if choice is None else tuple(parts[n].line_id for n in choice),
        )
        result = bom_workspace.branch(db, reader, None, q)
        assert result["parents"] == [ROOT, "UNUSED"]
        copied, changed = submitted
        assert copied.parent_part_number == "UNUSED" and changed.parent_part_number == ROOT
        assert copied.lines == tuple(line for n, line in enumerate(parts) if choice is None or n in choice)
        assert changed.lines[1 - index] == rows[1 - index]
        assert changed.lines[index] == rows[index].model_copy(update={"part_number": "UNUSED"})
        assert len(events) == 2 and all(e["line_id"] == rows[index].line_id for e in events)
        assert source_structure(reader, ROOT) == (parent, rows)
        assert source_structure(reader, "PANEL") == (child, parts)


def test_branch_destination_rejects_captured_current_and_active_approved_uses(monkeypatch):
    reader = family()
    # Feed records at the two storage boundaries, without interpreting or testing the SQL.
    for captured, same_series, approved, active in product((False, True), repeat=4):
        existing = SimpleNamespace(fetchone=lambda found=captured: (1,) if found else None)
        connection = SimpleNamespace(execute=lambda *_, result=existing: result)
        reader._reader = SimpleNamespace(snapshot=SimpleNamespace(conn=connection))
        row = dict(parent_part_number=OTHER, source_revision="B" if same_series else "A", revision=2, approval=approved)
        db = SimpleNamespace(execute=lambda *_, match=row: [match])
        approval = {"revision": 2 if active else 3}
        monkeypatch.setattr(bom_workspace, "active_approval", lambda *_, result=approval: result)
        if captured or (same_series and (not approved or active)):
            with pytest.raises(BomProblem) as err:
                bom_workspace.require_unused_component(db, reader, "DEST")
            assert err.value.code == "bom_in_use"
        else:
            bom_workspace.require_unused_component(db, reader, "DEST")


def test_duplicated_design_keeps_the_submitted_master_even_if_latest_fields_change():
    for new_design, description, unit in product((True, False), ("", "Other", "Panel"), ("", "ft", "EA")):
        live = dict(new_design=new_design, description=description, unit=unit, source_revision="B")
        saved = {"source": {"description": "Panel", "unit": "EA", "source_revision": "A"}}
        original = deepcopy(live)
        result = bom_design.submitted_design_header(live, saved)
        assert live == original
        assert result["source_revision"] == "B"
        assert (result["description"], result["unit"]) == (("Panel", "EA") if new_design else (description, unit))


def test_expansion_limits_apply_to_placements_not_distinct_parts():
    for count, limit in ((199, 20000), (200, None)):
        reader = Capture({ROOT: ["PANEL"] * 100, "PANEL": ["LABEL"] * count})
        if limit:
            result = planner.copy_source(reader, ROOT)
            assert result["occurrence_count"] == limit and len(result["assemblies"]) == 2
        else:
            with pytest.raises(BomProblem) as err:
                planner.copy_source(reader, ROOT)
            assert err.value.code == "bom_analysis_limit"
    for levels in (127, 128, 129):
        reader = Capture({str(i): [str(i + 1)] for i in range(levels)})
        if levels <= 128:
            assert planner.copy_source(reader, "0")["occurrence_count"] == levels
        else:
            with pytest.raises(BomProblem) as err:
                planner.copy_source(reader, "0")
            assert err.value.code == "bom_analysis_limit"
    for back in ("A", "B", "C"):
        with pytest.raises(BomProblem) as err:
            planner.copy_source(Capture({"A": ["B"], "B": ["C"], "C": [back]}), "A")
        assert err.value.code == "recursive_bom"


def test_variant_number_rule_never_skips_scope_or_leaks_past_the_candidate_budget(monkeypatch):
    class Clock(EmptyHistory):
        now = datetime(2026, 1, 1, tzinfo=UTC)

        def fetchone(self):
            return {"at": self.now}

    db = Clock()
    actor = SimpleNamespace(sid="designer")
    reader = Capture({"PANEL": ["ORPHAN"]})
    del reader.parts["ORPHAN"]
    reader.headers["HELD"] = [["Keep"] + [""] * 19]
    events = []
    monkeypatch.setattr(bom_number_offers, "parent_lock", lambda _, n: n != "LOCKED")
    monkeypatch.setattr(bom_number_offers, "event", lambda *args: events.append(args[-1]))
    q = OfferBomNumber(
        action="offer_number",
        origin_role="variant",
        origin_parent="PANEL",
        origin_line_id="first",
        rule_reference="rule-v1",
    )
    excluded = ["PANEL", "ORPHAN", "HELD", " ", "X" * 32, "A\u2603", "LOCKED"]
    for offset in (0, 1, 7, 98, 99, 100, 101):
        requested = []
        candidates = [excluded[i % len(excluded)] for i in range(offset)] + [" new ", "LATER"]

        def supply(scope, series=candidates, seen=requested):
            assert (scope.role, scope.parent, scope.line_id) == ("variant", "PANEL", "first")
            for number in series:
                seen.append(number)
                yield number

        rule = ApprovedNumberRule("rule-v1", ("variant",), 90, supply)
        for invalid in (
            {"origin_line_id": None},
            {"origin_parent": None},
            {"rule_reference": "old"},
            {"origin_role": "component"},
        ):
            with pytest.raises(BomProblem) as err:
                bom_number_offers.offer_number(db, reader, actor, q.model_copy(update=invalid), rule)
            assert err.value.code == "bom_number_offer_unavailable"
        assert not requested
        prior = len(events)
        if offset >= 100:
            with pytest.raises(BomProblem) as err:
                bom_number_offers.offer_number(db, reader, actor, q, rule)
            assert err.value.code == "bom_number_offer_unavailable"
            assert len(events) == prior
        else:
            receipt = bom_number_offers.offer_number(db, reader, actor, q, rule)
            assert receipt["parents"] == ["NEW"] and len(events) == prior + 1
            assert events[-1]["scope"] == {"role": "variant", "parent": "PANEL", "line_id": "first"}
            assert events[-1]["expires_at"] == (db.now + timedelta(seconds=90)).isoformat()
        assert len(requested) <= 100

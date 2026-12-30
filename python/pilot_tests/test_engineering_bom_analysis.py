"""Structural engineering calculations and material planning have deliberately different scopes."""

from dataclasses import replace
from datetime import date

from book_builder.service.bom_analysis import BomGraph, compare_materials, compare_rows, project, reverse_usage
from book_builder.service.bom_analysis_index import AnalysisIndex
from book_builder.service.bom_analysis_values import BomAnalysis, BomAnalysisQuery
from book_builder.service.bom_values import EngineeringBomLine
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
)


def line(identifier, part, qty=1, **fields):
    return EngineeringBomLine(
        line_id=identifier,
        part_number=part,
        item_number=fields.pop("item", "10"),
        quantity=qty,
        reference=fields.pop("reference", ""),
        effective_from=fields.pop("start", None),
        effective_to=fields.pop("end", None),
        **fields,
    )


class Reader:
    def __init__(self, records, orders=()):
        self.records = records
        self.analysis_index = AnalysisIndex()
        self.categories = {"BRACKET": "CNC PLASMA"}
        self.orders = orders

    def open_sales_orders(self):
        return self.orders

    def get_part(self, number):
        return {"REV_LEVEL": "B", "UOM": "EA", "DESCRIPT": number + " description"}

    def usage_edges(self):
        for parent, rows in self.records.items():
            for row in rows:
                yield parent, row.part_number, row.effective_from, row.effective_to

    def stock_units(self, numbers):
        return {n: "EA" for n in numbers}


def graph_for(records, edits=None, orders=()):
    reader = Reader(records, orders)
    graph = BomGraph(reader, edits or {}, {})
    graph.sources = {
        n: ({"source_revision": "B"}, records.get(n, []))
        for n in {
            *records,
            *(r.part_number for rows in records.values() for r in rows),
            *(r.part_number for rows in (edits or {}).values() for r in rows),
        }
    }
    return graph


def test_analysis_index_bounds_native_lines_text_and_parents():
    index = AnalysisIndex()
    index.MAX_PARENTS, index.MAX_LINES, index.MAX_TEXT = 2, 3, 30
    loads = []

    def load(key, count=1, ref=""):
        def build():
            loads.append(key)
            return "fingerprint", (line("id", key, reference=ref),) * count

        return index.occurrences((key, "A"), build)

    for k in ("A", "B", "A", "C", "A", "B"):
        load(k)
    assert loads == ["A", "B", "C", "B"]
    load("L", 4)
    load("T", ref="!" * 50)
    load("B")
    assert loads[-2:] == ["L", "T"]
    load("D", 3)
    load("E", ref="x" * 22)
    load("D", 3)
    assert loads[-3:] == ["D", "E", "D"]


def test_native_usage_never_inherits_drafts_or_mutable_result_orders():
    records = {"A": [line("one", "COMP", end="2026-12-12")], "B": [line("two", "COMP", start="2026-12-13")]}
    orders = [{"PARTNO": "B", "SONO": "123", "QTYORD": 1, "QTYFILL": 0}]
    graph = graph_for(records, orders=orders)
    today = date(2026, 12, 13)
    direct, paths, _ = reverse_usage(graph, "COMP", today)
    assert [entry["part_number"] for entry in direct] == ["B"]
    paths[0]["sales_orders"].clear()
    graph.overlays = {"A": [line("edited", "COMP")], "B": ()}
    assert [entry["line_id"] for entry in reverse_usage(graph, "COMP", today)[0]] == ["edited"]
    graph.overlays = {}
    assert reverse_usage(graph, "COMP", today)[1][0]["sales_orders"] == ["123"]
    assert [entry["line_id"] for entry in reverse_usage(graph, "COMP", date(2026, 12, 12))[0]] == ["one"]


def test_one_variant_changes_six_to_seven_and_keeps_distinct_signed_occurrences():
    two = [line("ped1", "PED"), line("ped2", "PED")]
    data = {"UVI10001": two, "UVI10002": two, "PED": [line("b", "BRACKET", 3)], "PED-V": [line("b", "BRACKET", 4)]}
    graph = graph_for(data, {"UVI10001": [two[0], two[1].model_copy(update={"part_number": "PED-V"})]})
    today = date(2026, 12, 7)
    old, prior, _ = project(graph, "UVI10001", today, 1, False)
    new, total, warnings = project(graph, "UVI10001", today, 1, True)
    assert not warnings and prior["BRACKET"] == 6 and total["BRACKET"] == 7
    assert project(graph, "UVI10002", today, 1, True)[1]["BRACKET"] == 6
    assert project(graph, "UVI10001", today, 2, True)[1]["BRACKET"] == 14
    assert len({r["occurrence_path"] for r in new}) == 4
    assert len(compare_rows(old, new)) == 2
    assert new[-1]["category"] == "CNC PLASMA"
    assert (
        BomAnalysis.model_validate(
            {
                "parent_part_number": "UVI10001",
                "as_of": "2026-12-07",
                "build_quantity": 1,
                "mode": "structure",
                "rows": tuple(new),
            }
        )
        .rows[-1]
        .extended
        == 4
    )


def test_inclusive_dates_unrestricted_find_and_cycle_notice():
    rows = [
        line("same", "DECAL", 6, start="2026-12-07", end="2026-12-07"),
        line("offset", "DECAL", -2),
        line("future", "DECAL", 20, start="2026-12-08"),
        line("loop", "ROOT"),
    ]
    graph = graph_for({"ROOT": rows})
    dated, totals, warnings = project(graph, "ROOT", date(2026, 12, 7), 2, False)
    assert len(dated) == 3 and totals["DECAL"] == 8 and warnings
    assert len(project(graph, "ROOT", None, 1, False)[0]) == 4
    assert project(graph, "ROOT", date(2026, 12, 8), 1, False)[1]["DECAL"] == 18


def test_where_used_includes_duplicate_occurrences_intermediate_orders_and_distinct_paths():
    graph = graph_for(
        {
            "SUB": [line("one", "DECAL", 5), line("two", "DECAL", -2)],
            "UVI10001": [line("ped", "SUB")],
            "UVI10002": [line("ped", "SUB")],
        },
        orders=[
            {"SONO": "015629", "PARTNO": "UVI10001", "QTYORD": 2, "QTYFILL": 1},
            {"SONO": "016366", "PARTNO": "SUB", "QTYORD": 1, "QTYFILL": 0},
            {"SONO": "closed", "PARTNO": "UVI10002", "QTYORD": 1, "QTYFILL": 1},
        ],
    )
    direct, paths, warnings = reverse_usage(graph, "DECAL", date(2026, 12, 7))
    assert not warnings and [r["line_id"] for r in direct] == ["one", "two"]
    assert [(r["path"][0], r["aerial"], r["sales_orders"]) for r in paths] == [
        ("SUB", False, ["016366"]),
        ("UVI10001", True, ["015629"]),
        ("UVI10002", True, []),
    ]


def test_material_change_uses_open_demand_actual_stock_open_po_and_minimum_only():
    root, waiting, leaf = "UVI10001", "UVI10002", "DECAL"
    base = PlanningSnapshot(
        "test",
        "2026-12-07",
        InventoryAreaPolicy("v", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        (
            PartSnapshot(root, "A", "ready", 0),
            PartSnapshot(waiting, "P", "future", 0),
            PartSnapshot(leaf, "P", "leaf", 0, minimum_stock=3, maximum_stock=100),
        ),
        (BomLineSnapshot(root, leaf, 4, "10"), BomLineSnapshot(waiting, leaf, 20, "10")),
        (InventoryAreaQuantity(leaf, "STORES", 2),),
        (PurchaseSupplySnapshot("p", leaf, 2, 0, "2026-12-01", "OPEN"),),
        (
            DemandSnapshot("d1", "015629", root, 1, "2026-12-28"),
            DemandSnapshot("d2", "016366", waiting, 2, "2027-06-01"),
        ),
    )
    before = compare_materials(base, {waiting: [line("a", leaf, 1000)]}, date(2026, 12, 7))
    assert before == []
    (change,) = compare_materials(
        base, {root: [line("positive", leaf, 8), line("cancel", leaf, -2)]}, date(2026, 12, 7)
    )
    assert change["part_number"] == leaf
    assert [change[v]["order_demand"] for v in ("before", "after")] == [4, 6]
    assert [change[v]["to_make"] for v in ("before", "after")] == [3, 5]
    assert change["after"]["shelf_demand"] == 3 and change["after"]["open_purchase_supply"] == 2
    assert base.bom_lines[0].quantity_per == 4
    import sqlite3
    from contextlib import closing

    from pcmrp.purchase_sizing import PartOrderTerms

    with closing(sqlite3.connect(":memory:")) as connection:
        PartOrderTerms.seal(connection, [PartOrderTerms(leaf, "EA", "BOX", "10", "10", None, False)])
        (unresolved,) = compare_materials(base, {root: [line("increase", leaf, 16)]}, date(2026, 12, 7), connection)
        assert unresolved["before"]["recommendation"] == "Review supply"
        reconciled = replace(
            base, parts=tuple(replace(p, aggregate_on_order=2) if p.part_number == leaf else p for p in base.parts)
        )
        (packed,) = compare_materials(reconciled, {root: [line("increase", leaf, 16)]}, date(2026, 12, 7), connection)
    assert packed["before"]["recommendation"] == "Buy 1 BOX"
    assert packed["after"]["recommendation"] == "Buy 2 BOX"


def test_query_rejects_unversioned_edits_and_duplicate_ids():
    import pytest
    from pydantic import ValidationError

    values = {"mode": "structure", "parent_part_number": "ROOT", "lines": (line("repeat", "PART"),) * 2}
    with pytest.raises(ValidationError):
        BomAnalysisQuery(**values)
    with pytest.raises(ValidationError):
        BomAnalysisQuery(**values, source_fingerprint="0" * 64)


def test_mixed_occurrence_versions_and_stale_shadowed_reverse_link():
    import pytest

    from book_builder.service.bom_analysis import StaleDraft

    graph = graph_for({"A": [line("left", "PED"), line("right", "PED")], "PED": [line("b", "BRACKET", 3)]})
    graph.sources["PED"][0]["source_fingerprint"] = "current"
    graph.branches[("left",)] = ("PED", "Preliminary 0.2", [line("b", "BRACKET", 4)], "current")
    graph.branches[("right",)] = ("PED", 0, (), None)
    rows, totals, _ = project(graph, "A", date(2026, 12, 7), 1, True)
    assert totals["BRACKET"] == 7
    assert [(r["position_path"], r["revision"]) for r in rows if r["part_number"] == "BRACKET"] == [
        ((1, 1), "Preliminary 0.2"),
        ((2, 1), "B"),
    ]
    graph.branches[("left",)] = ("PED", "Preliminary 0.2", [], "changed")
    with pytest.raises(StaleDraft):
        project(graph, "A", None, 1, True)
    graph.overlays["PED"] = []
    graph.draft_bases["PED"] = "changed"
    with pytest.raises(StaleDraft):
        reverse_usage(graph, "BRACKET", date(2026, 12, 7))


def test_adding_a_sibling_does_not_mark_other_occurrences_moved():
    graph = graph_for(
        {"A": [line("b", "B"), line("c", "C")]}, {"A": [line("new", "B"), line("b", "B"), line("c", "C")]}
    )
    old, _, _ = project(graph, "A", None, 1, False)
    new, _, _ = project(graph, "A", None, 1, True)
    assert [r["change"] for r in compare_rows(old, new)] == ["added"]


def test_material_preview_reuses_exact_edits_and_invalidates_for_a_new_capture(monkeypatch):
    from book_builder.service import bom_analysis as subject
    from pcmrp.production_planning import plan_inventory

    today = date(2026, 12, 7)
    root, leaf = "UVI10001", "COMP"
    snapshot = PlanningSnapshot(
        "generation-1",
        today.isoformat(),
        InventoryAreaPolicy("v", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        (PartSnapshot(root, "A", "", 0), PartSnapshot(leaf, "P", "", 0)),
        (BomLineSnapshot(root, leaf, 2, "10"),),
        (InventoryAreaQuantity(leaf, "STORES", 1),),
        (),
        (DemandSnapshot("sale", "015629", root, 1, "2026-12-20"),),
    )
    calls = []
    original = subject.inventory_material_positions

    def measured(capture):
        calls.append(capture)
        positions = original(capture)
        full = plan_inventory(capture).to_dict()["parts"]
        for part, position in positions.items():
            for field in subject.MATERIAL_FIELDS:
                assert position[field] == full[part][field]
            assert position["evidence"]["shortages"] == list(full[part]["evidence"]["shortages"])
            assert position["evidence"]["supply"] == list(full[part]["evidence"]["supply"])
        return positions

    monkeypatch.setattr(subject, "inventory_material_positions", measured)
    preview = subject.MaterialPreview(lambda: snapshot)
    records = {root: [line("same", leaf, 4)]}
    assert preview.compare(records, today, None)[0]["after"]["to_make"] == 3
    initial_count = len(calls)
    assert preview.compare(records, today, None)[0]["after"]["to_make"] == 3
    assert len(calls) == initial_count
    assert preview.compare({root: [line("same", leaf, 3)]}, today, None)[0]["after"]["to_make"] == 2
    assert len(calls) == initial_count + 1
    snapshot = replace(snapshot, snapshot_id="generation-2", inventory=())
    assert preview.compare(records, today, None)[0]["after"]["to_make"] == 4


def test_material_scope_preserves_competing_sales_shelf_shortages_and_new_children():
    from book_builder.service import bom_analysis as subject

    root, rival, old, new, shared, floor, deficit, idle = (
        "UVI10001",
        "OTHER",
        "LEFT",
        "RIGHT",
        "PIN",
        "FLOOR",
        "NEG",
        "IDLE",
    )
    today = date(2026, 12, 7)
    base = PlanningSnapshot(
        "all",
        today.isoformat(),
        InventoryAreaPolicy("v", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        tuple(
            PartSnapshot(
                n,
                "A" if n in (root, rival, old, new, floor, deficit, idle) else "P",
                n,
                0,
                minimum_stock=1 if n == floor else 0,
            )
            for n in (root, rival, old, new, shared, floor, deficit, idle)
        ),
        tuple(
            BomLineSnapshot(p, c, q, "1")
            for p, c, q in [
                (root, old, 2),
                (rival, shared, 5),
                (old, shared, 2),
                (new, shared, 3),
                (floor, shared, 2),
                (deficit, new, 1),
            ]
        ),
        (InventoryAreaQuantity(shared, "STORES", 4), InventoryAreaQuantity(deficit, "STORES", -2)),
        (PurchaseSupplySnapshot("po", shared, 2, 0, "2026-12-01", "OPEN", peg_demand_id="sale"),),
        (
            DemandSnapshot("sale", "00001", root, 3, "2026-12-20"),
            DemandSnapshot("rival", "00002", rival, 1, "2026-12-15"),
        ),
    )
    edit = {root: [line("new", new, 4), line("adjust", shared, -1)]}
    # Compare every changed quantity and recommendation against an unfiltered MRP.
    expected = subject._compare_positions(
        base, subject._material_lines(edit, today), None, subject.inventory_material_positions(base)
    )
    assert compare_materials(base, edit, today) == expected
    assert any(row["part_number"] == shared for row in expected)
    probe = subject.MaterialPreview(lambda: base)
    probe.compare(edit, today, None)
    assert idle not in probe.scoped.part_records and idle not in {p.part_number for p in probe.scoped.parts}
    # A BOM's sourcing can change even when it has no demand. The fast path must preserve that row.
    base = replace(base, parts=base.parts + (PartSnapshot("UVI10003", "", "", 0),))
    inactive = {"UVI10003": [line("first", shared, 1)]}
    expected = subject._compare_positions(
        base, subject._material_lines(inactive, today), None, subject.inventory_material_positions(base)
    )
    assert len(expected) == 1
    assert expected[0]["before"]["method"] == "review" and expected[0]["after"]["method"] == "make"
    assert compare_materials(base, inactive, today) == expected


def test_material_walk_stops_at_a_missing_master_even_when_old_bom_rows_remain():
    graph = graph_for({"PARENT": [line("orphan", "ARCHIVED")]})
    del graph.sources["ARCHIVED"]
    graph.reader.get_part = lambda number: None if number == "ARCHIVED" else {"UOM": "EA"}
    graph.reader.parents_with_components = lambda _: {"ARCHIVED"}
    graph.reader.material_lines = lambda _: (line("obsolete-child", "UNRELATED"),)
    assert set(project(graph, "PARENT", None, 1, True, structure=False)[1]) == {"ARCHIVED"}

"""Sizing decorates one already-netted shortage. Supplier terms never add another demand calculation."""

import json
import shutil
from dataclasses import replace
from datetime import date

import pytest

from book_builder.document_preparation import prepared_node, restored_node
from book_builder.production_book_planning import plan_book_unit_trees
from book_builder.production_work_orders import capture_individual_inputs
from book_builder.service.api import InventoryRow, PurchaseSizing
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy_values import PolicyValues
from pcmrp.models import book_work_order_groups
from pcmrp.production_planning import BomLineSnapshot
from pcmrp.purchase_sizing import PartOrderTerms, purchase_sizing
from pcmrp.purchase_supply import project_purchase_supply
from pcmrp.sourcing import resolve_supply_methods
from pilot_tests.test_service_policy import baseline
from tests.test_purchase_source import part, purchase
from tests.test_source_generation import prepare, source_files, write_table


def terms(stock="EA", purchased="EA", multiple=12, ratio=1, observed=(), *, standard=None):
    return PartOrderTerms.from_source(
        "ITEM",
        {"UNIT": stock, "POUNIT": purchased, "ORDMULT": multiple, "PORATIO": ratio, "ORDQTY": standard},
        set(observed),
    )


def size(shortage, rule, supply=(), *, sourcing="buy"):
    return purchase_sizing({"to_make": shortage, "evidence": {"supply": supply}}, rule, sourcing=sourcing)


def supplied_type(method):
    policy = baseline().model_dump()
    policy["part_types"] = tuple(
        row | {"sourcing": method} if row["name"] == "CNC Plasma" else row for row in policy["part_types"]
    )
    return PolicyValues.model_validate(policy)


@pytest.mark.parametrize(
    ("shortage", "multiple", "expected"), [(17, 12, 24), (24, 12, 24), (24.01, 12, 36), (0.3, 0.1, 0.3)]
)
def test_decimal_order_multiple(shortage, multiple, expected):
    result = size(shortage, terms(multiple=multiple))
    assert result["status"] == "sized" and result["source"] == "pcmrp_order_multiple"
    assert result["rounded_stock_quantity"] == result["purchase_quantity"] == expected


def test_discrete_purchase_unit_with_declared_conversion_but_no_order_multiple():
    result = size(26, terms(" ea ", " pkg ", 0, 25, ("PKG",)))
    assert result["source"] == "pcmrp_purchase_package"
    assert result["status"] == "sized" and result["stock_unit"] == "EA" and result["purchase_unit"] == "PKG"
    assert (result["order_multiple_stock"], result["rounded_stock_quantity"], result["purchase_quantity"]) == (
        25,
        50,
        2,
    )
    result = size(15, terms("EA", "BOX", 20, 10))
    assert result["purchase_quantity"] == 2 and result["source"] == "pcmrp_order_multiple"


@pytest.mark.parametrize(
    ("rule", "status"),
    [
        (None, "unknown_pack"),
        (terms("FT", "YD", 0, 3), "unknown_pack"),
        (terms("EA", "EA", 6, 3), "review_units"),
        (terms("EA", "BOX", 6, 4), "review_units"),
        (terms("EA", "", 12, 1), "review_units"),
        (terms("EA", "BOX", 12, 0), "review_units"),
        (terms("EA", "BOX", 12, 12, ("BOX", "PALLET")), "review_units"),
        (terms("FT", "YD", 1, 3), "review_units"),
        (terms("EA", "PKG", -2, 5), "review_units"),
    ],
)
def test_uncertain_terms_leave_exact_demand_to_user(rule, status):
    result = size(1, rule)
    assert result["status"] == status and result["purchase_quantity"] is None
    assert result["rounded_stock_quantity"] is None


@pytest.mark.parametrize(
    "source,reason",
    [
        ({"kind": "aggregate_on_order"}, "purchase_supply_reconciliation"),
        ({"kind": "inventory_area", "classification": "UNREVIEWED", "quantity": 2}, "unreviewed_inventory"),
        (
            {
                "kind": "purchase_line",
                "eligible": False,
                "open_commitment": True,
                "reason_codes": ["purchase_supply_hold"],
            },
            "purchase_supply_hold",
        ),
    ],
)
def test_uncertain_supply_blocks_order_advice(source, reason):
    assert size(7, terms(), [source])["review_reasons"] == [reason]
    assert size(7, terms(), [source])["status"] == "review_supply"
    assert size(7, terms(), [source])["purchase_quantity"] is None
    assert size(0, terms(), [source])["purchase_quantity"] == 0


def test_explicit_pack_ratio_is_preserved_even_when_both_labels_say_package():
    result = size(5, terms("PKG", "PKG", 0, 2, ("PKG",)))
    assert result["status"] == "sized"
    assert result["rounded_stock_quantity"] == 6 and result["purchase_quantity"] == 3
    assert size(5, terms("PKG", "PKG", 0, 2, ("EA",)))["status"] == "review_units"
    assert size(5, terms("PKG", "", 4, 2))["status"] == "review_units"


def test_explicit_identical_units_need_no_conversion():
    assert size(7, terms(ratio=None))["purchase_quantity"] == 12
    assert size(7, terms("EA", "PKG", 12, None))["status"] == "review_units"


@pytest.mark.parametrize(("shortage", "expected"), [(17, 25), (50, 25), (51, 26)])
def test_whole_packages_respect_standard_order_floor(shortage, expected):
    result = size(shortage, terms("EA", "PKG", 0, 2, standard=50))
    assert result["standard_order_stock"] == 50
    assert result["purchase_quantity"] == expected and result["rounded_stock_quantity"] == 2 * expected


@pytest.mark.parametrize(
    ("unit", "shortage", "standard", "expected"),
    [("EA", 17, 50, 50), ("FT", 5.25, 3.5, 5.25), ("FT", 0.25, 1.75, 1.75), ("PKG", 2.2, 2, 3)],
)
def test_same_unit_standard_order_sets_a_floor_without_inventing_a_pack(unit, shortage, standard, expected):
    result = PurchaseSizing.model_validate_json(json.dumps(size(shortage, terms(unit, unit, 0, 1, standard=standard))))
    assert result.status == "sized" and result.source is None and result.order_multiple_stock is None
    assert result.standard_order_stock == standard
    assert result.purchase_quantity == result.rounded_stock_quantity == expected


def test_standard_order_does_not_guess_conversions_or_generate_unneeded_orders():
    assert size(0, terms("EA", "EA", 0, 1, standard=50))["purchase_quantity"] == 0
    assert size(17, terms("EA", "EA", 0, 1))["status"] == "unknown_pack"
    assert size(17, terms("FT", "YD", 0, 3, standard=50))["status"] == "unknown_pack"
    assert size(17, terms("EA", "EA", 0, 3, standard=50))["status"] == "review_units"


@pytest.mark.parametrize("shortfall,expected_excess", [(3, 82), (18, 67), (85, None), (86, None)])
def test_vendor_minimum_reports_units_above_the_shelf_maximum(shortfall, expected_excess):
    plan = {
        "to_make": shortfall,
        "stock_targets": {"minimum": 5, "maximum": 20, "shortage_to_minimum": shortfall},
        "evidence": {"supply": []},
    }
    result = purchase_sizing(plan, terms(multiple=0, standard=100), sourcing="buy")
    assert result["rounded_stock_quantity"] == 100
    assert result.get("above_maximum_stock") == expected_excess
    unknown = purchase_sizing(plan, terms(purchased="", multiple=0, standard=100), sourcing="buy")
    assert unknown["status"] == "unknown_pack" and unknown["purchase_quantity"] is None
    assert unknown.get("above_maximum_stock") == expected_excess


@pytest.mark.parametrize(("units_per_pack", "over_maximum"), [(10, None), (22, None), (30, 8)])
def test_purchase_pack_covers_the_minimum_shortage_and_checks_the_resulting_shelf(units_per_pack, over_maximum):
    # Eight units remain after orders. Two are needed to restore a minimum of ten.
    plan = {
        "to_make": 2,
        "stock_targets": {"minimum": 10, "maximum": 30, "shortage_to_minimum": 2},
        "evidence": {"supply": []},
    }
    result = purchase_sizing(plan, terms("EA", "BOX", 0, units_per_pack), sourcing="buy")
    assert result["purchase_quantity"] == 1
    assert result["rounded_stock_quantity"] == units_per_pack
    assert result.get("above_maximum_stock") == over_maximum


def test_explicit_order_multiple_takes_precedence_over_standard_order():
    result = size(17, terms("EA", "PKG", 4, 2, standard=50))
    assert result["purchase_quantity"] == 10 and result["rounded_stock_quantity"] == 20


def test_small_real_shortage_above_a_large_shelf_refill_rounds_up_to_the_next_supplier_lot():
    plan = {
        "to_make": 899_999_999.0,
        "evidence": {"shortages": [{"quantity": 899_999_999}, {"quantity": 1e-9}], "supply": []},
    }
    result = purchase_sizing(plan, terms(multiple=1), sourcing="buy")
    assert result["purchase_quantity"] == 900_000_000


def test_closed_and_fulfilled_po_units_do_not_invalidate_current_purchase_terms():
    capture = project_purchase_supply(
        [purchase(COMPLETE="Y", UNIT="CYL"), purchase(PONO="01", QTYREC=7, UNIT="BX"), purchase(PONO="02")],
        [part(ORDMULT=12)],
    )
    assert size(7, capture.order_terms[0])["purchase_quantity"] == 12


def test_sealed_two_file_service_view_reads_pack_without_admin_source_or_extra_demand(tmp_path):
    from tests.test_source_generation import make_plan

    archived = prepare(tmp_path / "archived", source_files(tmp_path / "dbfs", order_multiple=12))
    staged = tmp_path / "work" / archived.directory.name
    staged.mkdir(parents=True)
    for name in ("generation.json", "snapshot.db"):
        shutil.copyfile(archived.directory / name, staged / name)
    reader_generation = replace(archived, directory=staged)
    with reader_generation.open_reader() as (reader, supply):
        original = make_plan(reader, supply).inventory().view["parts"]["COMP"]["to_make"]
    with LocalInventoryViews().open(reader_generation, supplied_type("buy"), date(2026, 10, 8)) as view:
        regular = view.read("query", {"search": "COMP", "limit": 1})["result"]
        requested = view.read("query", {"search": "COMP", "limit": 1, "include_purchase_sizing": True})["result"]
        assert regular["planning"] == requested["planning"]
        assert regular["items"][0]["to_make"] == requested["items"][0]["to_make"] == original == 7
        assert "purchase_sizing" not in regular["items"][0]
        assert "planning_eligible_on_hand" not in regular["items"][0]
        row = InventoryRow.model_validate_json(json.dumps(requested["items"][0]))
        assert row.purchase_sizing.status == "sized" and row.purchase_sizing.purchase_quantity == 12
        assert row.planning_eligible_on_hand == -2


def test_bought_part_with_only_a_negative_balance_keeps_exact_shortage_and_sizes_the_purchase(tmp_path):
    files = source_files(tmp_path / "dbfs", stock=-7, ordered=7, sales_quantity=0, order_multiple=10)
    generation = prepare(tmp_path / "sealed", files)
    with LocalInventoryViews().open(generation, supplied_type("buy"), date(2026, 10, 8)) as view:
        result = view.read(
            "query", {"search": "COMP", "include_purchase_sizing": True, "include_demand_breakdown": True}
        )
    (item,) = result["result"]["items"]
    row = InventoryRow.model_validate_json(json.dumps(item))
    assert (row.planning_eligible_on_hand, row.open_purchase_supply, row.allocated_supply) == (-7, 5, 5)
    assert (row.order_demand, row.shelf_demand, row.system_demand, row.to_make) == (0, 0, 0, 2)
    assert (row.purchase_sizing.status, row.purchase_sizing.purchase_quantity) == ("sized", 10)


def test_sealed_generation_from_previous_release_keeps_shortage_and_reports_unknown_terms(tmp_path, monkeypatch):
    # Seal the exact earlier SQLite schema under its own real manifest and snapshot hash.
    monkeypatch.setattr(PartOrderTerms, "seal", staticmethod(lambda _connection, _terms: None))
    generation = prepare(tmp_path / "old", source_files(tmp_path / "dbfs", order_multiple=12))
    with LocalInventoryViews().open(generation, supplied_type("buy"), date(2026, 10, 8)) as view:
        row = view.read("query", {"search": "COMP", "include_purchase_sizing": True})["result"]["items"][0]
    assert (row["planning_eligible_on_hand"], row["open_purchase_supply"], row["to_make"]) == (-2, 5, 7)
    assert row["purchase_sizing"]["status"] == "unknown_pack" and row["purchase_sizing"]["purchase_quantity"] is None


def test_sourcing_uses_one_plan_for_shelf_refill_child_demand_and_order_advice(tmp_path):
    files = tmp_path / "dbfs"
    # Reuse real SALES and PURCHASE layouts. Its single purchase is already fulfilled.
    source_files(files, ordered=2)
    cases = {
        "COMP": ("P", "DECAL"),
        "BUY-LEAF": ("P", ""),
        "NATIVE-ASSY": ("A", ""),
        "UNKNOWN": ("", ""),
        "BUY-WITH-BOM": ("P", ""),
        "RAW-BUY": ("A", "PURCHASED"),
        "RAW-FAB": ("P", "FAB"),
        "SHARED-BUY": ("A", "FAB"),
    }
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); PARTTYPE C(20); ONHAND N(12,2); ONORDER N(12,2); "
        "AREA2QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6); ORDQTY N(9,2); "
        "MINQTY N(13,3); MAXQTY N(13,3)",
        [
            dict(PARTNO="UTLN-TEST", PART_ASSY="A", UNIT="EA", POUNIT="EA", PORATIO=1),
            dict(PARTNO="CHILD", PART_ASSY="P", UNIT="EA", POUNIT="EA", PORATIO=1),
        ]
        + [
            dict(
                PARTNO=number,
                PART_ASSY=kind,
                PARTTYPE=raw,
                ONHAND=56,
                ONORDER=0,
                UNIT="EA",
                POUNIT="EA",
                PORATIO=1,
                ORDQTY=200,
                MINQTY=10,
                MAXQTY=20,
            )
            for number, (kind, raw) in cases.items()
        ],
    )
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [dict(BOMNO="UTLN-TEST", PARTNO=number, ITEMNO=str(index), QTY=66) for index, number in enumerate(cases, 1)]
        + [
            dict(BOMNO=parent, PARTNO="CHILD", ITEMNO="1", QTY=1)
            for parent in ("BUY-WITH-BOM", "SHARED-BUY", "RAW-FAB")
        ],
    )
    source = prepare(tmp_path / "generation", {path.name: path.read_bytes() for path in files.iterdir()})
    payload = baseline().model_dump()
    purchased = payload["part_types"][0] | {"name": "PURCHASED"}
    decal = payload["part_types"][1] | {"name": "MARKINGS", "is_work_order": False, "sourcing": "make"}
    payload["part_types"] += (purchased, decal)
    override = payload["overrides"][0]
    payload["overrides"] = (
        override | {"ticket_type": "MARKINGS"},
        override | {"part_number": "SHARED-BUY", "ticket_type": "PURCHASED"},
    )
    with LocalInventoryViews().open(source, PolicyValues.model_validate(payload), date(2026, 10, 8)) as view:
        regular = view.read("query", {"limit": 100})["result"]
        purchasing = view.read(
            "query", {"limit": 100, "include_purchase_sizing": True, "include_demand_breakdown": True}
        )["result"]
        rows = {row["partno"]: row for row in purchasing["items"]}
        assert regular["aggregates"] == purchasing["aggregates"]
        # The native Parts keep their own finished requirements. The native
        # assembly shares their reference BOM but is explicitly bought whole.
        assert rows["CHILD"]["system_demand"] == rows["CHILD"]["to_make"] == 0
        assert (rows["CHILD"]["order_demand"], rows["CHILD"]["shelf_demand"]) == (0, 0)
        report = view.read("production_orders", {"aerials": ["UTLN-TEST"], "sales_order": ["SO1"]})["result"]
        report_rows = {row["part_number"]: row for row in report["items"]}
        assert report_rows["RAW-FAB"]["net_needed"] > 0
        assert "BUY-WITH-BOM" not in report_rows
        for number in ("RAW-BUY", "SHARED-BUY"):
            assert report_rows[number]["qty_required"] > 0 and report_rows[number]["net_needed"] == 0
        # The Book keeps descriptive BOMs visible even where the planning
        # calculation stops at a purchased assembly or a native Part.
        with view._planning.operation() as capture:
            _, trees = plan_book_unit_trees(view._source, capture, [{"part_number": "UTLN-TEST", "sales_order": "SO1"}])
            nodes = {node.part_number: node for node in trees[0]}
            assert nodes["RAW-FAB"].children[0].qty_required == 0
            assert nodes["SHARED-BUY"].children[0].qty_required == 0
            enabled = {n.ticket_type for n in nodes.values()}
            tickets = {n.part_number for _, group in book_work_order_groups(trees[0], enabled) for n in group}
            assert "RAW-FAB" in tickets and "COMP" not in tickets
            for number, old_make, new_make in (("RAW-FAB", False, True), ("SHARED-BUY", True, False)):
                stored = prepared_node(nodes[number])
                assert restored_node(stored).is_made is new_make
                stored.pop("make_in_house")
                assert restored_node(stored).is_made is old_make
            prepared, _ = capture_individual_inputs(
                view._source, view._planning, [{"part_number": "UTLN-TEST", "qty": 2}]
            )
            manual = {node.part_number: node for node in prepared[0][2].children}
            assert [node.part_number for node in manual["RAW-FAB"].children] == ["CHILD"]
            assert not manual["SHARED-BUY"].children
        for number in cases:
            row = InventoryRow.model_validate_json(json.dumps(rows[number]))
            assert (row.order_demand, row.shelf_demand) == (66, 10)
            detail = view.read("detail", {"part_number": number})["result"]
            assert row.to_make == detail["net_needed"] == row.stock_targets.replenishment_quantity == 20
            assert row.stock_targets.shortage_to_minimum == 20
            result = row.purchase_sizing
            if number in {"BUY-LEAF", "BUY-WITH-BOM", "RAW-BUY", "SHARED-BUY"}:
                assert result.status == "sized" and result.purchase_quantity == 200
                assert result.above_maximum_stock == 170
            else:
                assert result.status == ("review_sourcing" if number == "UNKNOWN" else "make_in_house")
                assert result.stock_unit == "EA" and result.purchase_unit is None
                assert result.standard_order_stock is result.order_multiple_stock is result.above_maximum_stock is None
                assert result.purchase_quantity is result.rounded_stock_quantity is result.source is None
        assert "purchase_sizing" not in view.read("query", {"search": "COMP"})["result"]["items"][0]


def test_in_house_replenishment_still_flags_uncertain_supply_without_vendor_terms():
    result = size(30, terms(standard=200), [{"kind": "aggregate_on_order"}], sourcing="make")
    assert result["status"] == "review_supply" and result["review_reasons"] == ["purchase_supply_reconciliation"]
    assert result["purchase_quantity"] is None and result["standard_order_stock"] is None


def test_current_buy_assignment_wins_on_a_recognized_finished_aerial_with_a_part_flag():
    policy = baseline().model_dump()
    policy["part_types"] += (policy["part_types"][0] | {"name": "PURCHASED"},)
    override = policy["overrides"][0]
    policy["overrides"] = (override | {"part_number": "UTLN-BOUGHT", "ticket_type": "PURCHASED"},)
    config = PolicyValues.model_validate(policy).inputs().configuration
    parts = {name: {"PART_ASSY": "P", "RAW_PARTTYPE": ""} for name in ("UTLN-BOUGHT", "UTLN-BUILT", "ORDINARY")}
    lines = tuple(BomLineSnapshot(parent, "BOLT", 1, "1") for parent in parts)
    assert resolve_supply_methods(parts, lines, config) == {
        "UTLN-BOUGHT": "buy",
        "UTLN-BUILT": "make",
        "ORDINARY": "buy",
    }

"""MRP Date Lock belongs to a specific PO line, never the stock quantity."""

from datetime import date

import pytest

from book_builder.service.inventory_view import LocalInventoryViews
from pcmrp.purchase_reporting import capture_purchases
from pcmrp.purchase_supply import read_purchase_supply
from pcmrp.reader import PcmrpReader
from tests.test_delivery_risk import planning_page, purchase_lines, sales_lines, sealed
from tests.test_purchase_sizing import supplied_type
from tests.test_source_generation import source_files, write_table

TODAY = date(2026, 10, 8)
PO_1 = "pcmrp-po-line:000123:0001"
PO_2 = "pcmrp-po-line:000123:0002"


def write_purchases(files, *lines, extra_fields="", lock_type="L"):
    write_table(
        files,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); "
        f"COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4); MRPLOCK {lock_type}" + extra_fields,
        [
            {
                "PONO": "000123",
                "ITEMNO": f"{index:04d}",
                "PARTNO": "COMP",
                "ONORDER": 5,
                "QTYREC": 2,
                "COMPLETE": "N",
                "DLRYDATE": "10/23/2026",
                "UNIT": "EA",
                "MRPLOCK": True,
                **line,
            }
            for index, line in enumerate(lines, 1)
        ],
    )


def locked_sources(detail):
    return {line["supply_id"] for line in detail["evidence"]["supply"] if line.get("mrp_date_locked") is True}


def test_unreadable_logical_on_another_line_cannot_hide_a_valid_lock(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=6)
    write_purchases(files, {"COMPLETE": "Y"}, {}, {"MRPLOCK": False})
    # Corrupt only two logical bytes in this synthetic DBF, including a closed order.
    path = files / "PURCHASE.DBF"
    raw = bytearray(path.read_bytes())
    start = int.from_bytes(raw[8:10], "little")
    width = int.from_bytes(raw[10:12], "little")
    for index in (1, 3):
        raw[start + index * width - 1] = ord("!")
    path.write_bytes(raw)
    reader = PcmrpReader(str(files))
    captured, history, _ = capture_purchases(reader)
    assert history is not None and len(history) == 3
    assert captured == read_purchase_supply(reader)
    assert captured.date_locked_ids == (PO_2,)
    assert captured.closed_rows == 1 and len(captured.supply) == 2
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), TODAY) as view:
        part = next(row for row in planning_page(view).items if row.partno == "COMP")
        assert part.to_make == 4 and part.delivery_risk.mrp_date_locked is True
        assert locked_sources(view.read("detail", {"part_number": "COMP"})["result"]) == {PO_2}


def test_unrecognized_optional_field_preserves_existing_history_and_counts(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=3)
    write_purchases(files, {"MRPLOCK": 1}, lock_type="F(12,2)")
    captured, history, units = capture_purchases(PcmrpReader(str(files)))
    assert history is not None and units["COMP"] == "EA"
    assert history[0]["PONO"] == "000123"
    assert not captured.date_locked_ids
    assert captured.supply[0].quantity_ordered == 5 and captured.supply[0].quantity_received == 2


def test_only_positive_lock_evidence_for_identified_open_balance_survives_capture(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=9)
    write_purchases(
        files,
        {"MRPLOCK": False},
        {},
        {"COMPLETE": "Y"},
        {"QTYREC": 5},
        {"PARTNO": "UNKNOWN"},
        {"MRPLOCK": None},
    )
    raw = PcmrpReader(str(files))
    direct = read_purchase_supply(raw)
    projected, history, _ = capture_purchases(raw)
    assert projected == direct and history is not None
    assert (direct.closed_rows, direct.fulfilled_rows, len(direct.exclusions)) == (1, 1, 1)
    assert direct.date_locked_ids == (PO_2,)
    # An unreadable optional reporting field must not erase a readable lock or stop Planning.
    write_purchases(files, {}, extra_fields="; COST F(12,2)")
    fallback, history, _ = capture_purchases(raw)
    assert fallback.date_locked_ids == (PO_1,) and history is None


@pytest.mark.parametrize(
    ("need", "due", "conflict"),
    [
        ("10/20/2026", "10/19/2026", False),
        ("10/20/2026", "10/20/2026", False),
        ("10/20/2026", "10/21/2026", True),
        ("10/20/2026", "", True),
        ("", "10/21/2026", True),
        ("", "", True),
        ("10/20/2026", "10/07/2026", False),  # Overdue, still before this need.
        ("10/06/2026", "10/07/2026", True),  # Overdue and after this need.
    ],
)
def test_date_lock_only_flags_earlier_or_unknown_allocated_order(tmp_path, need, due, conflict):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=3, order_multiple=5)
    sales_lines(files, ("SO1", "COMP", 4, need))
    write_purchases(files, {"DLRYDATE": due})
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), TODAY) as view:
        (part,) = planning_page(view).items
        assert (part.order_demand, part.open_purchase_supply, part.allocated_supply) == (4, 3, 3)
        assert (part.to_make, part.purchase_sizing.purchase_quantity) == (1, 5)
        risk = part.model_dump(mode="json").get("delivery_risk", {})
        assert risk.get("mrp_date_locked") is (True if conflict else None)
        assert risk.get("held", 0) == 0
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert locked_sources(detail) == {PO_1}
        (allocation,) = detail["evidence"]["allocations"]
        assert (allocation["supply_id"], allocation["quantity"]) == (PO_1, 3)
        assert detail["net_needed"] == 1


@pytest.mark.parametrize("second_need", ["10/23/2026", "10/22/2026", None])
def test_never_apply_one_po_line_lock_to_a_different_need(tmp_path, second_need):
    files = tmp_path / "dbfs"
    source_files(files, stock=0, aggregate_on_order=6)
    orders = [("EARLY", "COMP", 3, "10/20/2026")]
    if second_need:
        orders.append(("LATER", "COMP", 2, second_need))
    sales_lines(files, *orders)
    write_purchases(files, {"MRPLOCK": False, "DLRYDATE": "10/21/2026"}, {})
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), TODAY) as view:
        (part,) = planning_page(view).items
        risk = part.delivery_risk
        assert risk.first_demand.planning_demand_id == "demand:EARLY:COMP:1"
        assert risk.mrp_date_locked is (True if second_need == "10/22/2026" else None)
        detail = view.read("detail", {"part_number": "COMP"})["result"]
        assert locked_sources(detail) == {PO_2}
        assert [a["supply_id"] for a in detail["evidence"]["allocations"]] == ([PO_1, PO_2] if second_need else [PO_1])
        assert part.to_make == detail["net_needed"] == 0


def test_shelf_replenishment_has_no_sales_deadline_even_with_a_lock(tmp_path):
    files = tmp_path / "dbfs"
    source_files(files, stock=2, sales_quantity=0, aggregate_on_order=3, stock_targets=(10, 12))
    write_purchases(files, {})
    with LocalInventoryViews().open(sealed(files), supplied_type("buy"), TODAY) as view:
        (part,) = planning_page(view).items
        assert part.delivery_risk.after_need == 3
        assert part.delivery_risk.first_demand.kind == "minimum_stock"
        assert "mrp_date_locked" not in part.delivery_risk.model_dump(mode="json")
        assert locked_sources(view.read("detail", {"part_number": "COMP"})["result"]) == {PO_1}


def test_reopening_old_or_new_snapshot_preserves_planning_and_only_annotates_the_locked_line(tmp_path):
    results = []
    for label, locked in (("old", None), ("clear", False), ("locked", True)):
        parent = tmp_path / label
        parent.mkdir()
        files = parent / "dbfs"
        source_files(files, stock=0, aggregate_on_order=3)
        if locked is None:
            purchase_lines(files, (5, 2, "10/23/2026"))
        else:
            write_purchases(files, {"MRPLOCK": locked})
        generation = sealed(files)
        for _ in range(2):
            with LocalInventoryViews().open(generation, supplied_type("buy"), TODAY) as view:
                part = next(row for row in planning_page(view).items if row.partno == "COMP")
                detail = view.read("detail", {"part_number": "COMP"})["result"]
                assert locked_sources(detail) == ({PO_1} if locked else set())
                assert part.delivery_risk.model_dump().get("mrp_date_locked") is (True if locked else None)
                assert part.delivery_risk.after_need == 3 and part.to_make == 7
                if locked is not None:
                    for line in detail["evidence"]["supply"]:
                        line.pop("mrp_date_locked", None)
                    assert locked_sources(view.read("detail", {"part_number": "COMP"})["result"]) == (
                        {PO_1} if locked else set()
                    )
                    results.append(detail)
    assert all(detail == results[0] for detail in results)

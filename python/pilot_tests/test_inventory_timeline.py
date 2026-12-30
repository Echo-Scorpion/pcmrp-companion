"""Inventory reconciles the dated, allocated evidence of one synthetic Planning result."""

import json
from datetime import date
from uuid import uuid4

from pilot_tests.test_service_policy import baseline
from tests.test_source_generation import prepare, write_table

from book_builder.service.api import PlanningDetail
from book_builder.service.inventory_view import LocalInventoryViews


def timeline_source(root, *, stores=5, received=0, ordered=2, due="10/22/2026"):
    directory = root / uuid4().hex
    directory.mkdir()
    write_table(
        directory,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "AREA7QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
        [
            dict(
                PARTNO="CLIP", PART_ASSY="P", ONHAND=stores, ONORDER=ordered - received, AREA7QTY=3,
                PORATIO=1, UNIT="EA", POUNIT="EA"
            )
        ],
    )
    write_table(directory, "BOM", "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)", [])
    write_table(
        directory,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [dict(SONO="SO1", PARTNO="CLIP", ORQTYREQ=7, QTYSHIP=0, COMPLETE="N", DATEREQ="10/20/2026")],
    )
    write_table(
        directory,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); REJQTY N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        [
            dict(
                PONO="000516", ITEMNO="0001", PARTNO="CLIP", ONORDER=ordered, QTYREC=received,
                REJQTY=0, COMPLETE="Y" if received == ordered else "N", UNIT="EA", DLRYDATE=due
            )
        ],
    )
    return prepare(root / uuid4().hex, {p.name: p.read_bytes() for p in directory.iterdir()}, capture=uuid4().hex)


def test_inventory_timeline_explains_late_coverage_without_increasing_the_shortage(tmp_path):
    with LocalInventoryViews().open(timeline_source(tmp_path), baseline(), date(2026, 10, 8)) as view:
        planning = view.read("detail", {"part_number": "CLIP"})["result"]
        (row,) = view.read("query", {"search": "CLIP"})["result"]["items"]
    detail = PlanningDetail.model_validate_json(json.dumps(planning))
    assert detail.on_hand == 5 and detail.system_demand == 7
    assert row["to_make"] == detail.net_needed == 0
    (demand,) = detail.evidence.demands
    assert demand["need_by_date"] == "2026-10-20"
    assert demand["coverage"] == {"stock": 5, "after_need": 2}
    areas = {s["area_slot"]: s for s in detail.evidence.supply if s["kind"] == "inventory_area"}
    assert areas["STORES"]["eligible"] is True
    assert (areas["AREA7"]["classification"], areas["AREA7"]["quantity"]) == ("UNREVIEWED", 3)
    (order,) = (row for row in detail.evidence.supply if row["kind"] == "purchase_line")
    assert (order["supply_id"], order["available_date"]) == ("pcmrp-po-line:000516:0001", "2026-10-22")

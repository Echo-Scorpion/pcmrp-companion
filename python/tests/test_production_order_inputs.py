"""Canonical Report rows are reusable with retained inputs, without desktop state."""

from datetime import date

from book_builder.production_planning_service import ProductionPlanning
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_retained_planning_exposes_the_preserved_report_rows(planning_handler):  # noqa: F811
    owner = ProductionPlanning(
        snapshot_reader=planning_handler.snap_reader,
        inputs=planning_handler.db.capture_planning_inputs(),
        as_of=date(2026, 9, 4),
    )
    plan, rows = owner.production_orders(["UTLN3000"])
    assert plan["mode"] == plan["authoritative_path"] == "canonical"
    assert plan["writes_permitted"] is False
    assert plan["as_of_date"] == "2026-09-04"
    assert rows == [
        {
            "part_number": "ASSY-SINGLE",
            "description": "SINGLE LEVEL ASSEMBLY",
            "ticket_type": "ASSEMBLY",
            "qty_required": 2.0,
            "on_hand": 0.0,
            "net_needed": 2.0,
            "lead_days": 3,
            "lead_source": "pcmrp",
        },
        {
            "part_number": "UTLN3000",
            "description": "BASELINE SINGLE LEVEL UNIT",
            "ticket_type": "ASSEMBLY",
            "qty_required": 1.0,
            "on_hand": 0.0,
            "net_needed": 1.0,
            "lead_days": 5.0,
            "lead_source": "pcmrp",
        },
    ]


def test_selected_orders_keep_complete_quantities_and_canonical_purchase_supply(planning_handler):  # noqa: F811
    planning_handler.snapshot.conn.execute(
        "INSERT INTO sales (sono,partno,dession,custcorp,custpo,qtyord,qtyfill,acctno,"
        "datereq,dateship,serial,complete,orderdate) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            "S3001",
            "UTLN3000",
            "SECOND SAME-MODEL ORDER",
            "SANITIZED CUSTOMER",
            "PO-3001",
            2.0,
            0.0,
            "SANITIZED",
            "2026-11-15",
            "",
            "BASE-3001",
            "",
            "2026-09-02",
        ),
    )
    planning_handler.snapshot.conn.commit()
    planning_handler.db.conn.execute(
        "INSERT INTO purchase_orders (po_number,source_line_id,supplier,part_number,qty_ordered,qty_received,"
        "expected_date,status,synced_from_pcmrp) VALUES (?,?,?,?,?,?,?,?,?)",
        ("PO-DATED-SINGLE", "0001", "SANITIZED", "ASSY-SINGLE", 2.0, 0.0, "2026-11-01", "submitted", 1),
    )
    planning_handler.db.conn.commit()
    owner = ProductionPlanning(
        snapshot_reader=planning_handler.snap_reader,
        inputs=planning_handler.db.capture_planning_inputs(),
        as_of=date(2026, 11, 2),
    )
    plan, rows = owner.production_orders(["UTLN3000"], sales_orders=["S3000", "S3001"])
    assert rows[0]["part_number"] == "ASSY-SINGLE"
    assert rows[0]["qty_required"] == 6.0
    assert rows[0]["net_needed"] == 4.0
    rows[0]["qty_required"] = -999
    plan["items"].clear()
    repeated_plan, repeated_rows = owner.production_orders(["UTLN3000"], sales_orders=["S3000", "S3001"])
    assert repeated_plan["items"] and repeated_rows[0]["qty_required"] == 6.0

"""The Planning owner preserves captures, independent results and invalidation."""

import hashlib
import json
import sqlite3
from datetime import date
from decimal import Decimal
from types import MappingProxyType
from unittest.mock import patch

import pytest

from book_builder.production_planning_service import ProductionPlanning
from pcmrp import production_planning as engine
from pcmrp.db import LocalDB
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


@pytest.fixture
def planning(planning_handler):  # noqa: F811
    return ProductionPlanning(snapshot_reader=planning_handler.snap_reader, db=planning_handler.db)


def test_allocation_orders_eligible_sources_once_per_occurrence_before_and_after_claiming_a_deficit():
    supply = engine.PurchaseSupplySnapshot
    first = engine.DemandSnapshot("d1", "SO1", "P", 4, None)
    second = engine.DemandSnapshot("d2", "SO2", "P", 1, None)
    snapshot = engine.PlanningSnapshot(
        "ledger",
        "2026-12-13",
        engine.InventoryAreaPolicy("v1", tuple(engine.InventoryAreaRule(a, "AVAILABLE") for a in ("A", "B"))),
        (engine.PartSnapshot("P", "P", "", 12),),
        (),
        tuple(engine.InventoryAreaQuantity("P", area, qty) for area, qty in (("A", 5), ("B", -7), ("C", 100))),
        (
            supply("general", "P", 2, 0, None, "OPEN"),
            supply("held", "P", 40, 0, None, "OPEN", held=True),
            supply("other", "P", 7, 0, None, "OPEN", peg_demand_id="d2"),
            supply("designated", "P", 3, 0, None, "OPEN", peg_demand_id="d1"),
        ),
        (first, second),
    )
    ledger = engine._SupplyLedger(snapshot)
    with patch.object(ledger, "_ordered_sources", wraps=ledger._ordered_sources) as sources:
        a = ledger.consume("P", Decimal(4), first)
        b = ledger.consume("P", Decimal(1), second)
        assert (a.planning_available, a.inventory_deficit, a.to_make) == (3, 2, 1)
        assert a.allocations == [("designated", 3), ("general", 2)]
        assert (b.planning_available, b.inventory_deficit, b.to_make) == (7, 0, 0)
        assert b.allocations == [("other", 1)]
        assert sources.call_count == 2


def test_material_compare_keeps_signed_allocations_without_constructing_unused_document_rows(monkeypatch):
    snapshot = engine.PlanningSnapshot(
        "impact",
        "2026-12-13",
        engine.InventoryAreaPolicy("v1", (engine.InventoryAreaRule("A", "AVAILABLE"),)),
        (
            engine.PartSnapshot("ROOT", "A", "", 0),
            engine.PartSnapshot("SUB", "A", "", 0),
            engine.PartSnapshot("P", "P", "", 0),
        ),
        (
            engine.BomLineSnapshot("ROOT", "P", 3, "10"),
            engine.BomLineSnapshot("ROOT", "SUB", 1, "20"),
            engine.BomLineSnapshot("SUB", "P", 6, "30"),
            engine.BomLineSnapshot("ROOT", "P", -2, "40"),
        ),
        (engine.InventoryAreaQuantity("P", "A", -1),),
        (engine.PurchaseSupplySnapshot("receipt", "P", 2, 0, None, "OPEN"),),
        (engine.DemandSnapshot("d", "SO", "ROOT", 1, None),),
    )
    ordinary = engine.plan_inventory(snapshot).to_dict()["parts"]
    assert ordinary["P"]["to_make"] == 6
    allocated = engine._plan_canonical_selected
    seen = []

    def observe(*args, **kwargs):
        nodes, evidence = allocated(*args, **kwargs)
        seen.append((len(nodes), len(evidence["allocations"]), len(evidence["inventory_deficits"])))
        return nodes, evidence

    monkeypatch.setattr(engine, "_plan_canonical_selected", observe)
    positions = engine.inventory_material_positions(snapshot)
    for part, row in positions.items():
        for field, value in row.items():
            if field == "evidence":
                assert value == {k: ordinary[part][field][k] for k in ("supply", "shortages")}
            else:
                assert value == ordinary[part][field]
    assert seen == [(0, 0, 0)]


def test_pinned_policy_handoff_preserves_historical_capture_identity(planning_handler):  # noqa: F811
    inputs = planning_handler.db.capture_planning_inputs()
    original = ProductionPlanning(
        snapshot_reader=planning_handler.snap_reader, inputs=inputs, as_of=date(2026, 10, 8), source_purchase_supply=()
    )
    before = original.inventory()
    # An edit can change the middle of the signed content. Hash the long BOM
    # prefix once on capture, then resume from that point for repeated edits.
    with patch.object(engine.hashlib, "sha256", wraps=hashlib.sha256) as hasher:
        owner = original.with_policy(inputs)
        owner = owner.with_policy(inputs)
        assert not any(call.args and b'"bom":' in call.args[0] for call in hasher.call_args_list)
    snapshot = owner.capture()
    historical = json.dumps(
        {
            "as_of_date": snapshot.as_of_date,
            "bom": snapshot.bom_records,
            "capture_format": 12,
            "configuration": snapshot.configuration,
            "demands": snapshot.demands,
            "parts": snapshot.part_records,
            "policy": snapshot.policy,
            "purchase_supply": snapshot.purchase_supply,
            "sales": snapshot.sales_records,
        },
        default=lambda item: dict(item) if isinstance(item, MappingProxyType) else vars(item),
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    assert snapshot.snapshot_id == "planning:" + hashlib.sha256(historical).hexdigest()[:20]
    assert owner.inventory().view["parts"] is before.view["parts"]
    assert owner.inventory().view is not before.view


def test_capture_and_inventory_reuse_engine_results(planning_handler, planning):  # noqa: F811
    expected = engine.capture_planning_snapshot(planning_handler.snap_reader, planning_handler.db)
    expected_plan = engine.plan_inventory(expected).to_dict()
    with (
        patch.object(engine, "capture_planning_snapshot", wraps=engine.capture_planning_snapshot) as capture,
        patch.object(engine, "plan_inventory", wraps=engine.plan_inventory) as calculate,
    ):
        first = planning.capture()
        result = planning.inventory()
        assert planning.capture() is first
        assert planning.inventory() is result
        assert first == expected
        assert result.to_dict() == expected_plan
        assert capture.call_count == 1
        assert calculate.call_count == 1


def test_retained_inputs_are_detached_and_never_follow_live_backend_changes(planning_handler):  # noqa: F811
    from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration

    current = planning_handler.db.capture_planning_inputs()
    types = tuple(dict(row) for row in current.configuration.part_types)
    values = CompanionPlanningInputs(
        PlanningConfiguration(dict(current.configuration.overrides), types, current.configuration.lead_overrides),
        current.schedule_orders,
        current.purchase_orders,
    )
    retained = ProductionPlanning(snapshot_reader=planning_handler.snap_reader, inputs=values)
    first = retained.capture()
    types[0]["default_lead_time_days"] = 999
    planning_handler.db.set_part_lead_override("BUY-BOLT", 100)
    assert retained.capture() is first
    assert first.configuration.part_types[0]["default_lead_time_days"] != 999
    with pytest.raises(ValueError, match="Choose one"):
        ProductionPlanning(snapshot_reader=planning_handler.snap_reader, inputs=values, db=planning_handler.db)
    with pytest.raises(ValueError, match="Choose one"):
        ProductionPlanning(snapshot_reader=planning_handler.snap_reader)


def test_pdf_history_does_not_recapture_unchanged_planning_inputs(planning_handler, planning):  # noqa: F811
    before = planning.capture()
    items = [{"part_number": "ASSY-FRAME", "qty": 3}]
    checked = planning_handler.handle_request("preflight_check", {"items": items})
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "idempotency_key": "history-cache-regression",
            "delivery_mode": "pdf",
            "items": items,
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "completed"
    after = planning.capture()
    assert after == before, "The actual planning inputs and fingerprint remain unchanged"
    assert after is before, "A PDF history write must not rebuild unchanged Planning inputs"


def test_inventory_exports_do_not_share_mutable_results(planning):
    plan = planning.inventory()
    original = plan.to_dict()
    changed = plan.to_dict()
    changed["parts"]["BUY-BOLT"]["evidence"].clear()
    changed["parts"]["BUY-BOLT"]["to_make"] = -999
    assert planning.inventory().to_dict() == original


def test_inventory_view_is_read_only_and_part_exports_are_independent(planning):
    plan = planning.inventory()
    with pytest.raises(TypeError):
        plan.view["parts"]["BUY-BOLT"]["to_make"] = -999
    with pytest.raises(TypeError):
        plan.view["parts"]["BUY-BOLT"]["evidence"]["supply"][0]["quantity"] = -999
    exported = plan.part("BUY-BOLT")
    expected = plan.to_dict()["parts"]["BUY-BOLT"]
    assert exported == expected
    exported["evidence"]["supply"].clear()
    assert plan.part("BUY-BOLT") == expected


@pytest.mark.parametrize("external", [False, True])
def test_backend_writes_invalidate_capture(planning_handler, planning, external):  # noqa: F811
    first = planning.capture()
    db = planning_handler.db
    writer = sqlite3.connect(db.db_path) if external else db.conn
    try:
        writer.execute(
            """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered)
               VALUES ('TEST-PO', 'SYNTHETIC', 'BUY-BOLT', 2)"""
        )
        writer.commit()
        changed = planning.capture()
        assert changed.snapshot_id != first.snapshot_id
        assert changed.purchase_supply[-1].quantity_ordered == 2
    finally:
        if external:
            writer.close()


def test_rolled_back_purchase_inputs_never_replace_the_committed_capture(planning_handler, planning):  # noqa: F811
    committed = planning.capture()
    writer = planning_handler.db.conn
    writer.execute(
        """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered)
           VALUES ('UNCOMMITTED-PO', 'SYNTHETIC', 'BUY-BOLT', 5)"""
    )
    try:
        transient = planning.capture()
        assert transient == committed, "Captures see committed inputs, never the writer transaction"
    finally:
        writer.rollback()
    restored = planning.capture()
    assert restored == committed
    assert planning.capture() is restored


def test_external_history_preserves_capture_but_purchase_changes_refresh_it(
    publication_backends,  # noqa: F811
    planning_handler,  # noqa: F811
):
    active, external = publication_backends
    owner = ProductionPlanning(snapshot_reader=planning_handler.snap_reader, db=active)
    before = owner.capture()
    external.create_job("production_document_delivery", {"delivery_mode": "pdf"})
    after_history = owner.capture()
    assert after_history == before
    if isinstance(active, LocalDB):
        assert after_history is before
    else:
        assert after_history is not before, "PostgreSQL remains conservatively recaptured"
    external.execute(
        """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered)
           VALUES ('EXTERNAL-PO', 'SYNTHETIC', 'BUY-BOLT', 7)"""
    )
    changed = owner.capture()
    assert changed.snapshot_id != before.snapshot_id
    assert changed.purchase_supply[-1].quantity_ordered == 7


def test_external_historical_peg_change_refreshes_purchase_capture(planning_handler, planning):  # noqa: F811
    db = planning_handler.db
    db.execute(
        "INSERT INTO schedule_orders (id, aerial_id, sales_order, model) VALUES (501, 'UTLN1000', 'S1000', 'SYNTHETIC')"
    )
    db.execute(
        """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered, order_id)
           VALUES ('PEGGED-PO', 'SYNTHETIC', 'BUY-BOLT', 2, 501)"""
    )
    before = planning.capture()
    assert before.purchase_supply[0].peg_demand_id == "demand:S1000:UTLN1000:1"
    with sqlite3.connect(db.db_path) as external:
        external.execute("UPDATE schedule_orders SET sales_order='S2000', aerial_id='UTLN2000' WHERE id=501")
    changed = planning.capture()
    assert changed.snapshot_id != before.snapshot_id
    assert changed.purchase_supply[0].peg_demand_id == "demand:S2000:UTLN2000:1"


def test_failed_companion_recheck_preserves_cache_without_serving_unverified_inputs(
    planning_handler,  # noqa: F811
    planning,
    monkeypatch,
):
    before = planning.capture()
    db = planning_handler.db
    db.create_job("production_document_delivery", {"delivery_mode": "pdf"})

    def unavailable():
        raise RuntimeError("Synthetic purchase read failure")

    with monkeypatch.context() as patcher:
        patcher.setattr(db, "capture_planning_inputs", unavailable)
        with pytest.raises(RuntimeError, match="Synthetic purchase read failure"):
            planning.capture()
    assert planning.capture() is before


def test_source_and_business_day_invalidate_capture(planning_handler, planning, monkeypatch):  # noqa: F811
    monkeypatch.setattr(engine, "planning_as_of_date", lambda: "2026-09-10")
    first = planning.capture()
    planning_handler.snapshot.conn.execute("UPDATE partmast SET onhand=onhand+10 WHERE partno='BUY-BOLT'")
    planning_handler.snapshot.conn.commit()
    changed = planning.capture()
    assert changed.snapshot_id != first.snapshot_id
    monkeypatch.setattr(engine, "planning_as_of_date", lambda: "2026-09-11")
    next_day = planning.capture()
    assert next_day.as_of_date == "2026-09-11"
    assert next_day.snapshot_id != changed.snapshot_id


def test_backend_without_change_counter_is_recaptured(planning_handler):  # noqa: F811
    class UncachedBackend:
        capture_planning_inputs = planning_handler.db.capture_planning_inputs

    owner = ProductionPlanning(snapshot_reader=planning_handler.snap_reader, db=UncachedBackend())
    with patch.object(engine, "capture_planning_snapshot", wraps=engine.capture_planning_snapshot) as capture:
        first = owner.capture()
        assert owner.capture() == first
        assert capture.call_count == 2


def test_source_purchases_survive_cache_rechecks_and_policy_changes(planning_handler):  # noqa: F811
    supply = (engine.PurchaseSupplySnapshot("source:1", "BUY-BOLT", 8, 3, None, "PARTIAL"),)
    owner = ProductionPlanning(
        snapshot_reader=planning_handler.snap_reader, db=planning_handler.db, source_purchase_supply=supply
    )
    first = owner.capture()
    assert first.purchase_supply == supply
    assert owner.capture() is first
    planning_handler.db.create_job("production_document_delivery", {"delivery_mode": "pdf"})
    assert owner.capture() is first
    assert (
        planning_handler.db.conn.execute("UPDATE part_types SET default_lead_time_days=27 WHERE name='FAB'").rowcount
        == 1
    )
    planning_handler.db.conn.commit()
    changed = owner.capture()
    assert changed.configuration != first.configuration
    assert changed.purchase_supply == supply


@pytest.mark.parametrize("warm", [False, True])
def test_explicit_empty_source_purchases_never_fall_back_to_companion(planning_handler, warm):  # noqa: F811
    owner = ProductionPlanning(
        snapshot_reader=planning_handler.snap_reader, db=planning_handler.db, source_purchase_supply=()
    )
    if warm:
        assert owner.capture().purchase_supply == ()
    planning_handler.db.conn.execute(
        "INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered) "
        "VALUES ('LEGACY', 'SYNTHETIC', 'BUY-BOLT', 2)"
    )
    planning_handler.db.conn.commit()
    with pytest.raises(ValueError, match="cannot be mixed"):
        owner.inventory()


@pytest.mark.parametrize("operation", ["capture", "inventory"])
def test_failed_results_are_not_cached(planning_handler, planning, operation):  # noqa: F811
    planning.inventory()
    planning_handler.snapshot.conn.execute("UPDATE partmast SET onhand=onhand+10 WHERE partno='BUY-BOLT'")
    planning_handler.snapshot.conn.commit()
    name = "capture_planning_snapshot" if operation == "capture" else "plan_inventory"
    real = getattr(engine, name)
    with patch.object(engine, name, side_effect=RuntimeError("Synthetic planning failure")):
        with pytest.raises(RuntimeError, match="Synthetic planning failure"):
            getattr(planning, operation)()
    with patch.object(engine, name, wraps=real) as successful:
        assert getattr(planning, operation)() is not None
        assert successful.call_count == 1


def test_cold_report_resolves_the_complete_plan_without_classifying_unrelated_stock(planning):
    with patch.object(planning, "resolved_parts", wraps=planning.resolved_parts) as resolve:
        cold = planning.production_orders(["UTLN1000"])
    numbers = {row["part_number"] for row in cold[0]["items"]}
    assert numbers and numbers < planning.capture().part_records.keys()
    resolve.assert_called_once_with(numbers)

    # Warm Inventory resolves the entire registry. A cold Report must match
    # that result, including types, lead time, filtered rows and plan evidence.
    planning.resolved_parts()
    assert planning.production_orders(["UTLN1000"]) == cold


def test_warmed_inventory_book_and_report_share_capture(planning_handler):  # noqa: F811
    handler = planning_handler
    handler.handle_explode_bom({"aerials": ["UTLN1000"]})  # Initialize derived classifications before counting reads.
    with patch.object(engine, "capture_planning_snapshot", wraps=engine.capture_planning_snapshot) as capture:
        handler.handle_query_inventory({"search": "BUY*"})
        handler.handle_get_inventory_part_planning({"part_number": "BUY-BOLT"})
        handler.handle_explode_bom({"aerials": ["UTLN1000"]})
        handler.handle_get_production_orders_data({"aerials": ["UTLN1000"], "filter_status": "all"})
        assert capture.call_count == 0


def test_backend_replacement_and_failed_reconnect_release_old_owner(planning_handler, tmp_path, monkeypatch):  # noqa: F811
    handler = planning_handler
    original = handler._capture_production_planning_snapshot()
    alternate = LocalDB(str(tmp_path / "alternate.db"))
    alternate.conn.execute(
        """INSERT INTO purchase_orders (po_number, supplier, part_number, qty_ordered)
           VALUES ('NEW-BACKEND', 'SYNTHETIC', 'BUY-BOLT', 7)"""
    )
    alternate.conn.commit()
    handler._replace_backend(alternate)
    changed = handler._capture_production_planning_snapshot()
    assert changed.snapshot_id != original.snapshot_id
    handler._local_db.set_config("db_host", "synthetic.invalid")

    def unavailable(_):
        raise RuntimeError("Unavailable")

    monkeypatch.setattr(handler, "_connect_postgres_backend", unavailable)
    assert handler._try_connect_postgres() is False
    restored = handler._capture_production_planning_snapshot()
    assert restored.snapshot_id == original.snapshot_id
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        alternate.conn.execute("SELECT 1")

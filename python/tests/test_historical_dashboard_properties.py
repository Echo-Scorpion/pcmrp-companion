"""Exercise the actual retired dashboard boundary without restoring it to the app.

The historical function counts *order/part pairs*. Current pages are deliberately
outside this fixture. All planning input and clock values below are invented.
"""

import importlib.util
import os
import subprocess
from datetime import date, timedelta
from itertools import product
from pathlib import Path
from types import SimpleNamespace

import pytest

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

ACCEPTED = "e15644478bd32e53d218bb40d14032e7cf936ce3"
REPO = Path(__file__).resolve().parents[2]
MONDAY = date(2026, 12, 28)


@pytest.fixture(scope="module")
def accepted_counts(tmp_path_factory):
    # Pin the release and its exact logical file. A shallow checkout can miss it.
    # Do not fetch history, switch branches or import anything from the old app folder.
    if not (REPO / ".git").exists():
        pytest.skip("The pre-cleanup dashboard requires the repository history")
    result = subprocess.run(
        ["git", "--no-replace-objects", "cat-file", "blob", ACCEPTED + ":python/book_builder/dashboard_stats.py"],
        cwd=REPO,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1"},
        capture_output=True,
        timeout=20,
        check=False,
    )
    if result.returncode:
        pytest.skip("The accepted dashboard commit is missing from the local history")
    source = tmp_path_factory.mktemp("retired") / "dashboard_stats.py"
    source.write_bytes(result.stdout)
    spec = importlib.util.spec_from_file_location("retired_dashboard_counts", source)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.get_dashboard_stats


def _inputs(rows, schedule, stale):
    snapshot = SimpleNamespace(
        get_open_sales_orders=lambda: rows,
        is_stale=lambda: stale,
        get_snapshot_time=lambda: "2026-12-28T10:00:00Z",
    )
    db = SimpleNamespace(
        execute=lambda _query: schedule,
        get_aerial_tracking=lambda: [],
        get_config=lambda _key: None,
    )
    return snapshot, db


def _sales(part="UJI-TEST", due=None):
    return {"partno": part, "sono": " 0701 ", "datereq": due}


def _plan(inventory=0, on_order=0, held=False, finished=0):
    return PlanningSnapshot(
        snapshot_id="historic-test",
        as_of_date=MONDAY.isoformat(),
        policy=InventoryAreaPolicy("1", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(PartSnapshot("UJI-TEST", "A", "Unit", 0), PartSnapshot("PIN", "P", "Pin", on_order)),
        bom_lines=(BomLineSnapshot("UJI-TEST", "PIN", 4, "1"),),
        inventory=(
            InventoryAreaQuantity("UJI-TEST", "STORES", finished),
            InventoryAreaQuantity("PIN", "STORES", inventory),
            InventoryAreaQuantity("PIN", "HOLD", 100),
        ),
        purchase_supply=(PurchaseSupplySnapshot("PO1", "PIN", on_order, 0, "2026-12-28", "OPEN", held=held),)
        if on_order
        else (),
        demands=(DemandSnapshot("SO1", "0701", "UJI-TEST", 1, "2026-12-28"),),
    )


def test_accepted_counts_obey_date_precedence_eligibility_and_workweek(accepted_counts):
    today = MONDAY
    old = (today - timedelta(days=1)).isoformat()
    friday = (today + timedelta(days=4)).isoformat()
    saturday = (today + timedelta(days=5)).isoformat()
    # Older and newer rows share a key. A missing date is never an overdue order.
    values = [(None, None), ("", None), ("not-a-date", None), (old, -1), (friday, 4), (saturday, 5)]
    status = ("Open", "Completed", "Complete", "Invoiced", "Cancelled", "Canceled", "Closed")
    plan = _plan(finished=1)
    for first, second, override, state in product(values, values, values, status):
        rows = [_sales(" uji-test ", first[0]), _sales(due=second[0]), _sales("PIN", old)]
        schedule = [{"aerial_id": " UJI-test ", "sales_order": "0701", "ship_date": override[0], "status": state}]
        known = [value for _, value in (first, second) if value is not None]
        day = override[1] if override[1] is not None else min(known, default=None)
        for order in (rows, rows[::-1]):
            answer = accepted_counts(*_inputs(order, schedule, False), today=today, planning_snapshot=plan)
            assert answer["pending_books"] == int(state == "Open")
            assert answer["overdue_aerials"] == int(state == "Open" and day == -1)
            assert answer["upcoming_ship_dates"] == int(state == "Open" and day == 4)


def test_accepted_counts_do_not_turn_a_weekend_into_next_week(accepted_counts):
    plan = _plan(finished=1)
    for weekday, due, stale in product(range(7), range(-1, 10), (True, False)):
        today = MONDAY + timedelta(days=weekday)
        day = MONDAY + timedelta(days=due)
        sales = [_sales(due=day.isoformat())]
        result = accepted_counts(*_inputs(sales, [], stale), today=today, planning_snapshot=plan)
        assert result["sync_stale"] is stale
        assert result["overdue_aerials"] == int(due < weekday)
        assert result["upcoming_ship_dates"] == int(weekday <= due <= 4)


def test_accepted_shortage_count_follows_uncovered_component_demand(accepted_counts):
    for shelf, purchase, hold, complete in product(range(6), range(6), (True, False), (0, 1)):
        plan = _plan(shelf, purchase, hold, complete)
        result = accepted_counts(*_inputs([_sales()], [], False), today=MONDAY, planning_snapshot=plan)
        # This example has no safety stock. Four pins are needed for the one unbuilt unit.
        uncovered = complete == 0 and shelf + (0 if hold else purchase) < 4
        assert result["shortages"] == int(uncovered), (shelf, purchase, hold, complete)
        assert bool([t for t in result["todays_work"] if t["type"] == "purchasing"]) == uncovered


def test_unavailable_snapshot_never_manufactures_an_all_clear(accepted_counts):
    def fail():
        raise OSError("detached source unavailable")

    snapshot, db = _inputs([], [], True)
    snapshot.get_open_sales_orders = fail
    with pytest.raises(OSError, match="detached source"):
        accepted_counts(snapshot, db, today=MONDAY, planning_snapshot=_plan())

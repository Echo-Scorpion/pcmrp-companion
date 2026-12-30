"""Reproduce the three date policies in the retired scheduler on in-memory rows.

The filter changed twice. Tests are pinned to the versions that owned
each behavior. These expectations do not define today's MRP or dispatch rules.
"""

import datetime as dt
import sqlite3
from contextlib import closing
from itertools import product
from types import SimpleNamespace

import pytest

from pcmrp.db import LocalDB
from tests.retired_function import retired_functions

BY_CREATED = "903765c75a8793f83af4a2392f772fb7695b7bf1"
ALL_ALERTS = "0b4e851cb43adbe7753dcdaf96baf6179002db1e"
DATED_ONLY = "5b5e52660ac75042ccf446c16051c3fed05c97dd"
KEEP_UNDATED = "693a0cf050be67a6593f13a071b00cfe2ba912d4"
FRIDAYS = "4694bbc4e9d22d4db14c0ff542f3f5b1557a8e04"
PER_ORDER = "8e22ee906c2283129680130d576001eaadf17090"
DATABASE = "python/pcmrp/db.py"
ANALYZER = "python/book_builder/schedule_analyzer.py"
SIDECAR = "python/book_builder/main.py"
MONDAY = dt.date(2026, 12, 28)


@pytest.fixture
def desk():
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript(
            """
            CREATE TABLE schedule_batches(id, name, status, target_date, created_at);
            CREATE TABLE schedule_orders(id INTEGER PRIMARY KEY, batch_id, priority, status,
                aerial_id, ship_date, created_at);
            CREATE TABLE schedule_order_items(order_id, status);
            CREATE TABLE schedule_tasks(id INTEGER PRIMARY KEY, order_id, status, duration);
            CREATE TABLE schedule_dependencies(predecessor_id, successor_id);
            CREATE TABLE location_transfers(order_id, status, to_location);
            CREATE TABLE locations(code, display_name, is_external, expected_days);
            """
        )
        yield SimpleNamespace(conn=db, get_config=lambda *_: "1", get_schedule_config=dict)


def _seed(desk, rows):
    desk.conn.executemany("INSERT INTO schedule_orders VALUES (?, NULL, 0, ?, 'AERIAL', ?, ?)", rows)


def _calendar_rows(desk):
    _seed(
        desk,
        [
            (1, "in_progress", "2026-12-27", "2026-12-29"),
            (2, "in_progress", "2026-12-28", "2026-12-01"),
            (3, "completed", "2026-12-29", "2026-12-01"),
            (4, "released", None, "2026-12-01"),
            (5, "released", None, "2026-12-29"),
            (6, "invoiced", None, "2026-12-30"),
        ],
    )
    # A long operation on both sides of the cutoff exposes stale capacity and lead alerts.
    desk.conn.executemany("INSERT INTO schedule_tasks VALUES (?, ?, 'planned', 400)", [(1, 1), (2, 2)])


def _warnings(commit):
    class Clock(dt.date):
        @classmethod
        def today(cls):
            return MONDAY

    return retired_functions(
        commit, ANALYZER, "analyze_schedule_warnings", "compute_critical_path", calendar=Clock
    ).analyze_schedule_warnings


def _check_handler(desk, revision, active_after, conflicts_after):
    _calendar_rows(desk)
    warnings = _warnings(revision)
    calls = []
    desk.get_schedule_dashboard = lambda date_from: calls.append(date_from) or {"orders": []}
    receiver = SimpleNamespace(db=desk, snap_reader=SimpleNamespace(get_bom_components=lambda _: []))
    analyzer = SimpleNamespace(
        analyze_schedule_warnings=warnings,
        compute_order_status=None,
        compute_rag_status=None,
        compute_critical_path=None,
    )

    dashboard = retired_functions(
        revision, SIDECAR, "handle_get_schedule_dashboard", imports={"book_builder.schedule_analyzer": analyzer}
    )
    for cutoff, active, conflicts, unknown in (
        (None, 4, {1, 2}, {4, 5}),
        ("2026-12-28", active_after, conflicts_after, {5}),
    ):
        result = dashboard.handle_get_schedule_dashboard(receiver, {"date_from": cutoff})
        items = result["warnings"]
        overload = [w["details"] for w in items if w["type"] == "capacity_overload"]
        assert overload == [{"current_wip": active, "max_wip": 1}]
        assert {w["order_id"] for w in items if w["type"] == "lead_time_conflict"} == conflicts
        assert {w["order_id"] for w in items if w["type"] == "no_ship_date"} == unknown
    assert calls == [None, "2026-12-28"]


def test_first_filter_reached_the_handler_but_missed_two_separate_queries(desk):
    # The undated alert lost order 4, yet both load and lead warnings stayed unfiltered.
    _check_handler(desk, BY_CREATED, 4, {1, 2})


def test_filter_reached_the_alert_handler_and_removed_earlier_load(desk):
    _check_handler(desk, ALL_ALERTS, 2, {2})


def test_orders_and_warnings_agreed_at_each_ship_date_policy_boundary(desk):
    _calendar_rows(desk)
    for revision, ids, missing, active in (
        (DATED_ONLY, {2, 3}, set(), 1),
        (KEEP_UNDATED, {2, 3, 4, 5, 6}, {4, 5}, 3),
    ):
        read = retired_functions(revision, DATABASE, "get_schedule_dashboard").get_schedule_dashboard
        analyze = _warnings(revision)
        for cutoff in (None, MONDAY.isoformat()):
            result = read(desk, cutoff)
            expected = ids if cutoff else set(range(1, 7))
            assert {row["id"] for row in result["orders"]} == expected
            assert result["stats"]["total_orders"] == len(expected)
            alerts = analyze(desk, SimpleNamespace(get_bom_components=lambda _: []), cutoff)
            assert {w["order_id"] for w in alerts if w["type"] == "no_ship_date"} == (missing if cutoff else {4, 5})
            assert {w["order_id"] for w in alerts if w["type"] == "lead_time_conflict"} == ({2} if cutoff else {1, 2})
            counts = [w["details"]["current_wip"] for w in alerts if w["type"] == "capacity_overload"]
            count = active if cutoff else 4
            assert counts == ([count] if count > 1 else [])


def test_the_friday_dashboard_and_the_friday_list_have_different_endpoints(desk):
    """A pinned counterexample, not a convention to reuse for new planning."""
    friday = MONDAY + dt.timedelta(days=4)
    _seed(
        desk,
        [(i, "planned", (friday + dt.timedelta(days=i)).isoformat(), "2026-01-01") for i in range(-14, 22)],
    )

    class Clock(dt.date):
        @classmethod
        def today(cls):
            return today

    api = retired_functions(FRIDAYS, DATABASE, "get_schedule_dashboard", "get_this_week_items", calendar=Clock)
    # Keep SQLite's actual weekday and offset handling. Replace only the clock.
    with closing(sqlite3.connect(":memory:")) as calendar:

        def sql_date(value, *modifiers):
            args = [today.isoformat() if value == "now" else value, *modifiers]
            sql = "SELECT date(" + ",".join("?" for _ in args) + ")"
            return calendar.execute(sql, args).fetchone()[0]

        desk.conn.create_function("date", -1, sql_date)
        for offset, remaining in enumerate([5, 4, 3, 2, 1, 7, 6]):
            today = MONDAY + dt.timedelta(days=offset)
            stats = api.get_schedule_dashboard(desk)["stats"]
            assert stats["this_week"] == remaining
            for week in (-1, 0, 1):
                items = api.get_this_week_items(desk, week)
                first = 7 * week - (7 if offset <= 4 else 0)
                assert [row["id"] for row in items] == list(range(first, first + 7))
                if today == friday and week == 0:
                    assert stats["this_week"] == 1
                    assert 0 not in {row["id"] for row in items}

        today = friday
        desk.conn.execute("DELETE FROM schedule_orders WHERE id != 0")
        assert api.get_schedule_dashboard(desk)["stats"]["this_week"] == 1
        assert api.get_this_week_items(desk) == []
        desk.conn.execute("DELETE FROM schedule_orders")
        assert api.get_schedule_dashboard(desk)["stats"]["this_week"] == 0


def test_order_status_cannot_leak_between_two_orders_for_the_same_aerial():
    status = retired_functions(PER_ORDER, ANALYZER, "compute_order_status").compute_order_status
    override = ("book_printed", "issued", "in_progress", "completed", "invoiced")
    states = ("planned", *override)
    moments = (None, "2026-12-28T09:00:00")
    for state, stamp, sibling, task in product(states, moments, moments, ("planned", "in_progress")):
        mine = {"aerial_id": "UNIT", "status": state, "book_generated_at": stamp}
        shared = {"aerial_id": "UNIT", "book_generated_at": sibling}
        expected = state
        if state == "planned":
            if task == "in_progress":
                expected = task
            elif stamp:
                expected = "book_printed"
        assert status(mine, shared, [{"status": task}]) == expected


def test_old_order_timestamp_migration_fills_only_missing_columns_and_is_restartable():
    """Current LocalDB compatibility for databases created by the retired scheduler."""
    fields = ("book_generated_at", "mrp_generated_at")
    for present in product((True, False), repeat=2):
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE schedule_orders(id INTEGER PRIMARY KEY)")
            db.execute("INSERT INTO schedule_orders VALUES (1)")
            for name, exists in zip(fields, present, strict=True):
                if exists:
                    db.execute(f"ALTER TABLE schedule_orders ADD COLUMN {name} TEXT")
                    db.execute(f"UPDATE schedule_orders SET {name} = ?", ("old " + name,))
            for _ in range(2):
                LocalDB._migrate_schedule_v3(SimpleNamespace(conn=db))
                assert db.execute("SELECT book_generated_at, mrp_generated_at FROM schedule_orders").fetchall() == [
                    tuple("old " + key if exists else None for key, exists in zip(fields, present, strict=True))
                ]

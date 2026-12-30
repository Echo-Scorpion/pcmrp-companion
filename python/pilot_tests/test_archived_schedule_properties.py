"""Check historical scheduler SQL on a private PostgreSQL session with temporary tables.

Only the reviewed, pinned definitions run. No retired service, DBF, user management
or startup code is imported. The witnesses below do not describe today's service.
"""

from contextlib import nullcontext
from datetime import UTC, date, datetime, timedelta
from itertools import product
from types import SimpleNamespace

import psycopg
import pytest
from psycopg.rows import dict_row

from tests.retired_function import retired_functions

STATS = "011b06deda3b7ac2ed40422d5fd3b6c9346e06e2"
PARITY = "36379ab0e4b6f1aaafa5f57d3af11fe1f9e2458d"
LOCKS = "cd4308c3395215fdd168550b0464e0b3a5672d58"
PG = "python/pcmrp/postgres.py"
MONDAY = date(2026, 12, 28)


class Calendar(date):
    @classmethod
    def today(cls):
        return MONDAY


@pytest.fixture
def history(local_postgres):
    with psycopg.connect(local_postgres.conninfo, hostaddr="127.0.0.1", row_factory=dict_row) as conn:
        conn.execute("SET search_path = pg_temp")
        conn.execute("""
            CREATE TEMP TABLE schedule_config(key text PRIMARY KEY, value text, updated_at timestamptz);
            CREATE TEMP TABLE schedule_batches(id int, name text, status text, target_date date, created_at timestamptz);
            CREATE TEMP TABLE schedule_orders(
                id serial PRIMARY KEY, aerial_id text UNIQUE, sales_order text, model text, description text,
                ship_date date, order_type text, parent_order_id int, priority int DEFAULT 0, status text,
                batch_id int
            );
            CREATE TEMP TABLE aerial_tracking(part_number text, book_generated_at timestamptz, mrp_generated_at timestamptz);
            CREATE TEMP TABLE schedule_tasks(
                id serial PRIMARY KEY, order_id int, part_number text, name text, type text,
                duration numeric, sort_order int, resource_id int, qty_required int DEFAULT 1, status text
            );
            CREATE TEMP VIEW schedule_tasks_v AS SELECT order_id, status FROM schedule_tasks;
            CREATE TEMP TABLE schedule_order_items(order_id int, status text);
            CREATE TEMP TABLE part_types(
                name text PRIMARY KEY, color text, description text, sort_order int, is_work_order boolean,
                is_builtin boolean, show_in_mrp boolean, show_in_production_orders boolean,
                show_in_shipout boolean, default_lead_time_days int
            );
            CREATE TEMP TABLE sync_lock(id int PRIMARY KEY, locked_by text, lock_type text, locked_at timestamptz);
        """)
        conn.commit()
        yield SimpleNamespace(_mgr=SimpleNamespace(connection=lambda: nullcontext(conn)), conn=conn)


def test_dashboard_stats_follow_the_same_filtered_orders_without_cross_counting(history):
    api = retired_functions(
        STATS,
        PG,
        "get_schedule_config",
        "set_schedule_config",
        "get_schedule_dashboard",
        calendar=Calendar,
        owner="PostgresBackend",
    )
    assert api.get_schedule_config(history) == {}
    assert api.get_schedule_dashboard(history)["stats"]["max_wip"] == 12
    for key, value in [("max_wip", "18"), ("shift", "day"), ("max_wip", "4")]:
        api.set_schedule_config(history, key, value)
    assert api.get_schedule_config(history) == {"max_wip": "4", "shift": "day"}
    conn = history.conn
    for i, (so, offset, state) in enumerate(
        [
            ("A", -1, "in_progress"),
            ("A", 0, "planned"),
            ("B", 4, "issued"),
            ("C", 5, "completed"),
            ("", None, "planned"),
            ("Z", -2, "invoiced"),
        ],
        1,
    ):
        conn.execute(
            "INSERT INTO schedule_orders(id, sales_order, ship_date, status) VALUES (%s,%s,%s,%s)",
            (i, so, MONDAY + timedelta(days=offset) if offset is not None else None, state),
        )
    conn.execute("""
        INSERT INTO schedule_tasks(order_id,status) VALUES (2,'completed'),(2,'in_progress'),(3,'planned');
        INSERT INTO schedule_order_items VALUES (2,'complete'),(2,'planned'),(2,'complete');
    """)
    for after, ids, counts in [
        (None, {1, 2, 3, 4, 5, 6}, (4, 1, 2, 1, 2, 2)),
        (MONDAY.isoformat(), {2, 3, 4, 5}, (3, 0, 2, 1, 1, 1)),
        ("2027-01-01", {3, 4, 5}, (2, 0, 1, 0, 1, 1)),
        ("2027-01-02", {4, 5}, (1, 0, 0, 0, 0, 1)),
        ("2027-01-03", {5}, (0, 0, 0, 0, 0, 0)),
    ]:
        result = api.get_schedule_dashboard(history, after)
        parents, late, week, ready, active, complete = counts
        assert result["stats"] == {
            "total_orders": len(ids),
            "parent_so_count": parents,
            "overdue": late,
            "this_week": week,
            "ready_to_release": ready,
            "in_production": active,
            "active_wip": active,
            "completed": complete,
            "max_wip": 4,
        }
        assert len(result["orders"]) == len(ids)
        assert {o["id"] for o in result["orders"]} == ids
        for order in result["orders"]:
            totals = tuple(
                order[k] for k in ("task_total", "task_completed", "task_in_progress", "item_total", "item_completed")
            )
            assert totals == {2: (2, 1, 1, 3, 2), 3: (1, 0, 0, 0, 0)}.get(order["id"], (0, 0, 0, 0, 0))


def test_lead_times_order_parents_and_the_old_quantity_exception(history):
    api = retired_functions(
        PARITY, PG, "add_part_type", "add_schedule_order", "add_schedule_task", owner="PostgresBackend"
    )
    for i, (mrp, production, ship, days) in enumerate(product((True, False), (True, False), (True, False), (0, 12))):
        name = f"Local {i}"
        api.add_part_type(
            history,
            name,
            show_in_mrp=mrp,
            show_in_production_orders=production,
            show_in_shipout=ship,
            default_lead_time_days=days,
        )
        saved = history.conn.execute(
            """
            SELECT is_builtin,show_in_mrp,show_in_production_orders,show_in_shipout,default_lead_time_days
            FROM part_types WHERE name=%s
        """,
            (name,),
        ).fetchone()
        assert tuple(saved.values()) == (False, mrp, production, ship, days)
    root = api.add_schedule_order(history, "UNIT", "S1")
    assert root > 0
    returned = [root]
    for i in (1, 2):
        child = api.add_schedule_order(history, f"BRANCH{i}", "S1", order_type="kit", parent_order_id=root)
        assert child > 0 and child not in returned
        returned.append(child)
        assert api.add_schedule_order(history, f"BRANCH{i}", "S2") == child
    persisted = history.conn.execute("SELECT id FROM schedule_orders ORDER BY id").fetchall()
    assert [o["id"] for o in persisted] == returned
    rows = history.conn.execute(
        "SELECT sales_order,order_type,parent_order_id FROM schedule_orders ORDER BY id"
    ).fetchall()
    assert [tuple(o.values()) for o in rows] == [("S1", "aerial", None), ("S1", "kit", root), ("S1", "kit", root)]
    # The historical signature accepted seven. The INSERT omitted the quantity
    # column, so a schema with default one silently used that default.
    task = api.add_schedule_task(history, root, "P", "Cut", "shop", duration=2, qty_required=7)
    observed = history.conn.execute("SELECT qty_required, duration FROM schedule_tasks WHERE id=%s", (task,)).fetchone()
    assert observed == {"qty_required": 1, "duration": 2}


def _lock_api():
    api = retired_functions(
        LOCKS, "python/book_builder/sync_lock.py", "acquire_sync_lock", "release_sync_lock", "get_sync_lock_status"
    )

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 28, 9, 0, tzinfo=UTC).astimezone(tz)

    api.acquire_sync_lock.__globals__["datetime"] = Clock
    return api


@pytest.mark.parametrize("adapter", ["PostgresBackend", "_PgTxnHelper"])
def test_old_lock_queries_bind_placeholders_and_preserve_a_live_owner(history, adapter):
    backend = retired_functions(LOCKS, PG, "execute", owner=adapter)
    api = _lock_api()
    history._conn = history.conn
    desk = SimpleNamespace(execute=lambda *args: backend.execute(history, *args))
    assert not api.acquire_sync_lock(desk, "A")
    desk.execute("INSERT INTO sync_lock(id) VALUES (?)", (1,))
    assert api.acquire_sync_lock(desk, "A", "trial")
    before = api.get_sync_lock_status(desk)
    assert before["locked"] and before["locked_by"] == "A" and before["lock_type"] == "trial"
    assert not api.acquire_sync_lock(desk, "B")
    assert not api.release_sync_lock(desk, "B")
    assert api.get_sync_lock_status(desk) == before
    for seconds in (299, 300):
        desk.execute("UPDATE sync_lock SET locked_at=? WHERE id=1", (before["locked_at"] - timedelta(seconds=seconds),))
        assert api.acquire_sync_lock(desk, "B") is (seconds == 300)
    assert not api.release_sync_lock(desk, "A")
    assert api.release_sync_lock(desk, "B")
    assert api.get_sync_lock_status(desk) == {"locked": False, "locked_by": None, "locked_at": None, "lock_type": None}


def test_old_separate_read_and_write_allowed_two_apparent_winners(history):
    """Interleave two calls on a temporary row to disprove atomicity in the retired adapter."""
    backend = retired_functions(LOCKS, PG, "execute", owner="PostgresBackend")
    api = _lock_api()
    other = SimpleNamespace(execute=lambda *args: backend.execute(history, *args))
    other.execute("INSERT INTO sync_lock(id) VALUES (?)", (1,))
    won = []

    def interleave(sql, *args):
        if sql.lstrip().upper().startswith("UPDATE") and not won:
            won.append(api.acquire_sync_lock(other, "B"))
            assert api.get_sync_lock_status(other)["locked_by"] == "B"
        return other.execute(sql, *args)

    won.append(api.acquire_sync_lock(SimpleNamespace(execute=interleave), "A"))
    assert won == [True, True]
    assert api.get_sync_lock_status(other)["locked_by"] == "A"

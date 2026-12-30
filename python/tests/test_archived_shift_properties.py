"""Bounded witnesses for earlier production workflows, isolated from today's service.

The old scheduler's gross cascade and state names are historical requirements.
Only the selected definitions, in-memory rows and synthetic events are involved.
"""

import hashlib
import sqlite3
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from itertools import permutations, product
from types import SimpleNamespace

import pytest

from tests.retired_function import retired_functions

SHEET = "a67a92cde0e60c05ed5b5a23259b3126429b6ec8"
WALK = "57d39b8a1e6e95e5d1a2b2686bce59f6b1455539"
HANDOFF = "5a297cbdba433673496169b5b2bb15c00c09e073"
FINISH = "cd880ebd75dcf7c3d3dc04c4db045beb1589000e"
CHECKLIST = "2715c16a4214f3b484c347170ab759f6378e2731"
RELEASE = "9c4e7edaec5939cdfed54234032e496f647332fa"
METRIC = "c40632a6a12d7b2a183a5d4cfed5ea77659c86ac"
AUDIT = "b731394cd245cce65f68925632fa6b1cb5c6d87d"


def test_real_heading_variants_bind_order_serial_and_date_regardless_of_column_position():
    api = retired_functions(SHEET, "python/book_builder/schedule_importer.py", "_process_sheet", "_find_header_map")
    for labels in product(
        (" S/O # ", "Sales Order", "SO", "SONO"), ("Aerial No.", " Serial ", "S/N", "P/N"), ("model", "DESCRIPTION")
    ):
        names = (labels[0], labels[1], labels[2], "Planned Ship Date")
        for order in permutations(range(4)):
            rows = []

            def read(*, names=names, order=order, min_row=None, max_row=None, values_only):
                if not values_only:
                    assert max_row == 5
                    return [[SimpleNamespace(value=None)], [SimpleNamespace(value=names[i]) for i in order]]
                assert min_row == 3
                return [
                    tuple(data[i] for i in order)
                    for data in (
                        ("00031", " A10 ", "Series B", "01/07/2027"),
                        ("00031", "  ", "Series A", None),
                        ("00032", "A12", "Series C", datetime(2027, 1, 8)),
                        (None, None, None, None),
                    )
                ]

            count = api._process_sheet(
                SimpleNamespace(iter_rows=read),
                SimpleNamespace(add_schedule_order=lambda rows=rows, **values: rows.append(values)),
                "Plans",
            )
            assert count == 2
            assert rows == [
                dict(
                    aerial_id="A10",
                    sales_order="00031",
                    model="Series B",
                    description="Series B",
                    ship_date="2027-01-07",
                ),
                dict(
                    aerial_id="A12",
                    sales_order="00032",
                    model="Series C",
                    description="Series C",
                    ship_date="2027-01-08",
                ),
            ]


def test_partial_parent_stock_did_not_reduce_the_retired_schedulers_child_threshold():
    walk = retired_functions(WALK, "python/book_builder/schedule_generator.py", "_walk_bom")._walk_bom
    walk.__globals__.update(RAW_MATERIAL_PREFIXES=(), RAW_MATERIAL_LOCATIONS=(), resolve_lead_time=lambda **_: 2)
    for units, per, children in product((1, 2, 5), (2, 3), (0.5, 1, 4)):
        gross = units * per
        for covered, leaf_stock in product(range(gross + 1), (0, (gross - 1) * children, gross * children)):
            stock = {"MID": dict(PART_ASSY="A", ONHAND=covered), "LEAF": dict(PART_ASSY="P", ONORDER=leaf_stock)}
            links = {"ROOT": [dict(PARTNO="MID", QTYPER=per)], "MID": [dict(PARTNO="LEAF", QTYPER=children)]}
            reader = SimpleNamespace(get_bom_components=links.__getitem__, get_part=stock.get)
            db = SimpleNamespace(
                add_schedule_task=lambda **fields: fields["part_number"], get_part_lead_override=lambda _: 2
            )
            skipped, seen, edges = [], {}, {}
            walk(
                "ROOT", 7, reader, db, {}, set(), dict.fromkeys(stock, "TEST"), seen, [], edges, None, skipped, 0, units
            )
            if covered == gross:
                assert not seen and skipped == ["MID"] and not edges
            elif leaf_stock >= gross * children:
                assert list(seen) == ["MID"] and skipped == ["LEAF"] and edges == {"ROOT": ["MID"]}
            else:
                assert list(seen) == ["MID", "LEAF"] and not skipped and edges == {"ROOT": ["MID"], "MID": ["LEAF"]}


def test_work_order_edits_stopped_at_print_and_failed_clears_restored_every_member():
    api = retired_functions(HANDOFF, "python/book_builder/work_order_queue.py", "_clear_all", "_update_qty")
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.row_factory = sqlite3.Row
        conn.executescript("""
            CREATE TABLE work_order_items(work_order_id TEXT, qty_queued INTEGER, qty_requested INTEGER, handoff_status TEXT, updated_at TEXT);
            CREATE TABLE work_order_bundles(id TEXT);
            INSERT INTO work_order_bundles VALUES ('A'), ('B');
        """)
        log = []
        api._clear_all.__globals__["_audit"] = lambda conn, ref, op, who, when, **fields: log.append((op, fields))
        for state in ("queued", "printed", "handed_off", "in_production"):
            conn.execute("INSERT INTO work_order_items VALUES (?,1,4,?,'t0')", (state, state))
            for qty in (-1, 0, 4, 5):
                reply = api._update_qty(conn, {"work_order_id": state, "qty_queued": qty}, "worker", "event", "t1")
                assert ("error" not in reply) == (state == "queued" and 0 <= qty <= 4)
        conn.commit()
        assert [op for op, fields in log] == ["update_qty", "update_qty"]
        before = [tuple(r) for r in conn.execute("SELECT * FROM work_order_items ORDER BY rowid")]
        assert [r[1] for r in before] == [4, 1, 1, 1]

        def fail_audit(*args, **fields):
            assert conn.execute("SELECT count(*) FROM work_order_bundles").fetchone()[0] == 0
            raise RuntimeError("lost acknowledgement")

        api._clear_all.__globals__["_audit"] = fail_audit
        assert "lost acknowledgement" in api._clear_all(conn, "worker", "event", "t2")["error"]["message"]
        assert not conn.in_transaction
        assert [tuple(r) for r in conn.execute("SELECT * FROM work_order_items ORDER BY rowid")] == before
        assert [r[0] for r in conn.execute("SELECT id FROM work_order_bundles ORDER BY id")] == ["A", "B"]
        api._clear_all.__globals__["_audit"] = lambda *a, **kw: None
        for expected in (4, 0):
            assert api._clear_all(conn, "worker", "event", "t3") == {"cleared": expected, "correlation_id": "event"}
            assert not conn.execute("SELECT * FROM work_order_items").fetchall()
            assert not conn.execute("SELECT * FROM work_order_bundles").fetchall()


def test_completion_could_only_repeat_with_an_explicit_correction_and_left_no_partial_write():
    submit = retired_functions(
        FINISH, "python/book_builder/completion_engine.py", "_check_idempotency", "complete_task"
    ).complete_task

    class Rejected(Exception):
        pass

    def record(db, reader, task, qty, actor, note):
        assert db.conn.in_transaction
        db.conn.execute("UPDATE schedule_tasks SET status='completed' WHERE id=?", (task,))
        db.conn.execute("INSERT INTO events VALUES(?,?,?)", (task, qty, actor))
        if note == "interrupt":
            raise RuntimeError("interrupted")
        return task

    submit.__globals__.update(CompletionError=Rejected, _execute_completion=record)
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.executescript("""
        CREATE TABLE schedule_tasks(id INTEGER PRIMARY KEY,status TEXT);
        CREATE TABLE events(task INTEGER,qty REAL,actor TEXT);
        INSERT INTO schedule_tasks VALUES (4,'new'),(5,'new');
        """)
        db = SimpleNamespace(conn=conn)
        for bad in (-1, 0, -0.1):
            with pytest.raises(Rejected, match="qty_completed"):
                submit(db, None, 4, bad, "worker")
        assert submit(db, None, 4, 1, "worker") == 4
        for missing_token in ("", None):
            with pytest.raises(Rejected, match="already completed"):
                submit(db, None, 4, 1, "worker", override_token=missing_token)
        assert submit(db, None, 4, 0.5, "reviewer", override_token="correction") == 4
        with pytest.raises(Rejected, match="interrupted"):
            submit(db, None, 5, 1, "worker", "interrupt")
        assert not conn.in_transaction
        assert conn.execute("SELECT status FROM schedule_tasks ORDER BY id").fetchall() == [("completed",), ("new",)]
        assert conn.execute("SELECT * FROM events ORDER BY rowid").fetchall() == [
            (4, 1, "worker"),
            (4, 0.5, "reviewer"),
        ]


def test_a_failed_retired_checklist_save_could_still_look_complete_in_the_same_window():
    api = retired_functions(
        CHECKLIST,
        "python/book_builder/morning_queue.py",
        "configure",
        "_make_item",
        "_item_id",
        "_persist_completion",
        "mark_queue_item_complete",
    )
    api.configure.__globals__.update(hashlib=hashlib, UTC=UTC)

    def row(key):
        return api._make_item(
            item_type="job",
            title="Fit",
            subtitle="",
            severity="normal",
            due_context="today",
            deep_link="/",
            id_parts=("job", key),
        )

    with closing(sqlite3.connect(":memory:")) as conn:
        api.configure(schedule_db=conn)
        first, second = row("01"), row("02")
        assert not first["completed"] and not second["completed"]
        ok = api.mark_queue_item_complete({"item_id": first["id"]})
        assert ok["success"] and row("01")["completed_at"] == ok["completed_at"]
        assert not row("02")["completed"]
        conn.execute(
            "CREATE TRIGGER stop BEFORE INSERT ON queue_completions BEGIN SELECT RAISE(ABORT,'read only'); END"
        )
        failed = api.mark_queue_item_complete({"item_id": second["id"]})
        assert not failed["success"] and "read only" in failed["error"]
        assert row("02")["completed"] is True
        assert conn.execute("SELECT * FROM queue_completions").fetchall() == [(first["id"], ok["completed_at"])]


def test_release_status_used_recorded_freshness_and_ignored_unknown_states():
    api = retired_functions(
        RELEASE, "python/book_builder/release_readiness.py", "_normalize_trust_state", "_compute_age_from_metadata"
    )
    instant = datetime(2027, 1, 1, tzinfo=UTC)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            assert tz == UTC
            return instant

    states = ("fresh", "degraded")
    api._normalize_trust_state.__globals__.update(
        TRUST_STATES=states, datetime=Clock, UTC=UTC, FRESHNESS_THRESHOLD_SECONDS=300
    )
    for persisted, override in product((*states, None, "obsolete", []), repeat=2):
        expected = next((item for item in (override, persisted) if item in states), "degraded")
        assert api._normalize_trust_state({"trust_state_override": override}, {"trust_state": persisted}) == expected
    for seconds in (0, 1, 299, 300, 301, 3600):
        stamp = (instant - timedelta(seconds=seconds)).isoformat()
        assert api._compute_age_from_metadata(stamp) == seconds
        assert api._compute_age_from_metadata(stamp.replace("+00:00", "Z")) == seconds
    for missing in ("", "invalid", "2026-12-31"):
        assert api._compute_age_from_metadata(missing) > 300


def test_release_rate_used_the_actual_order_distribution_including_the_empty_case():
    api = retired_functions(
        METRIC, "python/book_builder/kpi_dashboard.py", "_compute_release_rate", "_count_orders_by_status"
    )
    api._compute_release_rate.__globals__["_schedule_db"] = None
    assert api._compute_release_rate() == 0
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.execute("CREATE TABLE schedule_orders(status TEXT)")
        api._compute_release_rate.__globals__["_schedule_db"] = conn
        states = ("planned", "released", "completed", "shipped", "late")
        for counts in product(range(3), repeat=len(states)):
            conn.execute("DELETE FROM schedule_orders")
            conn.executemany(
                "INSERT INTO schedule_orders VALUES (?)",
                [(state,) for state, count in zip(states, counts, strict=True) for _ in range(count)],
            )
            expected = round(sum(counts[1:4]) / max(1, sum(counts)), 4)
            assert api._compute_release_rate() == expected
            assert tuple(api._count_orders_by_status(s) for s in states) == counts


def test_evidence_export_separated_unavailable_queries_from_unrequested_sources():
    api = retired_functions(
        AUDIT,
        "python/book_builder/compliance_export.py",
        "export_compliance_evidence",
        "_query_rc_history",
        "_query_freeze_rationale",
        "_query_policy_hits",
        "_query_kpi_status",
    )

    def empty(name):
        assert name == "fixture"
        return sqlite3.connect(":memory:")

    api.export_compliance_evidence.__globals__.update(
        sqlite3=SimpleNamespace(connect=empty, Row=sqlite3.Row),
        _id=lambda prefix: prefix,
        _now=lambda: "fixed",
        time=time,
    )
    categories = ["rc_history", "freeze_rationale", "policy_hits", "kpi_status"]
    for selected in product((None, "fixture"), repeat=4):
        report = api.export_compliance_evidence({}, *selected)
        assert [x.split(" query")[0] for x in report["warnings"]] == [
            k for k, chosen in zip(categories, selected, strict=True) if chosen
        ]
        assert report["bundle_data"]["kpi_governance_status"] == {"status": "no_data", "events_checked": 0}

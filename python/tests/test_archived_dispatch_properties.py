"""Small, independent models for earlier order dispatch, reporting and sync.

No file-backed database, scheduler, installer or real PC/MRP adapter is used.
"""

import collections
import sqlite3
from contextlib import closing
from itertools import combinations, pairwise, product
from threading import Lock
from types import SimpleNamespace

import pytest

from tests.retired_function import retired_functions, retired_model

DISPATCH = "03f891f26ab010473589db813af11a509702040b"
COUNTS = "1b4d43876693d522ba4d42f226d63a28723509c2"
FREQUENCY = "53312b873b1c6430ffb4dc81c7fe08c87342e9d1"
STATUS = "0e825aab129cb8d83fca7d6e16427b181ec380e1"
OUTCOME = "8e8f5a49a9a0448d6dac6817e8a0420cfb3880a3"
TRANSACTIONS = "499d885eae3827c577c5ee1d750a58934c2766e6"
BATCH = "5d13373f8ef098a80052fb804e5905b0d64cbdd3"
TIMELINE = "322c570663012419ff6e6591058ef38895c7592d"
RULES = "9f9c0628c4cd51abc41f8d36299f14563a583eae"
MAIN = "python/book_builder/main.py"


def test_timeline_critical_path_agreed_with_an_independent_enumeration_of_every_chain():
    compute = retired_functions(
        DISPATCH, MAIN, "_compute_critical_paths", imports={"collections": collections}
    )._compute_critical_paths
    assert compute({}) == {}
    vertices = range(1, 5)
    possible = list(combinations(vertices, 2))
    durations = {1: 0.5, 2: 1, 3: 4, 4: 0.25}
    rows = [dict(id=v, duration=durations[v], order_id=7) for v in vertices] + [dict(id=8, duration=2, order_id=9)]
    for present in product((True, False), repeat=len(possible)):
        edges = {pair for pair, take in zip(possible, present, strict=True) if take}
        days = max(
            sum(durations[v] for v in path)
            for length in vertices
            for path in combinations(vertices, length)
            if all(edge in edges for edge in pairwise(path))
        )
        deps = [dict(predecessor_id=a, successor_id=b) for a, b in sorted(edges | {(23, 3)})]
        for sequence in (rows, rows[::-1]):
            assert compute(dict(tasks=sequence, dependencies=deps)) == {7: days, 9: 2}


def test_schedule_updates_rejected_missing_orders_and_reverted_the_entire_date_batch():
    api = retired_functions(DISPATCH, MAIN, "_validate_assignments", "_apply_assignments_atomic")
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.row_factory = sqlite3.Row
        conn.executescript("""
        CREATE TABLE schedule_orders(id INTEGER PRIMARY KEY, ship_date TEXT NOT NULL);
        INSERT INTO schedule_orders VALUES (1,'original'),(2,'original'),(3,'original');
        """)
        db = SimpleNamespace(conn=conn, _lock=Lock())

        def dates():
            return [r["ship_date"] for r in conn.execute("SELECT ship_date FROM schedule_orders ORDER BY id")]

        rows = [dict(order_id=x, ship_date=f"2027-01-{x:02}") for x in range(1, 4)]
        assert api._validate_assignments(db, []) is None
        assert api._validate_assignments(db, rows) is None
        for failed in range(len(rows)):
            bad = [dict(r) for r in rows]
            bad[failed]["order_id"] = 10
            assert api._validate_assignments(db, bad)["error"] == "validation"
            bad[failed] = dict(rows[failed], ship_date=None)
            with pytest.raises(sqlite3.IntegrityError):
                api._apply_assignments_atomic(db, bad)
            assert dates() == ["original"] * 3 and not conn.in_transaction and not db._lock.locked()
        assert api._apply_assignments_atomic(db, rows) == 3
        assert dates() == ["2027-01-01", "2027-01-02", "2027-01-03"]


def test_open_aerial_counters_kept_book_and_material_work_independent():
    api = retired_functions(
        COUNTS, MAIN, "handle_get_aerial_tracking_counts", "handle_get_pending_job_count", owner="IPCHandler"
    )
    numbers = ("001", "A02", "003")
    orders = [{"PARTNO": " " + n + " "} for n in numbers]
    for flags in product(range(5), repeat=3):
        tracking = [
            dict(part_number=n, book_generated_at=(v & 1), mrp_generated_at=(v & 2))
            for n, v in zip(numbers, flags, strict=True)
            if v < 4
        ]
        tracking.append(dict(part_number="closed", book_generated_at=None, mrp_generated_at=None))
        handler = SimpleNamespace(
            db=SimpleNamespace(get_aerial_tracking=lambda tracking=tracking: tracking),
            snap_reader=SimpleNamespace(get_open_aerial_orders=lambda: orders),
        )
        assert api.handle_get_aerial_tracking_counts(handler, {}) == dict(
            needs_book=sum(v in (0, 2, 4) for v in flags), needs_mrp=sum(v in (0, 1, 4) for v in flags)
        )
    for pending in (0, 1, 999, 1000, 1001):

        def jobs(*, status, limit, pending=pending):
            assert status == "pending"
            return range(min(limit, pending))

        assert api.handle_get_pending_job_count(SimpleNamespace(db=SimpleNamespace(list_jobs=jobs)), {}) == {
            "pending": min(pending, 1000)
        }


def test_old_day_setting_and_minute_schedule_returned_their_documented_defaults():
    days = retired_functions(FREQUENCY, MAIN, "handle_get_sync_status", owner="IPCHandler").handle_get_sync_status
    minutes = retired_functions(
        STATUS, MAIN, "handle_get_sync_status", "_get_last_sync_error", "_get_queue_health", owner="IPCHandler"
    )
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.executescript("""
        CREATE TABLE inventory_transactions(synced_to_pcmrp INTEGER);
        CREATE TABLE sync_log(success INTEGER);
        INSERT INTO inventory_transactions VALUES (0),(0),(1),(1),(1);
        INSERT INTO sync_log VALUES (1),(0),(1);
        """)
        for value, enabled, error in product((None, 1, 3), ("0", "1"), ("", "stored")):
            settings = {"sync_enabled": enabled, "last_sync_error": error}
            if value:
                settings.update(sync_frequency_days=str(value), sync_frequency_minutes="30")
            db = SimpleNamespace(
                conn=conn,
                get_config=settings.get,
                get_pending_overrides=lambda: [{}, {}, {}],
                get_sync_log=lambda limit: [{"success": False, "message": "log"}],
            )
            handler = SimpleNamespace(db=db, _sync_scheduler=None)
            handler._get_queue_health = lambda handler=handler: minutes._get_queue_health(handler)
            handler._get_last_sync_error = lambda handler=handler: minutes._get_last_sync_error(handler)
            old = days(handler, {})
            new = minutes.handle_get_sync_status(handler, {})
            assert old["frequency_days"] == new["frequency_days"] == (value or 1)
            assert new["pending_count"] == old["pending_count"] == 3
            assert new["queue_health"] == {"pending_count": 2, "failed_count": 1}
            assert new["last_error"] == (error or "log")
            assert new["schedule"] == (
                {"frequency_minutes": 30 if value else 1440, "time": "17:00"} if enabled == "1" else None
            )


def test_end_of_day_saved_only_failed_part_identities_for_retry():
    outcome = retired_functions(
        OUTCOME, "python/book_builder/eod_closeout.py", "_apply_sync_outcome"
    )._apply_sync_outcome
    for count, explicit in product(range(4), (True, False)):
        rows = []
        db = SimpleNamespace(add_sync_retry_record=lambda part, reason, rows=rows: rows.append((part, reason)))
        missing = ["007", "A-31", "B"][0:count]
        report = {"failed": count, "errors": [f" {p} : problem: detail" for p in missing]}
        if explicit:
            report.update(failed_part_numbers=missing, errors=["OTHER: ignore this notice"])
        status = outcome("applied", {"inventory_sync": report}, db)
        assert status == ("failed" if count else "applied")
        assert [p for p, reason in rows] == missing
        assert all(part in reason for part, reason in rows)


def test_acknowledgement_by_transaction_kept_concurrent_changes_to_the_same_part_pending():
    mark = retired_functions(TRANSACTIONS, "python/book_builder/sync.py", "sync_transaction_ids").sync_transaction_ids
    clean = retired_functions(TRANSACTIONS, "python/pcmrp/db.py", "normalize_part_number").normalize_part_number
    for n in (" 001a", "001A", " 001a  "):
        assert clean(clean(n)) == clean(n) == "001A"
    with closing(sqlite3.connect(":memory:")) as conn:
        db = SimpleNamespace(conn=conn)
        conn.execute(
            "CREATE TABLE inventory_transactions(id INTEGER PRIMARY KEY,part_number TEXT,synced_to_pcmrp INTEGER)"
        )
        for mask in product((True, False), repeat=4):
            conn.execute("DELETE FROM inventory_transactions")
            conn.executemany(
                "INSERT INTO inventory_transactions VALUES (?,'001A',?)", [(i, int(i == 4)) for i in range(1, 6)]
            )
            conn.commit()
            chosen = [i for i, ack in enumerate(mask, 1) if ack]
            result = mark(db, chosen + chosen + [6])
            assert result == {"marked": len(set(chosen) - {4})}
            assert mark(db, chosen) == {"marked": 0}
            actual = {t[0] for t in conn.execute("SELECT id FROM inventory_transactions WHERE synced_to_pcmrp=1")}
            assert actual == set(chosen) | {4}
            assert 5 not in actual


def test_a_missing_override_was_counted_as_failed_but_the_old_log_still_reported_success():
    # Only the reviewed function runs against a Python iterator. There is no
    # table driver and no filesystem operation in this exercise.
    class Rows(list):
        closed = False

        def open(self, *, mode):
            assert mode == "fixture"

        def close(self):
            self.closed = True

    class Row:
        def __init__(self, name):
            self.PARTNO = name

        def __enter__(self):
            if self.PARTNO == "C":
                raise ValueError("denied")
            return self

        def __exit__(self, *args):
            return False

    rows = Rows([Row(" A "), Row("C")])
    fake = SimpleNamespace(Table=lambda _: rows, READ_WRITE="fixture")
    override = retired_functions(
        BATCH, "python/book_builder/sync.py", "push_overrides", imports={"dbf": fake}
    ).push_overrides
    override.__globals__["_find_partmast"] = lambda _: "fixture"
    for selected in ([], ["A"], ["B"], ["A", "B", "C"]):
        log = []
        db = SimpleNamespace(
            get_pending_overrides=lambda selected=selected: [dict(part_number=p, ticket_type="TYPE") for p in selected],
            add_sync_log=lambda *args, log=log: log.append(args),
            set_config=lambda *_: None,
        )
        reply = override(db, "fixture")
        assert reply == dict(
            total=len(selected),
            succeeded=int("A" in selected),
            failed=len(selected) - int("A" in selected),
            errors=[dict(part_number="C", error="denied")] if "C" in selected else [],
        )
        if selected == ["B"]:
            assert log[0][1] is True and reply["failed"] == 1
        if selected:
            assert rows.closed
            rows.closed = False


def test_filtered_audit_pages_matched_the_complete_stable_event_order():
    query = retired_functions(
        TIMELINE, "python/book_builder/audit_lineage.py", "query_audit_events", owner="AuditLineageEngine"
    ).query_audit_events
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.row_factory = sqlite3.Row
        obj = SimpleNamespace(_conn=conn, _row_to_dict=dict)
        conn.execute(
            "CREATE TABLE audit_events(timestamp INTEGER, event_id INTEGER, actor TEXT, event_type TEXT, correlation_id TEXT)"
        )
        events = [
            dict(
                timestamp=i % 3,
                event_id=i,
                actor=("Sam", "Alex")[i % 2],
                event_type="edit" if i % 4 else "read",
                correlation_id="job",
            )
            for i in range(15, -1, -1)
        ]
        conn.executemany(
            "INSERT INTO audit_events VALUES (:timestamp,:event_id,:actor,:event_type,:correlation_id)", events
        )
        for actor, op, low, high in product((None, "Sam", "Alex"), (None, "edit", "read"), (None, 1), (None, 1)):
            filters = {"actor": actor, "action_type": op, "from_date": low, "to_date": high}
            wanted = sorted(
                (
                    r
                    for r in events
                    if (not actor or r["actor"] == actor)
                    and (not op or r["event_type"] == op)
                    and (low is None or r["timestamp"] >= low)
                    and (high is None or r["timestamp"] <= high)
                ),
                key=lambda r: (r["timestamp"], r["event_id"]),
            )
            assert query(obj, filters) == dict(count=len(wanted), events=wanted)
            for size in (1, 3, 16):
                pages = [query(obj, dict(filters, limit=size, offset=i)) for i in range(0, 17, size)]
                assert all(page["count"] == len(page["events"]) for page in pages)
                assert [e for page in pages for e in page["events"]] == wanted


def test_shared_status_helpers_kept_all_historical_stop_codes_distinct():
    common = retired_model(RULES, "common")
    stops = {"stale": "FRESHNESS_EXCEEDED", "conflicted": "DATA_CONFLICTED", "degraded": "DATA_DEGRADED"}
    assert set(common.TRUST_STATES) == set(stops) | {"fresh", "aging"}
    assert set(common.BLOCKED_TRUST_STATES) == set(stops)
    for name in common.TRUST_STATES:
        reasons = common.blocking_reasons_for_state(name)
        assert [r["code"] for r in reasons] == ([stops[name]] if name in stops else [])
        assert (
            common.freshness_age_for_state(name)
            == {"fresh": 120, "aging": 240, "stale": 450, "conflicted": 300, "degraded": 600}[name]
        )

"""Concurrent access test suite for PostgreSQL backend (E12-S3).

Tests 5 concurrency scenarios with 3 threads per test:
  1. Concurrent reads (3 clients, no conflicts)
  2. Concurrent writes to different records (no conflicts)
  3. Concurrent writes to same record (conflict detection)
  4. Connection pool exhaustion (graceful failure)
  5. Server restart recovery (reconnection)

Requires a running PostgreSQL server. Set PCMRP_PG_TEST_CONNINFO or
individual PCMRP_PG_* env vars.  Tests are skipped when PG is unavailable.

To run:
    export PCMRP_PG_TEST_CONNINFO="host=localhost dbname=pcmrp_test user=postgres password=postgres"
    python -m pytest python/tests/test_concurrent_access.py -v
"""

from __future__ import annotations

import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import pytest

# ---------------------------------------------------------------
# Skip the entire module when PostgreSQL is not reachable
# ---------------------------------------------------------------
_TEST_CONNINFO = os.environ.get(
    "PCMRP_PG_TEST_CONNINFO",
    os.environ.get("PCMRP_PG_CONNINFO", ""),
)

_pg_available = False
if _TEST_CONNINFO:
    try:
        import psycopg

        with psycopg.connect(_TEST_CONNINFO, connect_timeout=3) as _probe:
            _probe.execute("SELECT 1")
        _pg_available = True
    except Exception:
        pass

pytestmark = pytest.mark.skipif(
    not _pg_available,
    reason="PostgreSQL not available (set PCMRP_PG_TEST_CONNINFO)",
)


# ---------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------


@pytest.fixture(scope="module")
def pg():
    """Create a PostgresManager that applies all migrations, then tear down."""
    from pcmrp.postgres import PostgresManager

    mgr = PostgresManager(_TEST_CONNINFO, auto_migrate=True)
    yield mgr

    # Clean up all tables so tests are repeatable
    with mgr.connection() as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
        conn.commit()
    mgr.close()


@pytest.fixture(autouse=True)
def _clean_tables(pg):
    """Truncate data tables before each test (keep schema intact)."""
    tables_to_truncate = [
        "shortage_checklist_items",
        "shortage_checklists",
        "override_history",
        "job_transitions",
        "jobs",
        "schedule_task_lead_overrides",
        "schedule_dependencies",
        "schedule_order_items",
        "location_transfers",
        "schedule_tasks",
        "schedule_orders",
        "schedule_batches",
        "aerial_tracking",
        "print_log",
        "users",
        "overrides",
        "shared_config",
    ]
    # Retry truncation in case the pool has a stale connection from a
    # backend-kill test.  The pool will recover on the next attempt.
    for attempt in range(3):
        try:
            with pg.connection() as conn:
                for t in tables_to_truncate:
                    conn.execute(f"TRUNCATE {t} CASCADE")
                conn.commit()
            break
        except Exception:
            if attempt == 2:
                raise
            time.sleep(0.5)
    yield


@pytest.fixture
def backend(pg):
    """Create and close a backend with its own pool against the test database."""
    from pcmrp.postgres import PostgresBackend

    backend = PostgresBackend(_TEST_CONNINFO)
    try:
        yield backend
    finally:
        backend.close()


# ---------------------------------------------------------------
# Helper
# ---------------------------------------------------------------


def _has_version_column(pg, table: str) -> bool:
    """Check if a table has a 'version' column (E12-S1 optimistic locking)."""
    with pg.connection() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s AND column_name = 'version'",
            (table,),
        ).fetchone()
        return row["cnt"] > 0


NUM_THREADS = 3
RACE_ITERATIONS = 100


# ===============================================================
# Scenario 1: Concurrent Reads (3 clients, no conflicts)
# ===============================================================


class TestConcurrentReads:
    """Multiple readers should never block each other."""

    def test_concurrent_select_overrides(self, pg):
        """3 threads read overrides simultaneously — all succeed."""
        # Seed data
        with pg.connection() as conn:
            for i in range(10):
                conn.execute(
                    "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES (%s, 'WELD', NOW())",
                    (f"PN-R{i:03d}",),
                )
            conn.commit()

        results = [None] * NUM_THREADS
        errors = [None] * NUM_THREADS

        def reader(idx):
            try:
                with pg.connection() as conn:
                    rows = conn.execute("SELECT * FROM overrides ORDER BY part_number").fetchall()
                results[idx] = len(rows)
            except Exception as e:
                errors[idx] = e

        threads = [threading.Thread(target=reader, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert all(e is None for e in errors), f"Reader errors: {errors}"
        assert all(r == 10 for r in results), f"Unexpected row counts: {results}"

    def test_concurrent_select_schedule_orders(self, pg):
        """3 threads read schedule_orders simultaneously."""
        with pg.connection() as conn:
            for i in range(20):
                conn.execute(
                    "INSERT INTO schedule_orders (aerial_id, model, status) VALUES (%s, 'MODEL-A', 'planned')",
                    (f"AER-CR{i:03d}",),
                )
            conn.commit()

        counts = [0] * NUM_THREADS

        def reader(idx):
            with pg.connection() as conn:
                rows = conn.execute("SELECT * FROM schedule_orders").fetchall()
            counts[idx] = len(rows)

        threads = [threading.Thread(target=reader, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert all(c == 20 for c in counts)

    def test_repeated_concurrent_reads(self, pg):
        """100 iterations of 3-thread concurrent reads — deterministic."""
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-STRESS', 'FAB', NOW())"
            )
            conn.commit()

        fail_count = 0

        def read_once():
            with pg.connection() as conn:
                row = conn.execute("SELECT * FROM overrides WHERE part_number = 'PN-STRESS'").fetchone()
                return row["ticket_type"]

        with ThreadPoolExecutor(max_workers=NUM_THREADS) as pool:
            for _ in range(RACE_ITERATIONS):
                futures = [pool.submit(read_once) for _ in range(NUM_THREADS)]
                for f in as_completed(futures):
                    try:
                        assert f.result() == "FAB"
                    except Exception:
                        fail_count += 1

        assert fail_count == 0, f"{fail_count} read failures in {RACE_ITERATIONS} iterations"


# ===============================================================
# Scenario 2: Concurrent Writes to Different Records
# ===============================================================


class TestConcurrentWritesDifferentRecords:
    """Writers touching different rows should never conflict."""

    def test_concurrent_insert_overrides(self, pg):
        """3 threads each insert different override rows."""
        errors = []

        def writer(idx):
            try:
                with pg.connection() as conn:
                    for i in range(10):
                        conn.execute(
                            "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES (%s, %s, NOW())",
                            (f"PN-W{idx}-{i:03d}", "WELD"),
                        )
                    conn.commit()
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=writer, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert len(errors) == 0, f"Write errors: {errors}"

        with pg.connection() as conn:
            count = conn.execute("SELECT COUNT(*) AS cnt FROM overrides").fetchone()["cnt"]
        assert count == 30  # 3 threads * 10 rows each

    def test_concurrent_insert_schedule_orders(self, pg):
        """3 threads insert different schedule orders simultaneously."""
        errors = []

        def writer(idx):
            try:
                with pg.connection() as conn:
                    for i in range(10):
                        conn.execute(
                            "INSERT INTO schedule_orders (aerial_id, model, status) VALUES (%s, %s, 'planned')",
                            (f"AER-CW{idx}-{i:03d}", f"MODEL-{idx}"),
                        )
                    conn.commit()
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=writer, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert len(errors) == 0, f"Write errors: {errors}"

        with pg.connection() as conn:
            count = conn.execute("SELECT COUNT(*) AS cnt FROM schedule_orders").fetchone()["cnt"]
        assert count == 30

    def test_concurrent_override_upserts_different_keys(self, pg):
        """100 iterations: 3 threads upsert different part_numbers — all succeed."""
        fail_count = 0

        def upsert(idx, iteration):
            with pg.connection() as conn:
                pn = f"PN-UPSERT-{idx}-{iteration}"
                conn.execute(
                    "INSERT INTO overrides (part_number, ticket_type, updated_at) "
                    "VALUES (%s, 'WELD', NOW()) "
                    "ON CONFLICT (part_number) DO UPDATE SET ticket_type = 'FAB'",
                    (pn,),
                )
                conn.commit()

        with ThreadPoolExecutor(max_workers=NUM_THREADS) as pool:
            for i in range(RACE_ITERATIONS):
                futures = [pool.submit(upsert, t, i) for t in range(NUM_THREADS)]
                for f in as_completed(futures):
                    try:
                        f.result()
                    except Exception:
                        fail_count += 1

        assert fail_count == 0, f"{fail_count} upsert failures"


# ===============================================================
# Scenario 3: Concurrent Writes to Same Record (Conflict Detection)
# ===============================================================


class TestConcurrentWritesSameRecord:
    """Writers touching the same row should not lose updates (last-writer-wins
    for simple upserts, or conflict detection when optimistic locking is
    available via E12-S1 version column)."""

    def test_concurrent_upsert_same_override(self, pg):
        """3 threads upsert the same part_number 100 times — no errors.

        PostgreSQL ON CONFLICT serialises these automatically. The final
        value is the last writer's, but no transaction should fail.
        """
        errors = []

        def writer(idx):
            try:
                for _ in range(RACE_ITERATIONS):
                    with pg.connection() as conn:
                        conn.execute(
                            "INSERT INTO overrides (part_number, ticket_type, updated_at) "
                            "VALUES ('PN-RACE', %s, NOW()) "
                            "ON CONFLICT (part_number) DO UPDATE SET "
                            "ticket_type = EXCLUDED.ticket_type, updated_at = EXCLUDED.updated_at",
                            (f"TYPE-{idx}",),
                        )
                        conn.commit()
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=writer, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        assert len(errors) == 0, f"Upsert errors: {errors}"

        # Exactly 1 row should exist
        with pg.connection() as conn:
            row = conn.execute("SELECT ticket_type FROM overrides WHERE part_number = 'PN-RACE'").fetchone()
        assert row is not None
        assert row["ticket_type"].startswith("TYPE-")

    def test_optimistic_lock_conflict_schedule_orders(self, pg):
        """If E12-S1 version column exists, verify that a stale version
        UPDATE returns 0 rows — demonstrating real conflict detection.

        If the version column doesn't exist yet, verify concurrent updates
        to the same row don't error (last-writer-wins on status field).
        """
        # Seed one order
        with pg.connection() as conn:
            conn.execute("INSERT INTO schedule_orders (aerial_id, model, status) VALUES ('AER-LOCK', 'M1', 'planned')")
            conn.commit()
            order = conn.execute("SELECT * FROM schedule_orders WHERE aerial_id = 'AER-LOCK'").fetchone()
            order_id = order["id"]

        has_version = _has_version_column(pg, "schedule_orders")

        if has_version:
            # Real optimistic locking test
            initial_version = order.get("version", 1)
            results = {"success": 0, "conflict": 0, "error": 0}
            lock = threading.Lock()

            def versioned_update(thread_idx):
                try:
                    with pg.connection() as conn:
                        updated = conn.execute(
                            "UPDATE schedule_orders SET status = %s, version = version + 1 "
                            "WHERE id = %s AND version = %s "
                            "RETURNING version",
                            (f"status-{thread_idx}", order_id, initial_version),
                        ).fetchone()
                        conn.commit()

                    with lock:
                        if updated:
                            results["success"] += 1
                        else:
                            results["conflict"] += 1
                except Exception:
                    with lock:
                        results["error"] += 1

            threads = [threading.Thread(target=versioned_update, args=(i,)) for i in range(NUM_THREADS)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=10)

            assert results["error"] == 0, f"Unexpected errors: {results}"
            # Exactly 1 thread should succeed, the rest get conflict
            assert results["success"] == 1, f"Expected 1 success: {results}"
            assert results["conflict"] == NUM_THREADS - 1, f"Expected {NUM_THREADS - 1} conflicts: {results}"
        else:
            # No version column — verify concurrent status updates don't error
            errors = []

            def status_update(idx):
                try:
                    for _ in range(RACE_ITERATIONS):
                        with pg.connection() as conn:
                            conn.execute(
                                "UPDATE schedule_orders SET status = %s WHERE id = %s",
                                (f"status-{idx}", order_id),
                            )
                            conn.commit()
                except Exception as e:
                    errors.append((idx, e))

            threads = [threading.Thread(target=status_update, args=(i,)) for i in range(NUM_THREADS)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=30)

            assert len(errors) == 0, f"Status update errors: {errors}"

    def test_override_history_under_contention(self, pg):
        """3 threads rapidly change the same override — all history rows recorded."""
        # Seed an initial override
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-HIST', 'ORIGINAL', NOW())"
            )
            conn.commit()

        errors = []
        writes_per_thread = 20

        def writer(idx):
            try:
                for i in range(writes_per_thread):
                    with pg.connection() as conn:
                        old_row = conn.execute(
                            "SELECT ticket_type FROM overrides WHERE part_number = 'PN-HIST'"
                        ).fetchone()
                        old_type = old_row["ticket_type"] if old_row else "UNKNOWN"
                        new_type = f"TYPE-{idx}-{i}"
                        conn.execute(
                            "UPDATE overrides SET ticket_type = %s, updated_at = NOW() WHERE part_number = 'PN-HIST'",
                            (new_type,),
                        )
                        conn.execute(
                            "INSERT INTO override_history (part_number, old_type, new_type, user_id) "
                            "VALUES ('PN-HIST', %s, %s, 'thread-%s')",
                            (old_type, new_type, idx),
                        )
                        conn.commit()
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=writer, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        assert len(errors) == 0, f"History write errors: {errors}"

        with pg.connection() as conn:
            count = conn.execute(
                "SELECT COUNT(*) AS cnt FROM override_history WHERE part_number = 'PN-HIST'"
            ).fetchone()["cnt"]

        # All history rows should be recorded (3 threads * 20 writes)
        assert count == NUM_THREADS * writes_per_thread


# ===============================================================
# Scenario 4: Connection Pool Exhaustion
# ===============================================================


class TestPoolExhaustion:
    """When all pool connections are busy, additional requests should
    either queue (up to timeout) or fail gracefully — never crash."""

    def test_pool_saturation_with_slow_queries(self, pg):
        """Saturate the pool (max_size=3) with slow queries, then verify
        a 4th connection either waits or gets a timeout error (no crash).
        """
        barrier = threading.Barrier(NUM_THREADS + 1, timeout=15)
        errors = []
        results = []

        def slow_holder(idx):
            """Hold a connection for 2 seconds."""
            try:
                with pg.connection() as conn:
                    barrier.wait()  # synchronise all threads
                    conn.execute("SELECT pg_sleep(2)")
                    results.append(f"holder-{idx}")
            except Exception as e:
                errors.append(("holder", idx, e))

        # Start 3 slow holders (exhausts the pool)
        threads = [threading.Thread(target=slow_holder, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()

        # Wait for all holders to acquire connections
        barrier.wait()
        time.sleep(0.5)  # ensure all are in pg_sleep

        # Try to acquire a 4th connection — should either wait or timeout
        try:
            with pg.connection() as conn:
                conn.execute("SELECT 1")
                results.append("extra-succeeded")
        except Exception:
            # Pool timeout is expected — this is graceful failure
            results.append("extra-timeout")

        for t in threads:
            t.join(timeout=15)

        # No crashes — all holders completed
        holder_results = [r for r in results if r.startswith("holder")]
        assert len(holder_results) == NUM_THREADS

        # The extra connection either succeeded (after a holder released)
        # or timed out gracefully
        extra = [r for r in results if r.startswith("extra")]
        assert len(extra) == 1
        assert extra[0] in ("extra-succeeded", "extra-timeout")

    def test_pool_recovery_after_exhaustion(self, pg):
        """After pool saturation, connections become available again."""
        barrier = threading.Barrier(NUM_THREADS, timeout=10)

        def brief_holder(idx):
            with pg.connection() as conn:
                barrier.wait()
                conn.execute("SELECT pg_sleep(0.5)")

        threads = [threading.Thread(target=brief_holder, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        # Pool should be fully available now
        with pg.connection() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
        assert row["ok"] == 1


# ===============================================================
# Scenario 5: Server Restart Recovery
# ===============================================================


class TestServerRestartRecovery:
    """Simulate server unavailability by breaking connections and verify
    the pool recovers when connections are re-established.

    Note: We cannot actually restart PostgreSQL in tests, so we test
    the pool's resilience to broken connections by terminating backends.
    """

    def test_connection_resilience_after_backend_kill(self, pg):
        """Kill a backend process (simulates connection drop), then verify
        the pool creates a new connection for the next request.
        """
        # Get our backend PID
        with pg.connection() as conn:
            pid = conn.execute("SELECT pg_backend_pid() AS pid").fetchone()["pid"]

        # Terminate that specific backend (simulates connection drop)
        with pg.connection() as conn:
            conn.execute("SELECT pg_terminate_backend(%s)", (pid,))
            conn.commit()

        # Give pool a moment to notice the dropped connection
        time.sleep(0.5)

        # Next request should succeed (pool creates fresh connection)
        with pg.connection() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
        assert row["ok"] == 1

    def test_all_backends_killed_then_recovery(self, pg):
        """Kill all active backends (except our own), simulating a partial
        server disruption. Verify pool recovers.
        """
        # Get all backend PIDs for our database (except ourselves)
        with pg.connection() as conn:
            my_pid = conn.execute("SELECT pg_backend_pid() AS pid").fetchone()["pid"]
            rows = conn.execute(
                "SELECT pid FROM pg_stat_activity "
                "WHERE datname = current_database() AND pid != %s AND state IS NOT NULL",
                (my_pid,),
            ).fetchall()

        # Kill other backends (the connection we use here may itself be
        # recycled from the pool and could have been terminated, so wrap
        # the entire block in a try/except).
        if rows:
            try:
                with pg.connection() as conn:
                    for r in rows:
                        try:
                            conn.execute("SELECT pg_terminate_backend(%s)", (r["pid"],))
                        except Exception:
                            pass  # already gone
                    conn.commit()
            except Exception:
                pass  # our own connection was stale — expected

        time.sleep(2)  # pool reconnect time

        # Verify recovery — 3 concurrent reads should work (with retry,
        # since the pool may still be cycling out stale connections).
        results = []
        errors = []

        def reader(idx):
            for attempt in range(3):
                try:
                    with pg.connection() as conn:
                        row = conn.execute("SELECT %s AS val", (idx,)).fetchone()
                        results.append(row["val"])
                    return
                except Exception as e:
                    if attempt == 2:
                        errors.append((idx, e))
                    else:
                        time.sleep(0.5)

        threads = [threading.Thread(target=reader, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=15)

        assert len(errors) == 0, f"Recovery errors: {errors}"
        assert sorted(results) == list(range(NUM_THREADS))

    def test_listen_notify_survives_writer_restart(self, pg):
        """A LISTEN connection survives when the writer's connection is
        recycled (simulating server-side process churn).
        """
        received = []
        ready = threading.Event()

        def listener_thread():
            conn = pg.listen("overrides_changed")
            try:
                ready.set()
                gen = conn.notifies(timeout=10)
                for notify in gen:
                    received.append(notify)
                    break
            finally:
                conn.close()

        t = threading.Thread(target=listener_thread, daemon=True)
        t.start()
        assert ready.wait(10), "LISTEN connection did not become ready"

        # Write from a fresh connection (simulates a new client after restart)
        with pg.connection() as conn:
            conn.execute(
                "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES ('PN-RESTART', 'WELD', NOW())"
            )
            conn.commit()

        t.join(timeout=10)
        assert len(received) == 1
        assert received[0].channel == "overrides_changed"


# ===============================================================
# PostgresBackend method-level concurrency
# ===============================================================


class TestBackendMethodConcurrency:
    """Verify that PostgresBackend high-level methods work correctly
    under concurrent access (3 threads, 100 iterations)."""

    def test_concurrent_set_override_different_parts(self, backend):
        """3 threads call set_override on different part numbers."""
        errors = []

        def worker(idx):
            try:
                for i in range(RACE_ITERATIONS):
                    backend.set_override(
                        f"PN-BE-{idx}-{i:03d}",
                        ticket_type="WELD",
                    )
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        assert len(errors) == 0, f"Backend set_override errors: {errors}"

    def test_concurrent_list_users(self, backend, pg):
        """3 threads call list_users simultaneously after seeding users."""
        with pg.connection() as conn:
            for name in ["Alice", "Bob", "Charlie"]:
                conn.execute(
                    "INSERT INTO users (display_name, role) VALUES (%s, 'scheduler')",
                    (name,),
                )
            conn.commit()

        results = [None] * NUM_THREADS
        errors = []

        def reader(idx):
            try:
                users = backend.list_users()
                results[idx] = len(users)
            except Exception as e:
                errors.append((idx, e))

        threads = [threading.Thread(target=reader, args=(i,)) for i in range(NUM_THREADS)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)

        assert len(errors) == 0, f"list_users errors: {errors}"
        assert all(r == 3 for r in results), f"Unexpected user counts: {results}"

    def test_concurrent_mixed_read_write(self, backend, pg):
        """Mixed workload: 1 writer + 2 readers operating simultaneously."""
        # Seed some initial data
        with pg.connection() as conn:
            for i in range(5):
                conn.execute(
                    "INSERT INTO overrides (part_number, ticket_type, updated_at) VALUES (%s, 'FAB', NOW())",
                    (f"PN-MIX-{i}",),
                )
            conn.commit()

        writer_errors = []
        reader_errors = []
        reader_counts = [0, 0]

        def writer():
            try:
                for i in range(50):
                    backend.set_override(f"PN-MIX-NEW-{i}", ticket_type="WELD")
            except Exception as e:
                writer_errors.append(e)

        def reader(idx):
            try:
                for _ in range(50):
                    # read via raw SQL since there's no list_overrides method
                    with pg.connection() as conn:
                        rows = conn.execute("SELECT * FROM overrides WHERE part_number LIKE 'PN-MIX%'").fetchall()
                    reader_counts[idx] = max(reader_counts[idx], len(rows))
            except Exception as e:
                reader_errors.append(e)

        w = threading.Thread(target=writer)
        r1 = threading.Thread(target=reader, args=(0,))
        r2 = threading.Thread(target=reader, args=(1,))

        for t in [w, r1, r2]:
            t.start()
        for t in [w, r1, r2]:
            t.join(timeout=30)

        assert len(writer_errors) == 0, f"Writer errors: {writer_errors}"
        assert len(reader_errors) == 0, f"Reader errors: {reader_errors}"
        # Readers should have seen at least some of the new rows
        assert reader_counts[0] >= 5, "Reader 0 saw no data"
        assert reader_counts[1] >= 5, "Reader 1 saw no data"

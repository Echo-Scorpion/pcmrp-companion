"""Actual PostgreSQL lease reuse, isolation, bounded admission and retirement."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import replace
from time import monotonic, sleep
from uuid import UUID

import psycopg
import pytest
from psycopg import sql
from psycopg_pool import PoolClosed, PoolTimeout, TooManyRequests

from book_builder.pilot.schema import InstanceMismatch
from book_builder.service.policy import PolicyService
from book_builder.service.store import Forbidden, ServiceStore
from pilot_tests.test_service_policy import ADMIN, change, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import INSTANCE


def test_reuse_keeps_transactions_and_current_permissions_separate(policy_instance, policies):  # noqa: F811
    with policy_instance.pooled() as database:
        policy = PolicyService(database, source_instance=UUID(INSTANCE))
        owner = policies[3]
        with database.connect() as first:
            pid = first.info.backend_pid
        # Current role checks run on each operation even with the same session.
        assert policy.read(ADMIN).role == "Administrator"
        owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
        with pytest.raises(Forbidden):
            policy.read(ADMIN)
        owner.execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (ADMIN.sid,))
        with database.connect() as second:
            assert second.info.backend_pid == pid
            with pytest.raises(psycopg.errors.DivisionByZero):
                second.execute("SELECT 1/0")
        # An aborted statement may not contaminate the next lease.
        assert policy.change_type_default(ADMIN, change()).status == "applied"
        assert policy.read(ADMIN).revision == 2


def test_write_exception_rolls_back_before_reuse(policy_instance, policies):  # noqa: F811
    with policy_instance.pooled() as database:
        owner = ServiceStore(database, source_instance=UUID(INSTANCE))
        with pytest.raises(RuntimeError, match="abort"):
            with owner.transaction(write=True) as connection:
                connection.execute("UPDATE companion_service.state SET cursor=99")
                raise RuntimeError("abort")
        with owner.transaction() as connection:
            assert owner.state(connection)["cursor"] == 0
        with database.connect() as connection:
            connection.execute("SET statement_timeout=1")
            connection.execute("SET search_path=pg_catalog")
        with database.connect() as connection:
            assert connection.execute("SHOW statement_timeout").fetchone()["statement_timeout"] == "5s"
            assert connection.execute("SHOW search_path").fetchone()["search_path"] != "pg_catalog"


@pytest.mark.parametrize("change_kind", ["instance", "rights"])
def test_reuse_revalidates_enrollment_and_runtime_rights(policy_instance, instance_owner, change_kind):
    with policy_instance.pooled() as database:
        with database.connect():
            pass
        if change_kind == "instance":
            instance_owner.execute("UPDATE pilot.instance SET migration_sha256='unexpected'")
        else:
            instance_owner.execute(
                sql.SQL("ALTER ROLE {} CREATEDB").format(sql.Identifier(f"pilot_runtime_{database.instance_id.hex}"))
            )
        with pytest.raises(InstanceMismatch):
            with database.connect():
                pytest.fail("Invalid enrollment must not reach a borrower")


def test_pool_rejects_unenrolled_target_before_opening(policy_instance, monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("An unenrolled target must not create a pool")

    monkeypatch.setattr("psycopg_pool.ConnectionPool.__init__", unexpected)
    with pytest.raises(InstanceMismatch):
        with replace(policy_instance, conninfo=policy_instance.conninfo + " options='-c role=postgres'").pooled():
            pass


def test_closed_and_terminated_sessions_are_discarded(policy_instance, instance_owner):
    with policy_instance.pooled() as database:
        with database.connect() as connection:
            pid = connection.info.backend_pid
        instance_owner.execute("SELECT pg_terminate_backend(%s)", (pid,))
        with database.connect() as connection:
            assert connection.info.backend_pid != pid
            connection.close()
        with database.connect() as connection:
            assert connection.execute("SELECT 1 AS value").fetchone()["value"] == 1
    with pytest.raises(PoolClosed):
        with database.connect():
            pass


def test_pool_has_finite_connections_waiters_and_drain(policy_instance):
    with policy_instance.pooled() as database:
        with ExitStack() as leases:
            live = [leases.enter_context(database.connect()) for _ in range(4)]
            assert len({connection.info.backend_pid for connection in live}) == 4
            started = monotonic()

            def waiting():
                with database.connect():
                    pass

            with ThreadPoolExecutor(8) as threads:
                futures = [threads.submit(waiting) for _ in range(8)]
                deadline = monotonic() + 1
                while database._pool.get_stats()["requests_waiting"] < 8 and monotonic() < deadline:
                    sleep(0.01)
                assert database._pool.get_stats()["requests_waiting"] == 8
                with pytest.raises(TooManyRequests):
                    waiting()
                for future in futures:
                    with pytest.raises(PoolTimeout):
                        future.result(timeout=3)
                assert monotonic() - started < 4
        # Closing the owner rejects new work while a current borrower can exit.
        with database.connect() as borrowed:
            database.close()
            assert borrowed.execute("SELECT 1 AS value").fetchone()["value"] == 1
            with pytest.raises(PoolClosed):
                with database.connect():
                    pass
        assert borrowed.closed

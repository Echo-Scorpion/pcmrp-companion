"""Check synthetic fixture timing separately from actual service request limits."""

from threading import Event
from time import sleep
from types import SimpleNamespace

import psycopg
import pytest
from psycopg_pool import PoolTimeout

from book_builder import database_leases
from pilot_tests import finished_policy
from pilot_tests.conftest import _new_policy_instance
from pilot_tests.test_finished_policy import retirement_enabled  # noqa: F401
from pilot_tests.test_inventory_api import admitted, call, operations, policies, signing_key, store  # noqa: F401


@pytest.fixture
def observed_pool(monkeypatch):
    ready = Event()
    pools = []
    connections = []

    class SlowConnection(psycopg.Connection):
        @classmethod
        def connect(cls, *args, **kwargs):
            # Only the first local handshake is slow. No query or network
            # timeout is changed. Exercise a real pool and a real signed read.
            if not ready.is_set():
                sleep(2.4)
            connection = super().connect(*args, **kwargs)
            connections.append(connection)
            ready.set()
            return connection

    class SlowPool(database_leases.ConnectionPool):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, connection_class=SlowConnection, **kwargs)
            pools.append(self)

    monkeypatch.setattr(database_leases, "ConnectionPool", SlowPool)
    yield pools, ready
    # This outer observer owns no database, only the recorded connections.
    assert pools and all(pool.closed for pool in pools)
    assert connections and all(connection.closed for connection in connections)


@pytest.fixture
def slow_api(observed_pool, request):
    # The observer must already be active before the operations fixture opens.
    # Pytest then tears the operations fixture down before the observer checks.
    return request.getfixturevalue("operations")


def test_first_signed_read_gets_its_own_budget_after_a_delayed_synthetic_pool_start(
    slow_api,
    observed_pool,
    signing_key,  # noqa: F811
):
    api = slow_api
    pools, ready = observed_pool
    assert len(pools) == 1 and pools[0].timeout == 2
    status, _ = call(api, signing_key, "/inventory/query", {"limit": 2})
    assert status == 200 and ready.is_set()


@pytest.mark.usefixtures("retirement_enabled")
def test_active_fixture_cannot_be_retired_or_block_the_next_independent_check(request, local_postgres):
    cluster = local_postgres
    base = request.getfixturevalue("tmp_path_factory").getbasetemp()
    config = SimpleNamespace(stash=pytest.Stash(), getoption=request.config.getoption)
    step = SimpleNamespace(config=config, node=SimpleNamespace(stash=pytest.Stash()))
    first = finished_policy.prepare(step, cluster, _new_policy_instance)
    prior = step.node.stash[finished_policy._current]
    for phase in ("setup", "call", "teardown"):
        prior.record(SimpleNamespace(when=phase, passed=True))
    step.node = SimpleNamespace(stash=pytest.Stash())
    with first.connect() as live:
        second = finished_policy.prepare(step, cluster, _new_policy_instance)
        assert second.instance_id != first.instance_id
        assert config.stash.get(finished_policy._completed, 0) == 0
        assert config.stash[finished_policy._in_use] == 1
        assert live.execute("SELECT 1").fetchone() is not None
        with second.connect() as fresh:
            assert fresh.execute("SELECT 1").fetchone() is not None
    assert finished_policy.capture(cluster, base, first.instance_id).oid == prior.oid


@pytest.fixture
def failed_start(request, monkeypatch):
    pools = []

    def fail(pool, *, timeout):
        pools.append((pool, timeout))
        raise PoolTimeout("initial handshake failed")

    with monkeypatch.context() as patch:
        patch.setattr(database_leases.ConnectionPool, "wait", fail)
        with pytest.raises(PoolTimeout, match="initial handshake failed"):
            request.getfixturevalue("operations")
    return pools


def test_startup_failure_closes_the_new_pool_and_never_returns_a_client(failed_start):
    ((pool, seconds),) = failed_start
    assert pool.closed and seconds == 15


@pytest.mark.parametrize("late_error", (ValueError("identity changed"), psycopg.errors.ObjectInUse("late session")))
@pytest.mark.usefixtures("retirement_enabled")
def test_unexpected_identity_or_late_database_error_still_stops_setup(request, local_postgres, late_error):
    config = SimpleNamespace(stash=pytest.Stash(), getoption=request.config.getoption)
    step = SimpleNamespace(config=config, node=SimpleNamespace(stash=pytest.Stash()))
    events = []

    def interrupted(cluster, base):
        events.append("finish")
        raise late_error

    def create(cluster):
        pytest.fail("Unexpected database creation")

    config.stash[finished_policy._previous] = SimpleNamespace(finish=interrupted)
    with pytest.raises(type(late_error)) as observed:
        finished_policy.prepare(step, local_postgres, create)
    assert observed.value is late_error
    assert events == ["finish"]
    assert config.stash.get(finished_policy._completed, 0) == 0
    assert config.stash.get(finished_policy._in_use, 0) == 0

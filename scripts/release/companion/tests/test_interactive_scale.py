"""Keep the detached stress run honest about active employees and stale reads."""

import asyncio
import os
from types import SimpleNamespace

import pytest
from shared_capacity_workload import Workload


def test_adding_a_stage_keeps_earlier_sessions_and_grants_only_fixture_permissions():
    harness = object.__new__(Workload)
    harness.ops = SimpleNamespace(_context=lambda _: SimpleNamespace(model_dump=lambda: {}))
    harness.contexts, harness.tokens, harness.actors, harness.fixture_credentials = {}, {}, [], []
    created = []

    async def sign_in(_, __, path, body, *, phase):
        assert phase == "setup"
        if path == "/users/create-managed":
            created.append(body["username"])
            assert body["permissions"]["assign_part_types"]
            assert not body["permissions"]["manage_users"]
            return 200, {}
        assert path == "/auth/activate"
        username = body["username"]
        return 200, {"status": "signed_in", "session_token": username, "context": {"actor_sid": username}}

    harness.call = sign_in
    asyncio.run(harness.provision(2, assign_types=True))
    previous = list(harness.actors)
    asyncio.run(harness.provision(4, assign_types=True))
    assert len(created) == len(set(created)) == len(harness.actors) == 4
    assert harness.actors[:2] == previous


def test_quantity_reloads_verify_the_exact_part_policy_generation_and_type():
    from measure_interactive_scale import check_assignment

    page = {
        "generation_id": "current",
        "policy_revision": "8",
        "result": {"items": [{"partno": "A", "parttype": "FAB"}]},
    }
    check_assignment(page, "current", "8", "A", "FAB")
    for key, value in (
        ("generation_id", "retired"),
        ("policy_revision", "7"),
        ("result", {"items": []}),
        ("result", {"items": [{"partno": "B", "parttype": "FAB"}]}),
        ("result", {"items": [{"partno": "A", "parttype": "DECAL"}]}),
    ):
        with pytest.raises(RuntimeError):
            check_assignment(page | {key: value}, "current", "8", "A", "FAB")


def test_fixed_schedule_counts_late_slots_and_an_occupied_desktop(monkeypatch):
    import measure_interactive_scale as ramp

    elapsed = 0.0
    entered = []
    ready = asyncio.Event()
    original = asyncio.sleep

    async def step(delay):
        nonlocal elapsed
        elapsed += delay
        if elapsed == 3:
            elapsed += 1.1
            ready.set()
        await original(0)

    async def call(i, turn):
        actor = ("a", "b")[i]
        entered.append(actor)
        if actor == "a":
            await ready.wait()

    monkeypatch.setattr(ramp, "monotonic", lambda: elapsed)
    monkeypatch.setattr(ramp.asyncio, "sleep", step)
    result = asyncio.run(ramp.fixed_rate(2, 6, call))
    assert result["scheduled"] == 6
    assert result["not_issued"] == 2
    assert result["busy_slots"] == result["late_slots"] == 1
    assert entered == ["a", "b", "a", "b"]


def test_visibility_clock_starts_at_the_winning_reply_and_stops_at_the_deadline():
    from measure_interactive_scale import visibility

    assert visibility({0: 5, 1: 6, 2: 9, 3: 11}, 6, 10) == (3, 3000.0)
    assert visibility({}, None, 10) == (0, None)
    assert visibility({0: 5}, None, 10) == (1, None)


@pytest.mark.skipif(os.name != "nt", reason="Windows path spelling")
def test_scale_output_rejects_alternate_stream_before_touching_it(tmp_path):
    from measure_interactive_scale import output_path

    candidate = tmp_path / "measurements.json"
    assert output_path(candidate) == candidate
    with pytest.raises(ValueError):
        output_path(tmp_path / "measurements.json:extra")
    assert not candidate.exists()


def test_reused_connections_preserve_short_gateway_limits_and_release_on_errors(monkeypatch):
    from contextlib import ExitStack
    from types import SimpleNamespace

    import measure_interactive_scale as ramp
    import shared_capacity_workload as driver

    opened = []

    def connection(*a, **kw):
        c = SimpleNamespace(sock=object(), closed=False)
        c.close = lambda: setattr(c, "closed", True)
        opened.append(c)
        return c

    monkeypatch.setattr(driver.http.client, "HTTPSConnection", connection)
    monkeypatch.setattr(driver.ssl, "create_default_context", lambda **_: object())
    pool = ramp.PooledWorkload(None, None, 44001, ramp.Path.cwd(), {})
    with pool.connection(44001, "/inventory/query") as original:
        assert len(opened) == 1
    with pool.connection(44001, "/policy") as borrowed:
        assert borrowed is original
    with pytest.raises(OSError):
        with pool.connection(44001, "/inventory/query") as failed:
            assert failed is original
            raise OSError("lost receipt")
    assert original.closed
    with ExitStack() as users:
        for _ in range(4):
            users.enter_context(pool.connection(44001, "/inventory/query"))
        with pytest.raises(ramp.GatewayBusy, match="timeout"):
            with pool.connection(44001, "/sales-orders/search"):
                pytest.fail("Requests sharing the same plan must leave room for another employee")
        users.enter_context(pool.connection(44001, "/users/access"))
        assert len(opened) == 6
        with pytest.raises(ramp.GatewayBusy, match="timeout"):
            with pool.connection(44001, "/policy"):
                pytest.fail("A sixth request must wait")
    pool.close()
    assert all(c.closed for c in opened)


@pytest.mark.parametrize(
    ("path", "expected"),
    [("/inventory/detail", [0.2, 0.6]), ("/sales-orders/search", [0.2, 0.6]), ("/users/access", [0.2, 0.4])],
)
def test_benchmark_matches_desktop_spacing_only_on_repeated_catalog_pressure(monkeypatch, path, expected):
    import shared_capacity_workload as client

    waits = []
    replies = iter([(503, {"error": "capacity"}), (503, {"error": "capacity"}), (200, {})])

    async def wait(seconds):
        waits.append(seconds)

    work = object.__new__(Workload)
    work.contexts, work.records, work.attempts = {}, [], []
    work._exchange = lambda *args: next(replies)
    monkeypatch.setattr(client.random, "uniform", lambda low, high: low)
    monkeypatch.setattr(client.asyncio, "sleep", wait)
    assert asyncio.run(work.call("actor", "read", path, {}, phase="mixed")) == (200, {})
    assert waits == pytest.approx(expected)


def test_reused_connection_mode_never_retries_a_failed_write():

    import measure_interactive_scale as ramp

    class FailedCall(ramp.PooledWorkload):
        def _exchange(self, *args):
            raise OSError("missed reply")

    # The test substitutes a transport failure before TLS, no real deployment needed.
    work = object.__new__(FailedCall)
    work.contexts, work.records, work.attempts = {}, [], []
    status, _ = asyncio.run(work.call("actor", "assign", "/policy/classifications", {}, phase="change"))
    assert status == 0 and len(work.attempts) == 1


def test_unknown_inventory_operation_is_never_assumed_to_be_a_retryable_catalog_read():
    work = object.__new__(Workload)
    work.contexts, work.records, work.attempts = {}, [], []
    work._exchange = lambda *_: (503, {"error": "capacity"})
    response = asyncio.run(work.call("actor", "unknown", "/inventory/other", {}, phase="mixed"))
    assert response == (503, {"error": "capacity"}) and len(work.attempts) == 1


def test_a_fresh_quantity_comparison_cannot_cross_a_business_day(monkeypatch):
    import measure_interactive_scale as scale

    monkeypatch.setattr(scale, "planning_as_of_date", lambda: "2027-01-05")
    observed = scale.PlanningCheck("source", "revision", {}, [], None, [], "2027-01-04")
    with pytest.raises(RuntimeError, match="business date"):
        scale.verify_planning(None, None, observed)


def test_quantity_verification_requires_a_real_change_and_every_reader_matches_fresh_planning():
    from measure_interactive_scale import check_quantities

    parent = {"partno": "ROOT", "parttype": "BUY", "to_make": 1}
    old = {"partno": "CHILD", "to_make": 2, "order_demand": 3, "shelf_demand": 0}
    new = old | {"to_make": 1, "order_demand": 2}
    cold = [parent, new]
    assert check_quantities([cold, cold], cold, [parent, old], "CHILD") == 2
    # An ordinary assignment is also checked, even if no amounts changed.
    assert check_quantities([cold], cold, cold, None) == 1
    with pytest.raises(RuntimeError, match="no change"):
        check_quantities([cold], cold, cold, "CHILD")
    for invalid in ([parent, old], [parent], [parent, new | {"shelf_demand": 3}]):
        with pytest.raises(RuntimeError, match="fresh"):
            check_quantities([cold, invalid], cold, [parent, old], "CHILD")


def test_write_timings_report_original_confirmation_conflict_and_replay_separately():
    from measure_interactive_scale import write_timings

    rows = [
        ("mixed", "read", 200, "", 4),
        ("change", "assign", 409, "stale_revision", 0.211),
        ("change", "assign", 200, "", 0.072),
        ("change", "replay", 200, "", 0.021),
    ]
    assert write_timings(rows) == {"confirmed_ms": 72.0, "conflict_ms": 211.0, "replay_ms": 21.0}
    assert write_timings(rows[:1]) == {"confirmed_ms": None, "conflict_ms": None, "replay_ms": None}


def test_preflight_failure_is_not_masked_by_empty_resource_samples(tmp_path, monkeypatch):
    from contextlib import nullcontext

    import measure_shared_capacity as capacity

    (tmp_path / "data").mkdir()
    (tmp_path / "data/postmaster.pid").write_text(str(os.getpid()))
    monkeypatch.setattr(capacity.psycopg, "connect", lambda *args, **kwargs: nullcontext())
    stopped = asyncio.Event()
    stopped.set()
    summary = asyncio.run(capacity.sample(SimpleNamespace(root=tmp_path, conninfo=""), stopped, set(), None, None))
    assert summary["samples"] == 0
    assert summary["minimum_host_available_MiB"] is None


def test_active_event_timer_follows_only_matching_catalog_reads(monkeypatch):
    import measure_interactive_scale as ramp

    monkeypatch.setattr(ramp, "monotonic", lambda: 10)
    head = ramp.ActiveCatalog()

    def observe(status, page, *, seen):
        position = ramp.catalog_position(status, page, "generation", 33, "4")
        if position is not None:
            head.observe(*position, seen=seen)

    page = {"generation_id": "generation", "cursor": "33", "policy_revision": "4", "freshness": {}, "result": {}}
    observe(503, page, seen=False)
    observe(200, page | {"generation_id": "retired"}, seen=False)
    observe(200, page | {"policy_revision": "5"}, seen=False)
    assert head.remaining(6, 5) == 0
    observe(200, page, seen=False)
    assert head.remaining(6, 5) == 5
    assert head.remaining(10, 5) == 0
    assert not head.wake.is_set()
    newest = page | {"cursor": "34", "policy_revision": "5"}
    observe(200, newest, seen=False)
    assert head.wake.is_set()
    head.wake.clear()
    observe(200, newest, seen=True)
    assert not head.wake.is_set()
    assert head.remaining(6, 5) == 5
    head.observe(2, 1, seen=1)
    assert head.wake.is_set()
    head.wake.clear()
    head.last_read = 0
    head.observe(2, 1, seen=2)
    assert not head.wake.is_set()
    assert head.remaining(6, 5) == 5


@pytest.mark.parametrize("later", [1, 2])
def test_notification_during_reload_wakes_only_for_a_newer_cursor(later):
    from measure_interactive_scale import ActiveCatalog

    head = ActiveCatalog()
    head.observe(1, 1, seen=0)
    head.wake.clear()  # The first reload starts.
    head.observe(later, 1, seen=0)
    head.observe(1, 1, seen=0)  # An older foreground response can arrive last.
    head.reloaded(1)
    assert head.wake.is_set() == (later == 2)
    head.reloaded(2)
    assert not head.wake.is_set()


def test_duplicate_hint_during_reload_does_not_trigger_an_early_publication_check(monkeypatch):
    import measure_interactive_scale as scale

    async def scenario():
        first_reload = asyncio.Event()
        repeated = asyncio.Event()
        idle = asyncio.Event()
        requested = []

        async def wait(head, delay):
            if repeated.is_set() and not head.wake.is_set():
                idle.set()
            await head.wake.wait()

        async def schedule(count, seconds, read):
            await read(0, 0)
            await first_reload.wait()
            await read(0, 1)
            repeated.set()
            await idle.wait()
            return {}

        async def dispatch(i, operation, turn):
            if operation == "reload":
                requested.append(turn)
                first_reload.set()
                await repeated.wait()
            if operation == "assign" and i == 1:
                return 409, None
            return 200, (1, 1) if operation == "read" else None

        monkeypatch.setattr(scale.ActiveCatalog, "wait", wait)
        monkeypatch.setattr(scale, "fixed_rate", schedule)
        await asyncio.wait_for(scale.drive(2, 0.03, dispatch, publication=True), timeout=3)
        assert requested == [0]

    asyncio.run(scenario())


def test_source_transition_requires_the_next_cursor_same_policy_and_new_stock_row():
    from measure_interactive_scale import catalog_position, check_assignment

    prior = {"generation_id": "first", "policy_revision": "4", "cursor": "33", "freshness": {}}
    after = prior | {
        "generation_id": "second",
        "cursor": "35",
        "policy_revision": "5",
        "result": {"items": [{"partno": "A", "parttype": "FAB"}, {"partno": "NEW", "parttype": "BUY"}]},
    }
    assert catalog_position(200, prior, "first", 33, "4", successor="second") == (0, 0)
    assert catalog_position(200, after, "first", 33, "4", successor="second") == (2, 1)
    for bad in (after | {"cursor": "34"}, after | {"policy_revision": "6"}, after | {"generation_id": "other"}):
        with pytest.raises(RuntimeError):
            catalog_position(200, bad, "first", 33, "4", successor="second")
    check_assignment(after, "second", "5", "A", "FAB", introduced="NEW")
    with pytest.raises(RuntimeError):
        check_assignment(after, "second", "5", "A", "FAB", introduced="MISSING")


def test_detached_publication_is_timed_and_must_follow_exactly_one_save(monkeypatch):
    import measure_interactive_scale as scale

    successor = SimpleNamespace(generation_id="next")
    receipt = SimpleNamespace(generation=successor, prior_generation="current", cursor=35)
    calls = []

    async def wait(delay):
        calls.append(delay)

    def publish(source, *, expected_generation):
        calls.append((source, expected_generation))
        return receipt

    ticks = iter((20.0, 21.5, 30.0, 32.0))
    monkeypatch.setattr(scale, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(scale.asyncio, "sleep", wait)
    inventory = SimpleNamespace(publish_refresh=publish)
    assert asyncio.run(scale.publish_on_timer(inventory, successor, "current", 33, 12)) == (21.5, 1.5)
    assert calls == [12, (successor, "current")]
    receipt.cursor = 34
    with pytest.raises(RuntimeError):
        asyncio.run(scale.publish_on_timer(inventory, successor, "current", 33, 12))


def test_a_new_source_must_follow_the_exact_original_on_the_same_policy(monkeypatch):
    import measure_interactive_scale as scale

    monkeypatch.setattr(scale, "planning_as_of_date", lambda: "2027-01-04")
    selection = SimpleNamespace(generation_id="second", revision=5, values={})
    ops = SimpleNamespace(inventory=SimpleNamespace(policy=SimpleNamespace(for_refresh=lambda: selection)))
    first = SimpleNamespace(generation="first")
    second = SimpleNamespace(generation="second", prior_generation="first")
    sources = SimpleNamespace(retained={"first": first, "second": second}.get)
    checked = []

    def verify(source, values, observed):
        checked.append((source, observed.samples))
        return len(observed.samples)

    monkeypatch.setattr(scale, "verify_rows", verify)
    initial = scale.PlanningCheck("first", "5", {}, [], None, [[{}]], "2027-01-04")
    after = scale.PlanningCheck("second", "5", {}, [], None, [[{}, {}]], "2027-01-04")
    assert scale.verify_planning(ops, sources, initial, after) == 1
    assert checked == [("first", initial.samples), ("second", after.samples)]
    second.prior_generation = "unexpected"
    with pytest.raises(RuntimeError):
        scale.verify_planning(ops, sources, initial, after)
    second.prior_generation = "first"
    selection.revision = 6
    with pytest.raises(RuntimeError):
        scale.verify_planning(ops, sources, initial, after)


@pytest.mark.skipif(os.name != "nt", reason="Windows process and handle accounting")
def test_resource_sample_runs_outside_service_and_observer_is_reaped():
    import psutil
    from measure_shared_capacity import process_sample, processes_remaining, sampling_process

    identities = set()
    parent = psutil.Process()
    root = (parent.pid, parent.create_time())
    with sampling_process(identities) as observer:
        assert len(identities) == 1
        monitor = next(iter(identities))
        assert monitor != root
        rows, gateways, available = observer.submit(process_sample, (root,), None).result(timeout=15)
        assert available > 0
        assert not gateways
        assert monitor not in rows
        assert rows[root][0] == parent.name()
        assert rows[root][2] > 0
        # A reused PID must not select a different process tree.
        with pytest.raises(RuntimeError, match="changed"):
            observer.submit(process_sample, ((root[0], root[1] - 1),), None).result(timeout=15)
    assert processes_remaining(identities, 3) == 0

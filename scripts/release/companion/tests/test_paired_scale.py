"""Only bounded fixture actions and compact receipts may cross the driver link."""

import asyncio
from io import BytesIO
from types import SimpleNamespace

import pytest


def test_rejects_foreign_operations_malformed_values_and_duplicate_assignment_slots():
    from paired_scale import StageInputs

    stage = StageInputs(10, 60)
    for invalid in (
        [0, -1, "read", 0],
        [0, 10, "read", 0],
        [0, False, "read", 0],
        [0, 2, "/policy", 0],
        [0, 1, "read", 30],
        [0, 1, "poll", 2],
        [0, 3, "assign", 0],
        [0, 1, "reload", {"part": "x"}],
        [0, 1, "replay", 0],
        [1, 0, "read", 0],
    ):
        with pytest.raises(ValueError):
            stage.accept(invalid)
    assert stage.accept([0, 0, "assign", 0]) == (0, "assign", 0)
    with pytest.raises(ValueError):
        stage.accept([1, 0, "assign", 0])
    stage.winner = 0
    assert stage.accept([1, 0, "replay", 0]) == (0, "replay", 0)
    with pytest.raises(ValueError):
        stage.accept([2, 0, "replay", 0])


def test_driver_cannot_claim_an_unobserved_or_late_reload():
    from paired_scale import verify_completion

    arrivals = {
        "scheduled": 150,
        "not_issued": 0,
        "busy_slots": 0,
        "late_slots": 0,
        "wall_seconds": 30.0,
        "driver_late_p95_ms": 6,
    }
    results = {"arrivals": arrivals, "visible": [1], "visible_p95_ms": 362.0}
    assert verify_completion(results, 10, 30, 150, {1}) == results
    for altered in (
        results | {"visible": [1, 1]},
        results | {"visible": [2]},
        results | {"visible_p95_ms": None},
        results | {"visible": []},
        results | {"visible_p95_ms": float("inf")},
        results | {"arrivals": arrivals | {"scheduled": 149}},
        results | {"arrivals": arrivals | {"busy_slots": 0.5, "late_slots": 0.5, "not_issued": 1}},
        results | {"arrivals": arrivals | {"wall_seconds": 0}},
        results | {"arrivals": arrivals | {"not_issued": 3, "busy_slots": 3}},
    ):
        with pytest.raises(ValueError):
            verify_completion(altered, 10, 30, 150, {1})
    published = results | {"refreshed": [1]}
    assert verify_completion(published, 10, 30, 150, {1}, refreshed={1}) == published
    for invalid in (results, published | {"refreshed": [1, 1]}, published | {"refreshed": [2]}):
        with pytest.raises(ValueError):
            verify_completion(invalid, 10, 30, 150, {1}, refreshed={1, 2})
    with pytest.raises(ValueError):
        verify_completion(published, 10, 30, 150, {1}, refreshed=set())


def test_second_reload_and_source_hint_are_limited_to_a_publication_stage():
    from paired_scale import StageInputs, valid_receipt

    plain = StageInputs(10, 60)
    with pytest.raises(ValueError):
        plain.accept([0, 1, "reload", 1])
    stage = StageInputs(10, 60, publication=True)
    assert stage.accept([0, 1, "reload", 1]) == (1, "reload", 1)
    assert stage.accept([1, 1, "poll", 2]) == (1, "poll", 2)
    for op, turn in [("reload", 2), ("poll", 3)]:
        with pytest.raises(ValueError):
            stage.accept([2, 1, op, turn])
    assert valid_receipt("read", 200, [2, 1], publication=True)
    for unexpected in ([2, 0], [2, 2], [3, 1], [2, True], [True, 1]):
        assert not valid_receipt("read", 200, unexpected, publication=True)
    assert not valid_receipt("read", 200, [2, 1])


def test_qualification_checks_both_clocks_and_reconciles_every_operation():
    from copy import deepcopy

    from paired_scale import qualifies

    good = {"responses": {"200": 150}, "p95_ms": 240}
    poll = {"responses": {"200": 65}}
    reloads = {"responses": {"200": 10}}
    stage = {
        "employees": 10,
        "successful": True,
        "arrivals": {"scheduled": 150, "not_issued": 0},
        "employees_with_verified_type": 10,
        "employees_with_verified_quantities": 10,
        "conflict_and_replay_verified": True,
        "resources": {"minimum_host_available_MiB": 2048},
        "driver_free_low_MiB": 512,
        "phases": {
            "mixed": good,
            "events": poll,
            "after edit": reloads,
            "change": {"responses": {"200": 2, "409": 1}},
        },
        "driver": {
            "read": deepcopy(good),
            "poll": deepcopy(poll),
            "reload": deepcopy(reloads),
            "assign": {"responses": {"200": 1, "409": 1}},
            "replay": {"responses": {"200": 1}},
        },
    }
    assert qualifies(stage, 30)
    for group, op, changed in (
        ("phases", "mixed", {"p95_ms": 250}),
        ("driver", "read", {"p95_ms": float("nan")}),
        ("driver", "read", {"responses": {"200": 149}}),
        ("driver", "assign", {"responses": {"200": 2}}),
        ("phases", "change", {"responses": {"200": 1, "409": 1}}),
        ("driver", "replay", {"responses": {}}),
        ("driver", "reload", {"responses": {"200": 9}}),
        ("driver", "poll", {"responses": {"200": 64, "503": 1}}),
        ("phases", "events", {"responses": {"200": 66}}),
    ):
        case = deepcopy(stage)
        case[group][op].update(changed)
        assert not qualifies(case, 30)
    assert not qualifies(stage | {"employees_with_verified_quantities": 9}, 30)
    assert not qualifies(stage | {"successful": False}, 30)
    for amount in (None, 0, 511.9, float("inf"), True):
        assert not qualifies(stage | {"driver_free_low_MiB": amount}, 30)
    for amount in (None, 0, 2047.9, float("nan"), True):
        assert not qualifies(stage | {"resources": {"minimum_host_available_MiB": amount}}, 30)
    assert not qualifies(stage | {"resources": {}}, 30)
    assert not qualifies(stage, 60)
    published = deepcopy(stage)
    published["publication"] = {"employees_reloaded": 10}
    assert not qualifies(published, 30)
    published["driver"]["reload"] = published["phases"]["after edit"] = {"responses": {"200": 20}}
    assert qualifies(published, 30)
    published["publication"]["employees_reloaded"] = 9
    assert not qualifies(published, 30)


@pytest.mark.parametrize(
    ("op", "line"),
    [
        ("read", b"[0,200,null]"),
        ("read", b"[0,200,{}]\n"),
        ("read", b"[0,200,[1,2,3]]\n"),
        ("read", b"[0,true,null]\n"),
        ("read", b"[0,42,null]\n"),
        ("read", b"[0,200,true]\n"),
        ("read", b"[0,503,[0,0]]\n"),
        ("poll", b"[0,200,null]\n"),
        ("poll", b"[0,503,true]\n"),
        ("assign", b"[0,200,true]\n"),
        ("replay", b"[0,200,[1,1]]\n"),
        ("reload", b"[0,200,false]\n"),
    ],
)
def test_invalid_or_truncated_receipt_never_completes_the_pending_action(op, line):
    from paired_scale import Driver

    async def check():
        stream = asyncio.StreamReader()
        stream.feed_data(line)
        stream.feed_eof()
        sent = asyncio.Event()

        async def drain():
            sent.set()

        client = Driver(SimpleNamespace(stdout=stream, stdin=SimpleNamespace(write=BytesIO().write, drain=drain)))
        pending = asyncio.create_task(client.call(0, op, 0))
        try:
            await sent.wait()
            with pytest.raises(ValueError):
                await client.receive()
            assert not pending.done() and 0 in client.pending
        finally:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)

    asyncio.run(check())


def test_lost_laptop_connection_ends_the_detached_stage_without_replaying_a_write():
    import os

    from paired_scale import serve

    sent = []

    async def dispatch(i, op, turn):
        sent.append((i, op, turn))
        return 200, None

    reader, writer = os.pipe()
    outbound, receiving = os.pipe()
    with os.fdopen(writer, "wb") as peer:
        peer.write(b'[0,0,"assign",0]\n')
    with (
        os.fdopen(reader, "rb") as source,
        os.fdopen(receiving, "wb") as sink,
        os.fdopen(outbound, "rb"),
        pytest.raises(EOFError),
    ):
        asyncio.run(serve(10, 30, dispatch, source, sink))
    assert sent == [(0, "assign", 0)]


def test_receipts_are_routed_by_sequence_even_when_two_actions_finish_out_of_order():
    from paired_scale import Driver

    async def check():
        stream = asyncio.StreamReader()
        calls = []

        class Writer:
            def write(self, line):
                calls.append(line)
                if len(calls) == 2:
                    stream.feed_data(b"[1,200,true]\n[0,409,null]\n")

            async def drain(self):
                pass

        client = Driver(SimpleNamespace(stdout=stream, stdin=Writer()))
        async with asyncio.TaskGroup() as group:
            reader = group.create_task(client.receive())
            try:
                results = await asyncio.gather(client.call(0, "assign", 0), client.call(1, "poll", 0))
                assert results == [(409, None), (200, True)]
                assert not client.pending
            finally:
                reader.cancel()

    asyncio.run(asyncio.wait_for(check(), 3))


def test_stage_timings_distinguish_entry_from_work_and_restore_after_failure(monkeypatch):
    from contextlib import contextmanager

    import scale_timings as clocks

    elapsed = iter((1, 1.012, 2, 2.05))
    monkeypatch.setattr(clocks, "monotonic", lambda: next(elapsed))

    @contextmanager
    def open_view(number):
        assert number == "private number"
        yield 45

    def fail():
        raise RuntimeError("private error")

    resource = SimpleNamespace(open=open_view, read=fail)
    durations = clocks.StageTimings()
    with durations:
        durations.enter(resource, "open", "entry")
        durations.function(resource, "read", "read")
        with resource.open("private number") as view:
            assert view == 45
            with pytest.raises(RuntimeError, match="private error"):
                resource.read()
    assert resource.open is open_view
    assert resource.read is fail
    report = durations.summary()
    assert report["entry"]["max_ms"] == 12
    assert report["read"]["p95_ms"] == 50
    assert "private" not in str(report)


def test_backend_slot_times_all_admission_even_if_the_first_gate_expires(monkeypatch):
    import scale_timings as clocks

    async def expired(planning, arrived):
        assert planning and arrived == 1
        return "short_queue_timeout"

    ticks = iter((1, 2.5))
    monkeypatch.setattr(clocks, "monotonic", lambda: next(ticks))
    app = SimpleNamespace(_admit_short=expired, _short_slots=asyncio.BoundedSemaphore(4))
    work = SimpleNamespace(
        _short_slot=lambda: None,
        ops=SimpleNamespace(
            admission=SimpleNamespace(admit=lambda: None),
            inventory=SimpleNamespace(_selection=lambda: None, _entry=lambda: None),
        ),
    )
    with clocks.StageTimings() as timings:
        timings.attach(work, app)
        assert asyncio.run(app._admit_short(True, 1)) == "short_queue_timeout"
    assert app._admit_short is expired
    assert timings.summary()["backend_slot"]["max_ms"] == 1500


@pytest.mark.parametrize("blocked", ["input", "output"])
def test_silent_connected_pipe_does_not_hold_the_request_executor_open(monkeypatch, blocked):
    import os
    from contextlib import ExitStack
    from threading import Timer
    from time import monotonic

    from paired_scale import serve

    async def unexpected_request(*_):
        pytest.fail("An incomplete request was dispatched")

    async def interrupt(source, sink):
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(serve(10, 30, unexpected_request, source, sink), 0.05)

    with ExitStack() as stack:
        reader, writer = os.pipe()
        source = stack.enter_context(os.fdopen(reader, "rb"))
        peer = stack.enter_context(os.fdopen(writer, "wb", buffering=0))
        outbound, receiving = os.pipe()
        stalled = stack.enter_context(os.fdopen(outbound, "rb"))
        sink = stack.enter_context(os.fdopen(receiving, "wb", buffering=0))
        if blocked == "input":
            peer.write(b'[0,0,"assign"')
        else:
            os.set_blocking(receiving, False)
            try:
                while os.write(receiving, b"x" * 1024):
                    pass
            except BlockingIOError:
                pass
            finally:
                os.set_blocking(receiving, True)
        if os.name == "nt":
            # The no-terminal transport permits I/O, not mode changes.
            def denied(*_):
                raise PermissionError("Pipe attributes are read-only")

            monkeypatch.setattr(os, "set_blocking", denied)
        # Even a regression cannot leave pytest waiting on an open pipe.
        guard = Timer(2, peer.close if blocked == "input" else stalled.close)
        guard.start()
        stack.callback(guard.cancel)
        start = monotonic()
        asyncio.run(interrupt(source, sink))
        assert monotonic() - start < 1
        assert os.get_blocking(reader)
        if not stalled.closed:
            assert os.get_blocking(receiving)


def test_fragmented_frames_are_assembled_only_up_to_the_size_limit():
    import os

    from paired_scale import MAX_LINE, frames, nonblocking

    async def read(source, peer):
        chunks = frames(source)
        peer.write(b'[0,0,"pol')
        action = asyncio.create_task(anext(chunks))
        await asyncio.sleep(0.01)
        assert not action.done()
        peer.write(b'l",0]\n[1,1,"read",0]\n')
        assert await action == [0, 0, "poll", 0]
        assert await anext(chunks) == [1, 1, "read", 0]
        rejected = asyncio.create_task(anext(chunks))
        for _ in range(MAX_LINE // 1024):
            peer.write(b"a" * 1024)
            await asyncio.sleep(0.01)
        with pytest.raises(ValueError, match="Oversized"):
            await rejected

    reader, writer = os.pipe()
    with (
        os.fdopen(reader, "rb") as source,
        os.fdopen(writer, "wb", buffering=0) as peer,
        nonblocking(source, peer),
    ):
        asyncio.run(asyncio.wait_for(read(source, peer), 5))

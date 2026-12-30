"""Burst, cancellation and deadline behavior of the real interactive admission lane."""

import asyncio
from threading import Event, Lock

from psycopg_pool import PoolTimeout, TooManyRequests

from book_builder.bounded_http import Capacity
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.http import InventoryBackend
from pilot_tests.test_policy_http import exchange, scope_for


def test_reply_after_a_completed_save_does_not_need_a_second_free_worker(monkeypatch):
    calls = []

    class Operations:
        def execute(self, token, request):
            calls.append(request.path)
            return 200, {"status": "applied"}

    app = InventoryBackend(Operations(), "127.0.0.1:18446")
    run = app._workers.run

    async def last_available_slot(operation):
        if calls:
            raise Capacity
        return await run(operation)

    monkeypatch.setattr(app._workers, "run", last_available_slot)
    edit = ServiceRequest(
        "POST",
        "/policy/classifications",
        b"{}",
        "application/json",
        CONTRACT,
        "",
        "11111111-1111-4111-8111-111111111111",
    )
    try:
        assert asyncio.run(exchange(app, scope_for(edit, "employee"), edit.body)) == (200, {"status": "applied"})
        assert calls == [edit.path]
    finally:
        app.close()


def test_sign_in_busy_is_only_pre_dispatch_and_interactive_reads_still_run():
    release = Event()
    started = Event()
    tokens = set()
    lock = Lock()

    class Operations:
        def execute(self, token, request):
            if request.path != "/auth/sign-in":
                return 200, {}
            if token == "already-admitted":
                raise Capacity
            if token == "rate-limited":
                return 429, {"error": "try_later"}
            with lock:
                tokens.add(token)
                if len(tokens) == 2:
                    started.set()
            assert release.wait(5)
            return 200, {}

    app = InventoryBackend(Operations(), "127.0.0.1:18446")
    sign_in = ServiceRequest("POST", "/auth/sign-in", b"{}", "application/json", CONTRACT, "", "")
    read = ServiceRequest("GET", "/events/poll", b"", "", CONTRACT, "", "")

    async def submit(token):
        return await exchange(app, scope_for(sign_in, token), sign_in.body)

    async def exercise():
        running = [asyncio.create_task(submit(token)) for token in ("first", "second")]
        try:
            assert await asyncio.to_thread(started.wait, 2)
            assert await submit("not-checked") == (503, {"error": "sign_in_busy"})
            assert await exchange(app, scope_for(read, "active-employee")) == (200, {})
        finally:
            release.set()
            await asyncio.gather(*running)
        assert tokens == {"first", "second"}
        assert await submit("already-admitted") == (503, {"error": "capacity"})
        assert await submit("rate-limited") == (429, {"error": "try_later"})

    try:
        asyncio.run(exercise())
    finally:
        release.set()
        app.close()


def test_database_wait_limit_reports_capacity():
    app = InventoryBackend(None, "127.0.0.1:18446")
    try:
        assert app.failure(PoolTimeout()) == (503, "capacity")
        assert app.failure(TooManyRequests()) == (503, "capacity")
    finally:
        app.close()


def test_queue_is_bounded_and_expired_or_cancelled_requests_do_not_execute(caplog):
    full = Event()
    release = Event()
    lock = Lock()
    executed = []

    class BlockingOperations:
        def execute(self, token, request):
            with lock:
                executed.append(token)
                if len(executed) == 5:
                    full.set()
            assert release.wait(5)
            return 200, {}

    app = InventoryBackend(BlockingOperations(), "127.0.0.1:18446")
    request = ServiceRequest("GET", "/events/poll", b"", "", CONTRACT, "0", "")

    async def get(token):
        return await exchange(app, scope_for(request, token))

    async def exercise():
        active = [asyncio.create_task(get(f"running-{i}")) for i in range(5)]
        try:
            assert await asyncio.to_thread(full.wait, 2)
            waiting = [asyncio.create_task(get(f"waiting-{i}")) for i in range(25)]
            await asyncio.sleep(0)
            assert app._waiting == 25
            assert await get("overflow") == (503, {"error": "capacity"})
            waiting[0].cancel()
            await asyncio.gather(waiting[0], return_exceptions=True)
            assert app._waiting == 24
            assert all(result == (503, {"error": "capacity"}) for result in await asyncio.gather(*waiting[1:]))
            assert app._waiting == 0
        finally:
            release.set()
            await asyncio.gather(*active)
        assert set(executed) == {f"running-{i}" for i in range(5)}
        assert await get("next") == (200, {})

    try:
        asyncio.run(exercise())
        for reason in ("short_queue_full", "short_queue_timeout"):
            assert any(
                f"lane=short reason={reason} queue_ms=" in line and "processing_ms=0" in line
                for line in caplog.messages
            )
    finally:
        release.set()
        app.close()

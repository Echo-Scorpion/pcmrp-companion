"""Exercise the actual ASGI boundary with signed requests and real PostgreSQL."""

import asyncio
import json
import time
from threading import Barrier, Event
from uuid import uuid4

import pytest

from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.http import PolicyBackend
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from pilot_tests.test_service_admission import signed_request, signing_key  # noqa: F401


def scope_for(request, token):
    headers = [
        (b"host", b"127.0.0.1:18446"),
        (b"x-pcmrp-contract", request.contract.encode()),
        (b"authorization", ("Bearer " + token).encode()),
    ]
    if request.method == "POST":
        headers += [
            (b"content-length", str(len(request.body)).encode()),
            (b"content-type", request.content_type.encode()),
            (b"x-pcmrp-command-id", request.command_id.encode()),
        ]
    if request.cursor:
        headers += [(b"last-event-id", request.cursor.encode())]
    return {
        "type": "http",
        "method": request.method,
        "raw_path": request.path.encode(),
        "query_string": b"",
        "scheme": "https",
        "client": ("127.0.0.1", 12345),
        "headers": headers,
    }


async def exchange(app, scope, body=b""):
    incoming = asyncio.Queue()
    await incoming.put({"type": "http.request", "body": body})
    sent = []

    async def send(message):
        sent.append(message)

    await app(scope, incoming.get, send)
    return sent[0]["status"], json.loads(b"".join(message.get("body", b"") for message in sent[1:]))


def test_http_rejects_untrusted_inputs_and_dispatches_only_signed_policy(policy_instance, signing_key):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    app = PolicyBackend(PolicyOperations(admission, PolicyService(policy_instance)), "127.0.0.1:18446")
    request = BoundRequest(
        "POST", "/policy", b'{"expected_revision":"1","days":16}', "application/json", "pilot-v1", "", str(uuid4())
    )
    token = signed_request(signing_key, admission, request)

    async def exercise():
        scope = scope_for(request, token)
        anonymous = {**scope, "headers": [(k, v) for k, v in scope["headers"] if k != b"authorization"]}
        assert await exchange(app, anonymous, request.body) == (401, {"error": "unauthorized"})
        forged = {**scope, "headers": [*scope["headers"], (b"x-user-role", b"Administrator")]}
        assert await exchange(app, forged, request.body) == (400, {"error": "invalid"})
        old = {**scope, "headers": [(k, b"pilot-v0" if k == b"x-pcmrp-contract" else v) for k, v in scope["headers"]]}
        assert await exchange(app, old, request.body) == (426, {"error": "incompatible_contract"})
        status, result = await exchange(app, scope, request.body)
        assert status == 200 and result["policy"]["days"] == 16
        assert await exchange(app, scope, request.body) == (401, {"error": "unauthorized"})

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_two_streams_observe_a_concurrent_edit_and_revocation(policy_instance, signing_key, instance_owner):  # noqa: F811
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    app = PolicyBackend(PolicyOperations(admission, PolicyService(policy_instance)), "127.0.0.1:18446")

    async def exercise():
        tasks, queues, notices = [], [], []
        try:
            for _ in range(2):
                incoming, outgoing = asyncio.Queue(), asyncio.Queue()
                await incoming.put({"type": "http.request", "body": b""})
                request = BoundRequest("GET", "/events", b"", "", "pilot-v1", "")
                token = signed_request(signing_key, admission, request)
                tasks.append(asyncio.create_task(app(scope_for(request, token), incoming.get, outgoing.put)))
                queues.append(incoming)
                notices.append(outgoing)
                assert (await asyncio.wait_for(outgoing.get(), 2))["status"] == 200
                first = (await asyncio.wait_for(outgoing.get(), 2))["body"]
                assert b"event: resync\n" in first and b'"revision":"1"' in first
            token = signed_request(signing_key, admission, request)
            assert await exchange(app, scope_for(request, token)) == (503, {"error": "capacity"})
            change = BoundRequest(
                "POST",
                "/policy",
                b'{"expected_revision":"1","days":16}',
                "application/json",
                "pilot-v2",
                "",
                str(uuid4()),
            )
            started = time.monotonic()
            status, result = await exchange(
                app, scope_for(change, signed_request(signing_key, admission, change)), change.body
            )
            assert status == 200 and result["policy"]["revision"] == "2"
            for outgoing in notices:
                while True:
                    body = (await asyncio.wait_for(outgoing.get(), 2))["body"]
                    if b"event: policy_changed\n" in body:
                        assert b"id: 1\n" in body and b'"revision":"2"' in body
                        break
            assert time.monotonic() - started < 2
            instance_owner.execute("UPDATE pilot.principals SET enabled = false")
            await asyncio.wait_for(asyncio.gather(*tasks), 2)
            for outgoing in notices:
                remaining = []
                while not outgoing.empty():
                    remaining.append(outgoing.get_nowait())
                assert remaining[-1] == {"type": "http.response.body", "body": b""}
        finally:
            for incoming in queues:
                await incoming.put({"type": "http.disconnect"})
            await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), 2)

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_stream_replays_committed_ids_and_missing_history_resyncs(policy_instance, signing_key, instance_owner):  # noqa: F811
    service = PolicyService(policy_instance)
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    service.change(actor, ChangeDefault(uuid4(), 1, 16))
    service.change(actor, ChangeDefault(uuid4(), 2, 17))
    admission = PilotAdmission(signing_key.public_key(), policy_instance)
    app = PolicyBackend(PolicyOperations(admission, service), "127.0.0.1:18446")

    async def read_frames(count):
        incoming, outgoing = asyncio.Queue(), asyncio.Queue()
        await incoming.put({"type": "http.request", "body": b""})
        request = BoundRequest("GET", "/events", b"", "", "pilot-v2", "0")
        task = asyncio.create_task(
            app(scope_for(request, signed_request(signing_key, admission, request)), incoming.get, outgoing.put)
        )
        try:
            assert (await asyncio.wait_for(outgoing.get(), 2))["status"] == 200
            return [(await asyncio.wait_for(outgoing.get(), 2))["body"] for _ in range(count)]
        finally:
            await incoming.put({"type": "http.disconnect"})
            await asyncio.wait_for(task, 2)

    try:
        frames = asyncio.run(read_frames(2))
        assert [body.splitlines()[0] for body in frames] == [b"id: 1", b"id: 2"]
        assert all(b"event: policy_changed\n" in body for body in frames)
        instance_owner.execute("DELETE FROM pilot.events WHERE cursor = 1")
        [frame] = asyncio.run(read_frames(1))
        assert frame.startswith(b"id: 2\nevent: resync\n") and b'"days":17' in frame
    finally:
        app.close()


def test_cancelled_waiters_do_not_release_running_database_work():
    from book_builder.bounded_http import Capacity, Workers

    workers = Workers()
    ready, release = Barrier(5), Event()

    def blocked():
        ready.wait(timeout=5)
        assert release.wait(timeout=5)

    async def exercise():
        tasks = [asyncio.create_task(workers.run(blocked)) for _ in range(4)]
        try:
            await asyncio.to_thread(ready.wait, timeout=5)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            with pytest.raises(Capacity):
                await workers.run(lambda: None)
        finally:
            release.set()
            await asyncio.gather(*tasks, return_exceptions=True)

    try:
        asyncio.run(exercise())
    finally:
        release.set()
        workers.close()


@pytest.mark.parametrize("surface", ["pilot", "report-content"])
def test_api_shutdown_deadline_preserves_held_native_work(monkeypatch, surface):
    """The ASGI owner can time out without blocking its loop or freeing a job."""
    from types import SimpleNamespace

    from book_builder import bounded_http as http

    entered, release = Event(), Event()

    def execute(*_):
        entered.set()
        assert release.wait(timeout=5)
        return 200, {"finished": True}

    # A held domain-operation seam stands in for blocked DB or file work;
    # neither the worker implementation nor its ownership state is mocked.
    if surface == "report-content":
        from book_builder.service.admission import ServiceRequest
        from book_builder.service.http import InventoryBackend

        app = InventoryBackend(SimpleNamespace(execute=execute), "127.0.0.1:18446")
        request = ServiceRequest("POST", "/reports/pdf-content", b"{}", "application/json", "companion-v1", "", "")
    else:
        app = PolicyBackend(SimpleNamespace(execute=execute), "127.0.0.1:18446")
        request = BoundRequest("GET", "/policy", b"", "", "pilot-v2", "")
    monkeypatch.setattr(http, "SHUTDOWN_SECONDS", 0.1)

    async def exercise():
        task = asyncio.create_task(exchange(app, scope_for(request, "synthetic-test"), request.body))
        try:
            async with asyncio.timeout(2):
                while not entered.is_set():
                    await asyncio.sleep(0.01)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(app.finish(), timeout=1)
            assert not release.is_set()
            assert await exchange(app, scope_for(request, "another-test"), request.body) == (503, {"error": "capacity"})
            release.set()
            await asyncio.wait_for(app.finish(), timeout=1)
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)

    try:
        asyncio.run(exercise())
    finally:
        release.set()
        app.close()

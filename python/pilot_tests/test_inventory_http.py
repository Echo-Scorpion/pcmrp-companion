"""Finite real Inventory HTTPS/SSE boundary; disposable PostgreSQL only."""

import asyncio
import json
from uuid import uuid4

import pytest

from book_builder.service.admission import CONTRACT, MAX_BODY_BYTES, ServiceRequest
from book_builder.service.http import InventoryBackend
from pilot_tests.test_inventory_admission import admitted, sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401


def request(path="/inventory/query", body=b"{}", *, cursor="", command_id=""):
    return ServiceRequest(
        "POST" if body else "GET", path, body, "application/json" if body else "", CONTRACT, cursor, command_id
    )


def test_full_planning_queue_keeps_two_places_for_other_employees_and_returns_cancelled_places():
    async def exercise():
        app = InventoryBackend(None, "127.0.0.1:18446")
        now = asyncio.get_running_loop().time
        pending = []

        async def wait(planning):
            reason = await app._admit_short(planning, now())
            if reason is None:
                app._short_slots.release()
                if planning:
                    app._planning_slots.release()
            return reason

        try:
            async with asyncio.timeout(0.5):
                for _ in range(4):
                    assert await app._admit_short(True, now()) is None
            pending.extend(asyncio.create_task(wait(True)) for _ in range(23))
            await asyncio.sleep(0)
            assert (app._planning_waiting, app._waiting) == (23, 23)
            assert await wait(True) == "short_queue_full"
            assert await app._admit_short(False, now()) is None
            pending.extend(asyncio.create_task(wait(False)) for _ in range(2))
            await asyncio.sleep(0)
            assert app._waiting == 25
            assert await wait(False) == "short_queue_full"
            pending[0].cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending[0]
            assert (app._planning_waiting, app._waiting) == (22, 24)
            pending.append(asyncio.create_task(wait(True)))
            await asyncio.sleep(0)
            assert (app._planning_waiting, app._waiting) == (23, 25)
            for _ in range(4):
                app._planning_slots.release()
                app._short_slots.release()
            app._short_slots.release()
            assert await asyncio.gather(*pending[1:]) == [None] * 25
            assert (app._planning_waiting, app._waiting) == (0, 0)
        finally:
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            app.close()

    asyncio.run(exercise())


def test_planning_permit_returns_if_second_wait_is_cancelled_or_expires():
    async def exercise():
        app = InventoryBackend(None, "127.0.0.1:18446")
        now = asyncio.get_running_loop().time
        try:
            for _ in range(5):
                assert await app._admit_short(False, now()) is None
            blocked = asyncio.create_task(app._admit_short(True, now()))
            await asyncio.sleep(0)
            assert app._planning_waiting == 1
            blocked.cancel()
            with pytest.raises(asyncio.CancelledError):
                await blocked
            async with asyncio.timeout(0.5):
                assert await app._admit_short(True, now() - 1.49) == "short_queue_timeout"
            assert (app._planning_waiting, app._waiting) == (0, 0)
            for _ in range(5):
                app._short_slots.release()
            async with asyncio.timeout(0.5):
                for _ in range(4):
                    assert await app._admit_short(True, now()) is None
                assert await app._admit_short(False, now()) is None
        finally:
            app.close()

    asyncio.run(exercise())


def test_http_inventory_contract_framing_replay_and_errors(operations, signing_key, policies):  # noqa: F811
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def exercise():
        value = request(body=b'{"search":"COMP"}')
        scope = scope_for(value, sign(signing_key, operations.admission, value))
        bad_scopes = [
            {**scope, "client": ("10.0.0.1", 12)},
            {**scope, "scheme": "http"},
            {**scope, "headers": scope["headers"] + [(b"x-user-sid", ADMIN.sid.encode())]},
            {**scope, "headers": scope["headers"] + [(b"Content-Length", str(len(value.body)).encode())]},
            {**scope, "query_string": b"actor=Administrator"},
            {**scope, "raw_path": b"/inventory/%71uery"},
        ]
        for bad in bad_scopes:
            assert await exchange(app, bad, value.body) == (400, {"error": "invalid"})
        anonymous = {**scope, "headers": [(k, v) for k, v in scope["headers"] if k != b"authorization"]}
        assert await exchange(app, anonymous, value.body) == (401, {"error": "unauthorized"})
        obsolete = {
            **scope,
            "headers": [(k, b"pilot-v2" if k == b"x-pcmrp-contract" else v) for k, v in scope["headers"]],
        }
        assert await exchange(app, obsolete, value.body) == (426, {"error": "incompatible_contract"})
        status, response = await exchange(app, scope, value.body)
        assert status == 200 and response["result"]["items"][0]["to_make"] == 7
        assert await exchange(app, scope, value.body) == (401, {"error": "unauthorized"})
        for body, expected in [(b'{"limit":true}', 400), (b" " * (MAX_BODY_BYTES + 1), 400)]:
            invalid = request(body=body)
            assert (await exchange(app, scope_for(invalid, sign(signing_key, operations.admission, invalid)), body))[
                0
            ] == expected
        missing = request("/inventory/detail", b'{"part_number":"MISSING"}')
        assert await exchange(
            app, scope_for(missing, sign(signing_key, operations.admission, missing)), missing.body
        ) == (404, {"error": "not_found"})
        policies[3].execute("UPDATE companion_service.principals SET enabled=false")
        assert await exchange(app, scope_for(value, sign(signing_key, operations.admission, value)), value.body) == (
            403,
            {"error": "forbidden"},
        )

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_one_held_calculation_does_not_block_another_employees_access_events_or_bom(
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    monkeypatch,
):
    from threading import Event

    from book_builder.service.inventory_view import InventoryView

    app = InventoryBackend(operations, "127.0.0.1:18446")
    entered, release = Event(), Event()
    calls = []
    original = InventoryView.reconfigure

    def held(view, values):
        calls.append(values)
        entered.set()
        assert release.wait(12)
        return original(view, values)

    async def ask(value, sid=ADMIN.sid):
        assertion = sign(signing_key, operations.admission, value, changes={"sub": sid})
        return await exchange(app, scope_for(value, assertion), value.body)

    async def exercise():
        query = request(body=b'{"search":"COMP"}')
        code, earlier = await ask(query)
        assert code == 200
        body = {
            "expected_context": context(operations),
            "expected_revision": earlier["policy_revision"],
            "parts": [{"part_number": "COMP", "ticket_type": "FAB"}],
        }
        mutation = request("/policy/classifications", json.dumps(body).encode(), command_id=str(uuid4()))
        code, accepted = await ask(mutation)
        assert code == 200 and accepted["status"] == "applied"
        monkeypatch.setattr(InventoryView, "reconfigure", held)
        readers = [asyncio.create_task(ask(query)) for _ in range(5)]
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            assert app._active["short"] == 4 and app._waiting == 1
            for value in (
                request("/users/access"),
                request("/events/poll", b"", cursor=earlier["cursor"]),
                request("/engineering/bom/open", b'{"parent_part_number":"UTLN-TEST"}'),
            ):
                status, response = await ask(value, OPERATOR.sid)
                assert status == 200
                assert response["context"]["actor_sid"] == OPERATOR.sid
            assert not any(task.done() for task in readers)
            assert await ask(mutation) == (200, accepted)
        finally:
            release.set()
            results = await asyncio.gather(*readers)
        assert len(calls) == 1
        for code, page in results:
            assert code == 200 and page["policy_revision"] == accepted["policy_revision"]
            assert page["generation_id"] == earlier["generation_id"]
            row = page["result"]["items"][0]
            assert row["to_make"] == 7 and row["parttype"] == "FAB"
        assert not any(app._active.values()) and not app._waiting

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_event_poll_checks_current_access_and_resumes_from_delivered_cursor(operations, signing_key, policies):  # noqa: F811
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def poll(cursor=""):
        value = request("/events/poll", b"", cursor=cursor)
        token = sign(signing_key, operations.admission, value, changes={"sub": OPERATOR.sid})
        return await exchange(app, scope_for(value, token))

    async def exercise():
        status, baseline = await poll()
        assert status == 200 and baseline["resync"] and baseline["context"]["actor_sid"] == OPERATOR.sid
        status, missed = await poll("0")
        assert status == 200 and not missed["resync"]
        assert [e["kind"] for e in missed["events"]] == ["source_published"]
        assert missed["next_cursor"] == missed["events"][0]["cursor"] == baseline["cursor"]
        status, idle = await poll(missed["next_cursor"])
        assert status == 200 and not idle["resync"] and not idle["events"]
        assert not any(app._active.values())
        policies[3].execute("DELETE FROM companion_service.events")
        assert (await poll("0"))[1]["resync"]
        policies[3].execute("UPDATE companion_service.principals SET enabled=false")
        assert await poll(idle["next_cursor"]) == (403, {"error": "forbidden"})

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_two_live_streams_receive_policy_and_source_changes_then_revocation(operations, signing_key, policies):  # noqa: F811
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def exercise():
        tasks, queues, outgoing = [], [], []

        async def notice(queue, kind):
            while True:
                message = await asyncio.wait_for(queue.get(), 5)
                if (b"event: " + kind + b"\n") in message.get("body", b""):
                    return message["body"]

        try:
            for _ in range(2):
                incoming, output = asyncio.Queue(), asyncio.Queue()
                await incoming.put({"type": "http.request", "body": b""})
                value = request("/events", b"")
                token = sign(signing_key, operations.admission, value, changes={"sub": OPERATOR.sid})
                tasks.append(asyncio.create_task(app(scope_for(value, token), incoming.get, output.put)))
                queues.append(incoming)
                outgoing.append(output)
                assert (await asyncio.wait_for(output.get(), 5))["status"] == 200
                assert b'"policy_revision":"1"' in await notice(output, b"resync")
            value = request("/events", b"")
            assert await exchange(app, scope_for(value, sign(signing_key, operations.admission, value))) == (
                503,
                {"error": "capacity"},
            )
            value = request(body=b'{"search":"COMP"}')
            assert (await exchange(app, scope_for(value, sign(signing_key, operations.admission, value)), value.body))[
                0
            ] == 200
            body = json.dumps(
                {"expected_context": context(operations), "expected_revision": "1", "name": "FAB", "days": 7}
            ).encode()
            value = request("/policy/type-default", body, command_id=str(uuid4()))
            assert (await exchange(app, scope_for(value, sign(signing_key, operations.admission, value)), body))[
                0
            ] == 200
            for queue in outgoing:
                assert b'"policy_revision":"2"' in await notice(queue, b"policy_changed")
            _, sources, root, owner = policies
            current = sources.current().generation.generation_id
            retained = await asyncio.to_thread(generation, root, stock=5)
            await asyncio.to_thread(sources.publish, retained, expected_generation=current)
            for queue in outgoing:
                assert retained.generation_id.encode() in await notice(queue, b"source_published")
            owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
            await asyncio.wait_for(asyncio.gather(*tasks), 5)
            for queue in outgoing:
                remaining = []
                while not queue.empty():
                    remaining.append(queue.get_nowait())
                assert remaining[-1] == {"type": "http.response.body", "body": b""}
        finally:
            for queue in queues:
                await queue.put({"type": "http.disconnect"})
            await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), 5)

    try:
        asyncio.run(exercise())
    finally:
        app.close()


def test_stream_reconnect_missing_history_and_disconnect_release_lane(operations, signing_key, policies):  # noqa: F811
    app = InventoryBackend(operations, "127.0.0.1:18446")

    async def first_frame(cursor):
        incoming, outgoing = asyncio.Queue(), asyncio.Queue()
        await incoming.put({"type": "http.request", "body": b""})
        value = request("/events", b"", cursor=cursor)
        task = asyncio.create_task(
            app(scope_for(value, sign(signing_key, operations.admission, value)), incoming.get, outgoing.put)
        )
        try:
            assert (await asyncio.wait_for(outgoing.get(), 5))["status"] == 200
            return (await asyncio.wait_for(outgoing.get(), 5))["body"]
        finally:
            await incoming.put({"type": "http.disconnect"})
            await asyncio.wait_for(task, 5)

    async def exercise():
        assert b"event: source_published\n" in await first_frame("0")
        policies[3].execute("DELETE FROM companion_service.events")
        frame = await first_frame("0")
        assert b"event: resync\n" in frame and b"id: 1\n" in frame
        assert await first_frame("1") == b": heartbeat\n\n"
        assert all(count == 0 for count in app._active.values())

    try:
        asyncio.run(exercise())
    finally:
        app.close()


@pytest.mark.parametrize("failure", ["missing_manifest", "denied_snapshot"])
@pytest.mark.parametrize("path", ["/inventory/query", "/policy/part-types/update", "/policy/part-types/delete"])
def test_unavailable_retained_artifact_returns_typed_error_without_fallback(
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
    failure,
    path,  # noqa: F811
):  # noqa: F811
    from pathlib import Path

    # First warm the predecessor; the failed new selection must not use it.
    _, sources, root, _ = policies
    from book_builder.service.inventory import InventoryQuery

    prior = operations.inventory.query(ADMIN, InventoryQuery())
    retained = generation(root, stock=5)
    sources.publish(retained, expected_generation=prior["generation_id"])
    if failure == "missing_manifest":
        manifest = retained.directory / "generation.json"
        manifest.rename(manifest.with_name("generation.unavailable"))
    else:
        original = Path.open

        def denied(path, *args, **kwargs):
            if path == retained.directory / "snapshot.db":
                raise PermissionError("Synthetic artifact access failure")
            return original(path, *args, **kwargs)

        monkeypatch.setattr(Path, "open", denied)
    app = InventoryBackend(operations, "127.0.0.1:18446")
    body = {"expected_context": context(operations), "expected_revision": "1", "name": "CNC Plasma"}
    if path.endswith("update"):
        body["changes"] = {"new_name": "LASER"}
    value = (
        request() if path == "/inventory/query" else request(path, json.dumps(body).encode(), command_id=str(uuid4()))
    )
    try:
        response = asyncio.run(
            exchange(app, scope_for(value, sign(signing_key, operations.admission, value)), value.body)
        )
        assert response == (503, {"error": "unavailable"})
    finally:
        app.close()

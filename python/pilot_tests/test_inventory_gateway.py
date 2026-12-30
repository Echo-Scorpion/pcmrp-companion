"""Real Framework service assertions and HTTPS reach the retained Inventory API."""

import asyncio
import base64
import json
import runpy
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
from book_builder.bridge_runtime import loopback_https
from book_builder.service.admission import BOOTSTRAP_ROUTES, CONTRACT, READ_ROUTES, WRITE_ROUTES, ServiceRequest
from book_builder.service.http import InventoryBackend
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def request(path, body=None, *, command="", cursor=""):
    return ServiceRequest(
        "GET" if body is None else "POST",
        path,
        b"" if body is None else body,
        "" if body is None else "application/json",
        CONTRACT,
        cursor,
        command,
    )


# Each route starts a real Windows signer with its own five-second deadline.
@pytest.mark.timeout(120, func_only=True)
def test_framework_service_signatures_bind_all_routes(operations, framework_signer):  # noqa: F811
    values = [request("/policy"), request("/events", cursor="9223372036854775807"), request("/events/poll", cursor="0")]
    values += [request(path, '{"text":"\u00c5 \u03a9 \u4e2d\u6587"}'.encode()) for path in sorted(READ_ROUTES)]
    values += [request(path, b"{}", command=str(uuid4())) for path in sorted(WRITE_ROUTES)]
    for value in values:
        subject = BOOTSTRAP_SUBJECT if value.path in BOOTSTRAP_ROUTES else ADMIN.sid
        result = framework_signer(value, operations.admission.audience, surface="service", sid=subject)
        assert result.returncode == 0, result.stderr
        token = result.stdout.strip()
        if value.body:
            with pytest.raises(Rejected):
                operations.admission.admit(token, replace(value, body=b'{"changed":true}'))
        with pytest.raises(Rejected):
            operations.admission.admit(token, replace(value, contract="pilot-v2"))
        if value.path in ("/auth/change-password", "/auth/sign-out"):
            # A Windows identity cannot replace the employee's active session.
            with pytest.raises(Rejected, match="assertion_identity"):
                operations.admission.admit(token, value)
            continue
        assert operations.admission.admit(token, value).sid == subject
        with pytest.raises(Rejected, match="assertion_replay"):
            operations.admission.admit(token, value)


@pytest.mark.parametrize(
    "change",
    [
        {"contract": "pilot-v2"},
        {"path": "/reports"},
        {"path": "/%69nventory/query"},
        {"path": "/inventory/query/"},
        {"method": "post"},
        {"cursor": "1"},
        {"command_id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"},
        {"content_type": "application/json; charset=utf-8"},
        {"body": ""},
        {"body": base64.b64encode(b"x" * (256 * 1024 + 1)).decode()},
    ],
)
def test_gateway_and_service_reject_ambiguous_reads(framework_signer, change):  # noqa: F811
    value = request("/inventory/query", b"{}")
    python_change = {key: base64.b64decode(item) if key == "body" else item for key, item in change.items()}
    with pytest.raises(Rejected):
        replace(value, **python_change).validate()
    result = framework_signer(value, "urn:pcmrp:companion:" + uuid4().hex, surface="service", **change)
    assert result.returncode == 1 and not result.stdout


def test_service_signer_requires_companion_audience(framework_signer):  # noqa: F811
    result = framework_signer(request("/policy"), "urn:pcmrp:policy:" + uuid4().hex, surface="service")
    assert result.returncode == 1 and not result.stdout


def tls(root):
    helper = Path(__file__).resolve().parents[2] / "scripts/probes/service-bridge/tls_identity.py"
    runpy.run_path(str(helper))["write_tls_identity"](root)


def test_framework_https_delivers_inventory_edit_and_conflict(operations, framework_signer, tmp_path):  # noqa: F811
    tls(tmp_path)
    applications = []

    def create(authority):
        app = InventoryBackend(operations, authority)
        applications.append(app)
        return app

    async def exercise():
        try:
            async with loopback_https(create, tmp_path, 0) as listener:

                async def send(value):
                    result = await asyncio.to_thread(
                        framework_signer,
                        value,
                        operations.admission.audience,
                        surface="service",
                        binary=True,
                        endpoint=listener.endpoint,
                        certificate_sha256=listener.certificate_sha256,
                    )
                    assert result.returncode == 0, result.stderr.decode()
                    head, _, body = result.stdout.partition(b"\n")
                    return json.loads(head), json.loads(body)

                head, body = await send(request("/inventory/query", b'{"search":"COMP"}'))
                assert head["status"] == 200 and body["result"]["items"][0]["to_make"] == 7
                command = json.dumps(
                    {
                        "expected_context": context(operations),
                        "expected_revision": "1",
                        "part_number": "COMP",
                        "days": 2.5,
                    }
                ).encode()
                head, body = await send(request("/policy/part-lead", command, command=str(uuid4())))
                assert head["status"] == 200 and body["policy_revision"] == "2"
                head, body = await send(request("/policy/part-lead", command, command=str(uuid4())))
                assert head["status"] == 409 and body["status"] == "stale_revision"
        finally:
            for app in applications:
                await app.finish()

    asyncio.run(exercise())


def test_service_events_deliver_new_commit_while_lookup_remains_available(
    operations,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
):
    tls(tmp_path)
    applications = []

    def create(authority):
        app = InventoryBackend(operations, authority)
        applications.append(app)
        return app

    async def exercise():
        try:
            async with loopback_https(create, tmp_path, 0) as listener:
                enrollment = {"endpoint": listener.endpoint, "certificate_sha256": listener.certificate_sha256}
                stream = framework_signer(
                    request("/events", cursor="0"),
                    operations.admission.audience,
                    surface="service",
                    binary=True,
                    launch=True,
                    **enrollment,
                )
                try:

                    async def line():
                        return await asyncio.wait_for(asyncio.to_thread(stream.stdout.readline), 3)

                    async def frame():
                        content = b""
                        for _ in range(8):
                            value = await line()
                            assert value, "Service stream ended unexpectedly"
                            content += value
                            if value in (b"\n", b"\r\n"):
                                return content
                        pytest.fail("Service event frame exceeded its fixture bound")

                    assert json.loads(await line())["contentType"] == "text/event-stream"
                    assert b"event: source_published" in await frame()
                    lookup = await asyncio.to_thread(
                        framework_signer,
                        request("/inventory/query", b'{"search":"COMP"}'),
                        operations.admission.audience,
                        surface="service",
                        binary=True,
                        **enrollment,
                    )
                    assert (
                        lookup.returncode == 0 and json.loads(lookup.stdout.partition(b"\n")[2])["result"]["total"] == 1
                    )
                    payload = json.dumps(
                        {
                            "expected_context": context(operations),
                            "expected_revision": "1",
                            "part_number": "COMP",
                            "days": 2.5,
                        }
                    ).encode()
                    changed = await asyncio.to_thread(
                        framework_signer,
                        request("/policy/part-lead", payload, command=str(uuid4())),
                        operations.admission.audience,
                        surface="service",
                        binary=True,
                        **enrollment,
                    )
                    assert changed.returncode == 0, changed.stderr.decode()
                    head, _, body = changed.stdout.partition(b"\n")
                    assert json.loads(head)["status"] == 200
                    assert json.loads(body)["policy_revision"] == "2"
                    # Heartbeats can accumulate while fresh signer processes
                    # start. Bound delivery by time, not queued frame count.
                    deadline = asyncio.get_running_loop().time() + 3
                    for _ in range(128):
                        remaining = deadline - asyncio.get_running_loop().time()
                        assert remaining > 0, "Committed policy delivery timed out"
                        event = await asyncio.wait_for(frame(), remaining)
                        if b"event: policy_changed" in event:
                            data = next(row[6:] for row in event.splitlines() if row.startswith(b"data: "))
                            assert json.loads(data)["policy_revision"] == "2"
                            break
                    else:
                        pytest.fail("Committed policy was not delivered incrementally")
                finally:
                    if stream.poll() is None:
                        stream.kill()  # Exact fixture process handle; no process search.
                    await asyncio.to_thread(stream.wait, timeout=5)
                    stream.stdout.close()
                    stream.stderr.close()
        finally:
            for app in applications:
                await app.finish()

    asyncio.run(exercise())


@pytest.mark.timeout(90, func_only=True)
def test_two_service_streams_complete_and_renew_before_gateway_deadline(
    operations,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
):
    """Use the real 30-second Framework bound, not a shortened mock deadline."""
    tls(tmp_path)
    applications = []

    def create(authority):
        app = InventoryBackend(operations, authority)
        applications.append(app)
        return app

    async def exercise():
        try:
            async with loopback_https(create, tmp_path, 0) as listener:
                enrollment = {"endpoint": listener.endpoint, "certificate_sha256": listener.certificate_sha256}
                # A second lease checks that both stream permits were returned.
                for _ in range(2):
                    streams = []
                    try:
                        for _ in range(2):
                            streams.append(
                                framework_signer(
                                    request("/events", cursor="0"),
                                    operations.admission.audience,
                                    surface="service",
                                    binary=True,
                                    launch=True,
                                    **enrollment,
                                )
                            )
                        responses = await asyncio.wait_for(
                            asyncio.gather(*(asyncio.to_thread(stream.communicate) for stream in streams)), 35
                        )
                        for stream, (output, error) in zip(streams, responses, strict=True):
                            assert stream.returncode == 0, (
                                "Normal stream renewal hit the gateway deadline instead of clean EOF: " + error.decode()
                            )
                            head, _, body = output.partition(b"\n")
                            assert json.loads(head)["status"] == 200
                            assert b"event: source_published" in body
                            assert body.count(b": heartbeat\n\n") >= 2
                        assert not any(applications[0]._active.values())
                    finally:
                        for stream in streams:
                            if stream.poll() is None:
                                stream.kill()  # Only the fixture process we created.
                            await asyncio.to_thread(stream.wait, timeout=5)
                            stream.stdout.close()
                            stream.stderr.close()
        finally:
            for app in applications:
                await app.finish()

    asyncio.run(exercise())


@pytest.mark.parametrize("case", ["large_json", "wrong_pin", "oversize", "unexpected_status"])
def test_service_transport_enforces_its_own_response_contract(framework_signer, tmp_path, case):  # noqa: F811
    tls(tmp_path)
    observed = []

    async def application(scope, receive, send):
        if scope["type"] == "lifespan":
            while True:
                message = await receive()
                await send({"type": message["type"] + ".complete"})
                if message["type"] == "lifespan.shutdown":
                    return
        observed.append(scope["raw_path"])
        body = b'{"data":"' + b"x" * 9000 + b'"}'
        headers = [(b"content-type", b"application/json")]
        if case == "oversize":
            headers.append((b"content-length", str(17 * 1024 * 1024 + 1).encode()))
        await send(
            {"type": "http.response.start", "status": 202 if case == "unexpected_status" else 200, "headers": headers}
        )
        # A rejected declared oversize is disconnected before the body is needed.
        if case == "oversize":
            while (await receive())["type"] != "http.disconnect":
                pass
        else:
            await send({"type": "http.response.body", "body": body})

    async def exercise():
        async with loopback_https(lambda _authority: application, tmp_path, 0) as listener:
            result = await asyncio.to_thread(
                framework_signer,
                request("/policy"),
                "urn:pcmrp:companion:" + uuid4().hex,
                surface="service",
                binary=True,
                endpoint=listener.endpoint,
                certificate_sha256="0" * 64 if case == "wrong_pin" else listener.certificate_sha256,
            )
            if case == "large_json":
                assert result.returncode == 0 and len(json.loads(result.stdout.partition(b"\n")[2])["data"]) == 9000
            else:
                assert result.returncode == 1 and not result.stdout
            assert observed == ([] if case == "wrong_pin" else [b"/policy"])

    asyncio.run(exercise())

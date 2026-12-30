"""Actual Framework HTTPS forwarding to the owned pilot ASGI/PostgreSQL stack."""

import asyncio
import json
import runpy
import time
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.bridge_runtime import loopback_https
from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.pilot.api import PolicyOperations
from book_builder.pilot.http import PolicyBackend
from book_builder.pilot.policy import PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_service_admission import signing_key  # noqa: F401


@asynccontextmanager
async def serving_policy(database, key, root, *, wrap=None, tls_options=None):
    # Reuse the proof's pure fixture certificate builder without importing its
    # differently named admission/runtime modules into this test process.
    helper = Path(__file__).resolve().parents[2] / "scripts/probes/service-bridge/tls_identity.py"
    runpy.run_path(str(helper))["write_tls_identity"](root, **(tls_options or {}))
    admission = PilotAdmission(key.public_key(), database)
    jobs = ReportJobs(database)
    applications = []

    def create(authority):
        app = PolicyBackend(PolicyOperations(admission, PolicyService(database), jobs), authority)
        applications.append(app)
        return wrap(app) if wrap else app

    try:
        async with loopback_https(create, root, 0) as listener:
            yield (
                admission,
                jobs,
                {
                    "endpoint": listener.endpoint,
                    "certificate_sha256": listener.certificate_sha256,
                },
            )
    finally:
        for app in applications:
            app.close()


def test_framework_forwards_policy_conflicts_reports_and_verified_pdf(
    policy_instance,
    signing_key,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
):
    async def exercise():
        async with serving_policy(policy_instance, signing_key, tmp_path) as (admission, jobs, enrollment):

            async def send(method, path, body=b"", command=""):
                request = BoundRequest(method, path, body, "application/json" if body else "", "pilot-v2", "", command)
                result = await asyncio.to_thread(
                    framework_signer, request, admission.audience, binary=True, **enrollment
                )
                assert result.returncode == 0, result.stderr.decode()
                if not result.stdout.startswith(b"{"):
                    pytest.fail("Expected forwarded HTTP metadata, not an assertion-only fixture result")
                head, _, content = result.stdout.partition(b"\n")
                return json.loads(head), content

            metadata, content = await send("GET", "/policy")
            assert metadata["status"] == 200
            assert json.loads(content)["policy"]["days"] == 15
            body = b'{"expected_revision":"1","days":16}'
            metadata, content = await send("POST", "/policy", body, str(uuid4()))
            assert metadata["status"] == 200 and json.loads(content)["policy"]["revision"] == "2"
            metadata, content = await send("POST", "/policy", body, str(uuid4()))
            assert metadata["status"] == 409 and json.loads(content)["status"] == "stale_revision"
            metadata, content = await send("POST", "/reports", b'{"policy_revision":"2"}', str(uuid4()))
            assert metadata["status"] == 202
            report_id = json.loads(content)["report"]["report_id"]
            with jobs.worker() as worker:
                attempt = worker.claim()
                artifact = render_report(attempt.capture)
                worker.complete(attempt, artifact)
            metadata, content = await send("GET", f"/reports/{report_id}/artifact")
            assert metadata["status"] == 200 and metadata["contentType"] == "application/pdf"
            assert content == artifact.content
            assert metadata["headers"] == {
                "Content-Length": str(artifact.size),
                "X-PCMRP-Artifact-Sha256": artifact.sha256,
                "X-PCMRP-Artifact-Pages": str(artifact.pages),
            }

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "failure", ["wrong_pin", "wrong_name", "expired", "usage", "redirect", "type", "cookie", "header", "oversize"]
)
def test_framework_rejects_wrong_peer_and_unexpected_responses(
    policy_instance,
    signing_key,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
    failure,
):
    observed = []

    def wrap(app):
        async def middleware(scope, receive, send):
            if scope["type"] == "lifespan":
                return await app(scope, receive, send)
            observed.append(scope["raw_path"])
            if failure in ("wrong_pin", "wrong_name", "expired", "usage"):
                return await app(scope, receive, send)
            headers = [(b"content-type", b"text/html" if failure == "type" else b"application/json")]
            if failure == "redirect":
                headers.append((b"location", b"https://example.invalid/never-follow"))
            if failure == "cookie":
                headers.append((b"set-cookie", b"unexpected=value"))
            if failure == "header":
                headers.append((b"x-user-role", b"Administrator"))
            await send(
                {"type": "http.response.start", "status": 302 if failure == "redirect" else 200, "headers": headers}
            )
            await send({"type": "http.response.body", "body": b"x" * (8193 if failure == "oversize" else 2)})

        return middleware

    async def exercise():
        options = (
            {"hostname": "wrong.invalid"}
            if failure == "wrong_name"
            else {"expired": True}
            if failure == "expired"
            else {"server_usage": False}
            if failure == "usage"
            else {}
        )
        async with serving_policy(policy_instance, signing_key, tmp_path, wrap=wrap, tls_options=options) as (
            admission,
            _,
            enrollment,
        ):
            if failure == "wrong_pin":
                enrollment["certificate_sha256"] = "0" * 64
            request = BoundRequest("GET", "/policy", b"", "", "pilot-v2", "")
            result = await asyncio.to_thread(framework_signer, request, admission.audience, binary=True, **enrollment)
            assert result.returncode == 1
            if failure != "oversize":
                assert not result.stdout
            else:
                assert len(result.stdout.partition(b"\n")[2]) <= 8192
            if failure in ("wrong_pin", "wrong_name", "expired", "usage"):
                assert observed == [], "TLS rejection must precede assertion forwarding"
            else:
                assert observed == [b"/policy"]

    asyncio.run(exercise())


@pytest.mark.parametrize("stage", ["headers", "body"])
def test_framework_bounds_silent_event_headers_and_idle_body(
    policy_instance,
    signing_key,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
    stage,
):
    def wrap(app):
        async def silent(scope, receive, send):
            if scope["type"] == "lifespan":
                return await app(scope, receive, send)
            if stage == "body":
                await send(
                    {"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/event-stream")]}
                )
                await send({"type": "http.response.body", "body": b": first\n\n", "more_body": True})
            while (await receive())["type"] != "http.disconnect":
                pass

        return silent

    async def exercise():
        async with serving_policy(policy_instance, signing_key, tmp_path, wrap=wrap) as (admission, _, enrollment):
            request = BoundRequest("GET", "/events", b"", "", "pilot-v2", "")
            began = time.monotonic()
            result = await asyncio.to_thread(framework_signer, request, admission.audience, binary=True, **enrollment)
            assert result.returncode == 1
            assert time.monotonic() - began < (10 if stage == "headers" else 5)
            if stage == "headers":
                assert not result.stdout
            else:
                metadata, _, body = result.stdout.partition(b"\n")
                assert json.loads(metadata)["contentType"] == "text/event-stream"
                assert body == b": first\n\n"

    asyncio.run(exercise())


@pytest.mark.parametrize("launch_delay", [0, 2.1])
def test_framework_stream_delivers_commit_while_independent_command_completes(
    policy_instance,
    signing_key,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
    record_property,
    launch_delay,
):
    observed = {}

    def wrap(app):
        async def measured(scope, receive, send):
            if scope["type"] != "http" or scope["method"] != "POST":
                return await app(scope, receive, send)
            observed["request"] = time.monotonic()

            async def response(message):
                if message["type"] == "http.response.start":
                    observed["response"] = time.monotonic()
                await send(message)

            await app(scope, receive, response)

        return measured

    async def exercise():
        async with serving_policy(policy_instance, signing_key, tmp_path, wrap=wrap) as (admission, _, enrollment):
            request = BoundRequest("GET", "/events", b"", "", "pilot-v2", "")
            stream = framework_signer(request, admission.audience, binary=True, launch=True, **enrollment)
            try:

                async def line():
                    return await asyncio.wait_for(asyncio.to_thread(stream.stdout.readline), timeout=3)

                metadata = json.loads(await line())
                assert metadata["status"] == 200 and metadata["contentType"] == "text/event-stream"

                async def frame():
                    value = b""
                    for _ in range(8):
                        part = await line()
                        assert part, "Owned stream ended before the commit frame"
                        value += part
                        if part in (b"\n", b"\r\n"):
                            return value
                    pytest.fail("Event frame exceeded its line bound")

                assert b"event: resync\n" in await frame()
                start = time.monotonic()
                change = BoundRequest(
                    "POST",
                    "/policy",
                    b'{"expected_revision":"1","days":16}',
                    "application/json",
                    "pilot-v2",
                    "",
                    str(uuid4()),
                )

                def launch_command():
                    # This fixture starts a process per request; the installed
                    # IIS bridge is already running when a change is committed.
                    time.sleep(launch_delay)
                    return framework_signer(change, admission.audience, binary=True, **enrollment)

                result = await asyncio.to_thread(launch_command)
                observed["command"] = time.monotonic()
                assert result.returncode == 0, result.stderr.decode()
                head, _, body = result.stdout.partition(b"\n")
                assert json.loads(head)["status"] == 200 and json.loads(body)["policy"]["revision"] == "2"
                for _ in range(8):
                    event = await frame()
                    if b"event: policy_changed\n" in event:
                        assert b"id: 1\n" in event and b'"revision":"2"' in event
                        break
                else:
                    pytest.fail("Committed change did not reach the owned stream")
                observed["event"] = time.monotonic()
                timings = {phase: round((instant - start) * 1000, 3) for phase, instant in observed.items()}
                record_property("timings_ms", json.dumps(timings, sort_keys=True))
                # Arrival precedes admission and commit, conservatively bounding
                # commit-to-client visibility without fixture process startup.
                assert 0 <= observed["event"] - observed["request"] < 2, timings
            finally:
                if stream.poll() is None:
                    stream.kill()
                await asyncio.to_thread(stream.wait, 3)
                stream.stdout.close()
                stream.stderr.close()

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "failure", ["missing_hash", "bad_hash", "repeated_hash", "bad_pages", "missing_length", "large_length"]
)
def test_framework_rejects_invalid_artifact_metadata_before_forwarding(
    policy_instance,
    signing_key,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
    failure,
):
    def wrap(app):
        async def middleware(scope, receive, send):
            if scope["type"] == "lifespan":
                return await app(scope, receive, send)
            headers = [(b"content-type", b"application/pdf")]
            if failure != "missing_length":
                headers.append((b"content-length", b"1048577" if failure == "large_length" else b"5"))
            if failure != "missing_hash":
                headers.append((b"x-pcmrp-artifact-sha256", b"NOT-A-HASH" if failure == "bad_hash" else b"a" * 64))
            if failure == "repeated_hash":
                headers.append((b"x-pcmrp-artifact-sha256", b"a" * 64))
            headers.append((b"x-pcmrp-artifact-pages", b"5" if failure == "bad_pages" else b"1"))
            await send({"type": "http.response.start", "status": 200, "headers": headers})
            # Keep the producer alive until TLS is closed, avoiding an unrelated
            # h11 length-mismatch failure in the large-length rejection vector.
            await send({"type": "http.response.body", "body": b"%PDF-", "more_body": True})
            while (await receive())["type"] != "http.disconnect":
                await asyncio.sleep(0)

        return middleware

    async def exercise():
        async with serving_policy(policy_instance, signing_key, tmp_path, wrap=wrap) as (admission, _, enrollment):
            request = BoundRequest("GET", f"/reports/{uuid4()}/artifact", b"", "", "pilot-v2", "")
            result = await asyncio.to_thread(framework_signer, request, admission.audience, binary=True, **enrollment)
            assert result.returncode == 1 and not result.stdout

    asyncio.run(exercise())

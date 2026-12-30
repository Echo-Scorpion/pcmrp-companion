"""Enrolled runtime readiness, real rendering, and owned shutdown boundaries."""

import asyncio
import json
import runpy
import sys
import time
from dataclasses import replace
from pathlib import Path
from threading import Event
from uuid import UUID, uuid4

import pytest
from cryptography.hazmat.primitives import serialization

from book_builder.bridge_runtime import BootPublication
from book_builder.pilot.admission import BoundRequest
from book_builder.pilot.policy import Actor
from book_builder.pilot.report_execution import ReportExecution
from book_builder.pilot.report_jobs import ReportBusy, ReportJobs
from book_builder.pilot.runtime import RuntimeConfig, serve
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_report_execution import report_host  # noqa: F401
from pilot_tests.test_service_admission import signing_key  # noqa: F401


@pytest.fixture
def runtime_config(policy_instance, report_host, signing_key, tmp_path):  # noqa: F811
    enrollment, runtime, reports = (tmp_path / name for name in ("enrollment", "runtime", "reports"))
    for path in (enrollment, runtime, reports):
        path.mkdir()
    helper = Path(__file__).resolve().parents[2] / "scripts/probes/service-bridge/tls_identity.py"
    runpy.run_path(str(helper))["write_tls_identity"](enrollment)
    (enrollment / "signer-public.pem").write_bytes(
        signing_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
    )
    execution = ReportExecution(report_host, Path(sys.executable), reports, source=True)
    return RuntimeConfig(policy_instance, enrollment, runtime, execution, uuid4(), port=0, lease_seconds=60)


async def ready(config, task):
    async with asyncio.timeout(10):
        while not (config.runtime / "ready.json").exists():
            if task.done():
                await task
                pytest.fail("Runtime ended before readiness")
            await asyncio.sleep(0.02)
    return json.loads((config.runtime / "ready.json").read_text())


async def stop(config, task):
    (config.runtime / "stop.request").write_text("stop", encoding="ascii")
    await asyncio.wait_for(task, timeout=8)
    assert not (config.runtime / "ready.json").exists()
    assert not (config.runtime / "audience.txt").exists()


async def send_signed(signer, publication, method, path, body=b"", command=""):
    result = await asyncio.to_thread(
        signer,
        BoundRequest(method, path, body, "application/json" if body else "", "pilot-v2", "", command),
        publication["audience"],
        binary=True,
        endpoint=publication["endpoint"],
        certificate_sha256=publication["certificate_sha256"],
    )
    assert result.returncode == 0, result.stderr.decode()
    head, _, content = result.stdout.partition(b"\n")
    return json.loads(head), content


def test_runtime_renders_report_with_enrolled_boot_and_retains_it_after_restart(
    runtime_config,
    framework_signer,  # noqa: F811
):
    async def exercise():
        config = runtime_config
        jobs = ReportJobs(config.database)
        actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
        task = asyncio.create_task(serve(config))
        try:
            publication = await ready(config, task)
            assert publication["boot_id"] == str(config.boot_id)
            assert publication["instance_id"] == str(config.database.instance_id)
            assert (config.runtime / "audience.txt").read_text() == publication["audience"]
            with pytest.raises(ReportBusy):
                with jobs.worker():
                    pytest.fail("Published service must own the sole Report lease")

            async def send(method, path, body=b"", command=""):
                return await send_signed(framework_signer, publication, method, path, body, command)

            head, content = await send("POST", "/reports", b'{"policy_revision":"1"}', str(uuid4()))
            assert head["status"] == 202
            report_id = json.loads(content)["report"]["report_id"]
            async with asyncio.timeout(15):
                while True:
                    head, content = await send("GET", f"/reports/{report_id}")
                    state = json.loads(content)["report"]["state"]
                    assert state in ("queued", "running", "completed")
                    if state == "completed":
                        break
                    await asyncio.sleep(0.1)
            head, original = await send("GET", f"/reports/{report_id}/artifact")
            assert head["status"] == 200 and original.startswith(b"%PDF")
            receipt = json.loads(next((config.runtime.parent / "reports").glob("*/*/process.json")).read_text())
            assert receipt["identity"]["bootId"] == str(config.boot_id)
            assert receipt["jobEmpty"] is True
            await stop(config, task)
            # Explicit preparation permits a new boot; it must not re-render
            # or relabel an already completed attempt.
            (config.runtime / "stop.request").unlink()
            config = replace(config, boot_id=uuid4())
            task = asyncio.create_task(serve(config))
            previous_audience = publication["audience"]
            publication = await ready(config, task)
            # The actual service binds the durable instance. Its persisted
            # assertion ledger prevents replay across boots (unlike the proof's
            # deliberately ephemeral audience/replay store).
            assert publication["audience"] == previous_audience
            assert publication["boot_id"] == str(config.boot_id)
            head, retained = await send("GET", f"/reports/{report_id}/artifact")
            assert retained == original
            assert [row["state"] for row in jobs.history(actor, UUID(report_id))] == ["queued", "running", "completed"]
        finally:
            await stop(config, task)
        with jobs.worker():
            pass  # Service returned only after its Report DB owner released.

    asyncio.run(exercise())


def test_two_streams_and_policy_requests_progress_while_report_render_is_held(
    runtime_config,
    framework_signer,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    entered, release = Event(), Event()
    execution = runtime_config.execution
    original_render = execution.render

    def held_render(attempt):
        entered.set()
        assert release.wait(timeout=15), "Test did not release the owned Report"
        return original_render(attempt)

    # Hold only this fixture's rendering seam. Admission, HTTPS forwarding,
    # database connections, stream delivery and final child rendering are real.
    monkeypatch.setattr(execution, "render", held_render)

    async def exercise():
        task = asyncio.create_task(serve(runtime_config))
        streams = []
        deliveries = []
        try:
            publication = await ready(runtime_config, task)

            async def send(method, path, body=b"", command=""):
                return await send_signed(framework_signer, publication, method, path, body, command)

            async def line(stream):
                return await asyncio.wait_for(asyncio.to_thread(stream.stdout.readline), timeout=3)

            async def frame(stream):
                value = b""
                for _ in range(8):
                    part = await line(stream)
                    assert part, "Owned stream ended before its frame"
                    value += part
                    if part in (b"\n", b"\r\n"):
                        return value
                pytest.fail("Event frame exceeded its line bound")

            for _ in range(2):
                stream = framework_signer(
                    BoundRequest("GET", "/events", b"", "", "pilot-v2", ""),
                    publication["audience"],
                    binary=True,
                    launch=True,
                    endpoint=publication["endpoint"],
                    certificate_sha256=publication["certificate_sha256"],
                )
                streams.append(stream)
                head = json.loads(await line(stream))
                assert head["status"] == 200 and head["contentType"] == "text/event-stream"
                assert b"event: resync\n" in await frame(stream)

            head, body = await send("POST", "/reports", b'{"policy_revision":"1"}', str(uuid4()))
            assert head["status"] == 202
            report_id = json.loads(body)["report"]["report_id"]
            assert await asyncio.to_thread(entered.wait, 3)
            head, body = await send("GET", f"/reports/{report_id}")
            assert head["status"] == 200 and json.loads(body)["report"]["state"] == "running"

            async def committed(stream):
                # Startup and earlier Report requests can queue heartbeats.
                # Preserve the two-second delivery budget without confusing
                # those already-buffered frames with the committed revision.
                for _ in range(128):
                    remaining = started + 2 - time.monotonic()
                    assert remaining > 0, "Committed revision delivery exceeded two seconds"
                    value = await asyncio.wait_for(frame(stream), remaining)
                    if b"event: policy_changed\n" in value:
                        assert b"id: 1\n" in value and b'"revision":"2"' in value
                        return time.monotonic() - started
                pytest.fail("Committed revision did not reach both streams")

            # Observe arrival while independent requests run. Waiting to read
            # until those requests finish measures fixture launch time too.
            started = time.monotonic()
            deliveries = [asyncio.create_task(committed(stream)) for stream in streams]
            head, body = await send("POST", "/policy", b'{"expected_revision":"1","days":16}', str(uuid4()))
            assert head["status"] == 200 and json.loads(body)["policy"]["revision"] == "2"
            reads = await asyncio.gather(send("GET", "/policy"), send("GET", f"/reports/{report_id}"))
            assert reads[0][0]["status"] == 200 and json.loads(reads[0][1])["policy"]["days"] == 16
            assert reads[1][0]["status"] == 200 and json.loads(reads[1][1])["report"]["state"] == "running"
            timings = await asyncio.gather(*deliveries)
            assert max(timings) < 2
            assert not release.is_set(), "Responsiveness must be proved before releasing rendering"
            release.set()
            async with asyncio.timeout(10):
                while True:
                    head, body = await send("GET", f"/reports/{report_id}")
                    report = json.loads(body)["report"]
                    assert head["status"] == 200 and report["policy_revision"] == "1"
                    assert report["state"] in ("running", "completed")
                    if report["state"] == "completed":
                        break
                    await asyncio.sleep(0.05)
            head, content = await send("GET", f"/reports/{report_id}/artifact")
            assert head["status"] == 200 and content.startswith(b"%PDF")
            receipt = json.loads(next((runtime_config.runtime.parent / "reports").glob("*/*/process.json")).read_text())
            assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False
            (tmp_path / "concurrency-receipt.json").write_text(
                json.dumps({"stream_seconds": timings, "report_revision": "1", "current_revision": "2"}),
                encoding="ascii",
            )
        finally:
            release.set()
            cleanup_errors = []
            for stream in streams:
                try:
                    if stream.poll() is None:
                        stream.kill()
                except Exception as error:
                    cleanup_errors.append(error)
                try:
                    await asyncio.to_thread(stream.wait, 3)
                except Exception as error:
                    cleanup_errors.append(error)
                for pipe in (stream.stdout, stream.stderr):
                    try:
                        pipe.close()
                    except Exception as error:
                        cleanup_errors.append(error)
            await asyncio.gather(*deliveries, return_exceptions=True)
            try:
                await stop(runtime_config, task)
            except Exception as error:
                cleanup_errors.append(error)
            if cleanup_errors:
                raise ExceptionGroup("Owned concurrency fixture cleanup failed", cleanup_errors)

    asyncio.run(exercise())


def test_runtime_does_not_publish_or_consume_queue_without_report_lease(runtime_config):
    jobs = ReportJobs(runtime_config.database)
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    report = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker():
        with pytest.raises(RuntimeError, match="owner"):
            asyncio.run(serve(runtime_config))
    assert jobs.read(actor, report.report_id).state == "queued"
    assert not list(runtime_config.runtime.iterdir())
    assert not list((runtime_config.runtime.parent / "reports").iterdir())


def test_runtime_does_not_render_or_publish_when_tls_startup_fails(runtime_config):
    jobs = ReportJobs(runtime_config.database)
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    report = jobs.prepare(actor, command_id=uuid4(), revision=1)
    (runtime_config.enrollment / "tls.pem").write_text("invalid", encoding="ascii")
    with pytest.raises(ValueError):
        asyncio.run(serve(runtime_config))
    assert jobs.read(actor, report.report_id).state == "queued"
    assert not list(runtime_config.runtime.iterdir())
    with jobs.worker():
        pass


def test_runtime_preserves_stale_publication_and_refuses_new_boot(runtime_config):
    (runtime_config.runtime / "audience.txt").write_text("old-boot", encoding="ascii")
    with pytest.raises(ValueError, match="prepared"):
        asyncio.run(serve(runtime_config))
    assert (runtime_config.runtime / "audience.txt").read_text() == "old-boot"
    assert not (runtime_config.runtime / "ready.json").exists()


def test_report_lease_loss_stops_api_and_invalidates_publication(runtime_config, instance_owner):
    async def exercise():
        task = asyncio.create_task(serve(runtime_config))
        await ready(runtime_config, task)
        # Fault injection only in this fixture's explicitly owned database.
        # Select the exact Report session through its advisory ownership lock.
        row = instance_owner.execute(
            "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = 170 AND objid = 2 "
            "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
        ).fetchall()
        assert len(row) == 1
        assert instance_owner.execute("SELECT pg_terminate_backend(%s)", (row[0][0],)).fetchone()[0]
        with pytest.raises(RuntimeError, match="owner"):
            await asyncio.wait_for(task, timeout=5)
        assert not list(runtime_config.runtime.iterdir())
        with ReportJobs(runtime_config.database).worker():
            pass

    asyncio.run(exercise())


def test_runtime_reports_incomplete_cleanup_while_a_native_operation_remains_held(
    runtime_config,
    framework_signer,  # noqa: F811
    monkeypatch,
):
    from book_builder import bounded_http
    from book_builder.pilot.api import PolicyOperations

    entered, release, finished = Event(), Event(), Event()
    original = PolicyOperations.execute

    def held(self, *args):
        entered.set()
        try:
            assert release.wait(timeout=8)
            return original(self, *args)
        finally:
            finished.set()

    monkeypatch.setattr(PolicyOperations, "execute", held)
    monkeypatch.setattr(bounded_http, "SHUTDOWN_SECONDS", 0.1)

    async def exercise():
        task = asyncio.create_task(serve(runtime_config))
        request = None
        try:
            published = await ready(runtime_config, task)
            request = asyncio.create_task(
                asyncio.to_thread(
                    framework_signer,
                    BoundRequest("GET", "/policy", b"", "", "pilot-v2", ""),
                    published["audience"],
                    binary=True,
                    endpoint=published["endpoint"],
                    certificate_sha256=published["certificate_sha256"],
                )
            )
            async with asyncio.timeout(3):
                while not entered.is_set():
                    await asyncio.sleep(0.01)
            (runtime_config.runtime / "stop.request").write_text("stop", encoding="ascii")
            with pytest.raises(RuntimeError, match="cleanup incomplete"):
                await asyncio.wait_for(task, timeout=5)
            assert not finished.is_set()
            assert not release.is_set(), "The event loop reported failure while native work was still held"
            assert not (runtime_config.runtime / "ready.json").exists()
            assert not (runtime_config.runtime / "audience.txt").exists()
        finally:
            release.set()
            if not task.done():
                (runtime_config.runtime / "stop.request").write_text("stop", encoding="ascii")
            await asyncio.gather(task, return_exceptions=True)
            if request is not None:
                await asyncio.gather(request, return_exceptions=True)
            # A closed HTTP connection can finish the client before the SQL worker.
            # Keep the mock and its private database alive until the held call returns.
            if entered.is_set():
                assert await asyncio.to_thread(finished.wait, 8), "Held policy request did not finish"

    asyncio.run(exercise())


@pytest.mark.parametrize("value", [UUID(int=0), "not-a-boot", False])
def test_report_owner_rejects_invalid_explicit_boot(policy_instance, value):
    with pytest.raises(ValueError, match="boot"):
        with ReportJobs(policy_instance).worker(boot_id=value):
            pytest.fail("Invalid boot admitted")


def test_partial_publication_removes_only_owned_files(tmp_path):
    # A collision after the initial preflight must not erase another publisher's
    # file, nor leave this boot's complete audience or partial readiness behind.
    with pytest.raises(FileExistsError):
        with BootPublication(tmp_path) as publication:
            (tmp_path / "ready.json").write_text("foreign", encoding="ascii")
            publication.publish(audience="owned", ready='{"ready":true}')
    assert {path.name: path.read_text() for path in tmp_path.iterdir()} == {"ready.json": "foreign"}

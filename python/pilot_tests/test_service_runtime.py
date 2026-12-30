"""Separate service startup/readiness, retained state and owned view cleanup."""

import asyncio
import json
import runpy
import sys
from contextlib import asynccontextmanager, contextmanager
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
from cryptography.hazmat.primitives import serialization

from book_builder.service import runtime
from book_builder.service.isolated_views import IsolatedInventoryViews
from book_builder.service.policy import PolicyService
from book_builder.service.source_publication import SourcePublications
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_gateway import request
from pilot_tests.test_isolated_inventory_views import ENTRY, HOST, receipts
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, baseline, change
from pilot_tests.test_source_publication import generation


@pytest.fixture
def runtime_config(service_database, signing_key, tmp_path, monkeypatch):  # noqa: F811
    if not HOST.is_file():
        pytest.skip("Built Windows InventoryViewHost required")
    enrollment, work, sources, views = (tmp_path / name for name in ("enrollment", "runtime", "generations", "views"))
    for directory in (enrollment, work, sources, views):
        directory.mkdir()
    helper = Path(__file__).resolve().parents[2] / "scripts/probes/service-bridge/tls_identity.py"
    runpy.run_path(str(helper))["write_tls_identity"](enrollment)
    (enrollment / "signer-public.pem").write_bytes(
        signing_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
    )
    source = generation(sources, stock=-2)
    SourcePublications(service_database, generations=sources, source_instance=service_database.source_instance).publish(
        source, expected_generation=None
    )
    factories = []

    def factory(host, executable, workspace):
        value = IsolatedInventoryViews(host, executable, workspace, source_entry=ENTRY)
        factories.append(value)
        return value

    monkeypatch.setattr(runtime, "IsolatedInventoryViews", factory)
    config = runtime.RuntimeConfig(
        service_database, enrollment, work, sources, HOST, Path(sys.executable), views, uuid4(), 0
    )
    yield config, factories
    for factory in factories:
        factory.close()


async def ready(config, task):
    # Match the Windows Companion service's 40-second cold-start allowance.
    async with asyncio.timeout(40):
        while not (config.runtime / "ready.json").exists():
            if task.done():
                await task
                pytest.fail("Service ended before readiness")
            await asyncio.sleep(0.02)
    return json.loads((config.runtime / "ready.json").read_bytes())


async def stop(config, task):
    (config.runtime / "stop.request").write_text("stop", encoding="ascii")
    await asyncio.wait_for(task, 12)
    assert not (config.runtime / "ready.json").exists()
    assert not (config.runtime / "audience.txt").exists()


def test_service_readiness_warms_inventory_and_restart_preserves_committed_policy(
    runtime_config,
    framework_signer,  # noqa: F811
):
    async def exercise():
        config, factories = runtime_config
        expected_revision = "1"
        previous = None
        for _ in range(2):
            task = asyncio.create_task(runtime.serve(config))
            try:
                publication = await ready(config, task)
                assert publication["schema"] == "companion-runtime-1"
                assert publication["contract"] == "companion-v1"
                assert publication["instance_id"] == str(config.database.instance_id)
                assert publication["source_instance_id"] == str(config.database.source_instance)
                assert publication["boot_id"] == str(config.boot_id)
                assert publication["policy_revision"] == expected_revision
                assert publication["generation_id"]
                assert len(list(config.view_workspace.glob("*/ready.json"))) == len(factories)
                if previous:
                    assert publication["audience"] == previous["audience"]
                    assert publication["boot_id"] != previous["boot_id"]
                result = await asyncio.to_thread(
                    framework_signer,
                    request("/inventory/query", b'{"search":"COMP"}'),
                    publication["audience"],
                    surface="service",
                    binary=True,
                    endpoint=publication["endpoint"],
                    certificate_sha256=publication["certificate_sha256"],
                )
                assert result.returncode == 0, result.stderr.decode()
                head, _, content = result.stdout.partition(b"\n")
                value = json.loads(content)
                assert json.loads(head)["status"] == 200
                assert value["policy_revision"] == expected_revision
                assert value["result"]["items"][0]["to_make"] == 7
                previous = publication
            finally:
                await stop(config, task)
            assert all(
                row["jobEmpty"] and not row["forcedStop"] and row["exitCode"] == 0 for row in receipts(factories[-1])
            )
            if expected_revision == "1":
                policy = PolicyService(config.database, source_instance=config.database.source_instance)
                assert policy.change_type_default(ADMIN, change()).status == "applied"
                expected_revision = "2"
                (config.runtime / "stop.request").unlink()
                config = replace(config, boot_id=uuid4())

    asyncio.run(exercise())


def legacy_sub_assembly_baseline():
    values = baseline()
    old = values.part_types[0].model_copy(update={"name": "SUB_ASSEMBLY"})
    part = values.overrides[0].model_copy(update={"ticket_type": old.name})
    return values.model_copy(update={"part_types": (*values.part_types, old), "overrides": (part,)})


@pytest.mark.parametrize("service_database", [legacy_sub_assembly_baseline()], indirect=True, ids=["legacy"])
def test_first_ready_inventory_from_legacy_enrollment_has_one_active_sub_assembly(runtime_config, framework_signer):  # noqa: F811
    config, _ = runtime_config

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            assert publication["policy_revision"] == "2"
            result = await asyncio.to_thread(
                framework_signer,
                request("/inventory/query", b'{"search":"COMP"}'),
                publication["audience"],
                surface="service",
                binary=True,
                endpoint=publication["endpoint"],
                certificate_sha256=publication["certificate_sha256"],
            )
            assert result.returncode == 0, result.stderr.decode()
            header, _, body = result.stdout.partition(b"\n")
            assert json.loads(header)["status"] == 200
            response = json.loads(body)
            assert response["policy_revision"] == "2"
            assert response["result"]["items"][0]["parttype"] == "SUB ASSEMBLY"
            assert response["result"]["items"][0]["to_make"] == 7
        finally:
            await stop(config, task)

    asyncio.run(exercise())


@pytest.mark.parametrize("failure", ["source", "signer", "tls", "stale_publication"])
def test_failed_start_never_retains_readiness_and_cleans_owned_views(runtime_config, failure):
    config, factories = runtime_config
    if failure == "source":
        next(config.generations.glob("*/snapshot.db")).write_bytes(b"invalid fixture")
    elif failure == "signer":
        (config.enrollment / "signer-public.pem").write_bytes(b"invalid fixture")
    elif failure == "tls":
        (config.enrollment / "tls.pem").write_bytes(b"invalid fixture")
    else:
        (config.runtime / "ready.json").write_bytes(b"prior boot")
    with pytest.raises(ValueError):
        asyncio.run(runtime.serve(config))
    if failure == "stale_publication":
        assert (config.runtime / "ready.json").read_bytes() == b"prior boot"
    else:
        assert not (config.runtime / "ready.json").exists()
    assert not (config.runtime / "audience.txt").exists()
    for factory in factories:
        assert all(row["jobEmpty"] for row in receipts(factory))


def test_unverified_view_cleanup_cannot_report_success(runtime_config, monkeypatch):
    config, factories = runtime_config

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        await ready(config, task)
        owner = factories[-1]
        original = owner.close

        def failed_receipt():
            original()
            raise RuntimeError("Synthetic missing receipt")

        with monkeypatch.context() as patch:
            patch.setattr(owner, "close", failed_receipt)
            with pytest.raises(RuntimeError, match="missing receipt"):
                await stop(config, task)
        assert not (config.runtime / "ready.json").exists()
        assert not (config.runtime / "audience.txt").exists()

    asyncio.run(exercise())


@pytest.mark.parametrize("during_warm", ["policy", "stop"])
def test_startup_rechecks_changes_and_stop_before_listener_readiness(runtime_config, monkeypatch, during_warm):
    config, factories = runtime_config
    original = IsolatedInventoryViews.open

    @contextmanager
    def changed(owner, *args):
        with original(owner, *args) as view:
            if during_warm == "policy":
                policy = PolicyService(config.database, source_instance=config.database.source_instance)
                assert policy.change_type_default(ADMIN, change()).status == "applied"
            else:
                (config.runtime / "stop.request").write_text("stop", encoding="ascii")
            yield view

    monkeypatch.setattr(IsolatedInventoryViews, "open", changed)
    if during_warm == "policy":
        with pytest.raises(ValueError, match="selection changed"):
            asyncio.run(runtime.serve(config))
    else:
        asyncio.run(runtime.serve(config))
    assert not (config.runtime / "ready.json").exists()
    assert not (config.runtime / "audience.txt").exists()
    assert len(factories) == 1
    assert receipts(factories[0])[0]["jobEmpty"]


@pytest.mark.parametrize("during_listener", ["policy", "source", "day"])
def test_listener_startup_cannot_publish_stale_preparation(runtime_config, monkeypatch, during_listener):
    config, factories = runtime_config
    original = runtime.loopback_https
    monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-08")

    @asynccontextmanager
    async def changed(*args, **kwargs):
        async with original(*args, **kwargs) as listener:
            if during_listener == "day":
                monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-09")
            elif during_listener == "policy":
                policy = PolicyService(config.database, source_instance=config.database.source_instance)
                assert policy.change_type_default(ADMIN, change()).status == "applied"
            else:
                sources = SourcePublications(
                    config.database, generations=config.generations, source_instance=config.database.source_instance
                )
                previous = PolicyService(config.database, source_instance=config.database.source_instance).for_refresh()
                sources.publish(generation(config.generations, stock=1), expected_generation=previous.generation_id)
            yield listener

    monkeypatch.setattr(runtime, "loopback_https", changed)
    with pytest.raises(ValueError, match="selection changed"):
        asyncio.run(runtime.serve(config))
    assert not (config.runtime / "ready.json").exists()
    assert not (config.runtime / "audience.txt").exists()
    assert receipts(factories[0])[0]["jobEmpty"]


def test_cancelled_runtime_withdraws_readiness_and_verifies_views(runtime_config):
    config, factories = runtime_config

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        await ready(config, task)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 12)
        assert not (config.runtime / "ready.json").exists()
        assert not (config.runtime / "audience.txt").exists()
        assert receipts(factories[0])[0]["jobEmpty"]

    asyncio.run(exercise())


def test_stop_drains_an_active_authenticated_event_stream(
    runtime_config,
    framework_signer,  # noqa: F811
):
    config, factories = runtime_config

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        stream = None
        try:
            publication = await ready(config, task)
            stream = framework_signer(
                request("/events", cursor="0"),
                publication["audience"],
                surface="service",
                binary=True,
                launch=True,
                endpoint=publication["endpoint"],
                certificate_sha256=publication["certificate_sha256"],
            )
            head = await asyncio.wait_for(asyncio.to_thread(stream.stdout.readline), 3)
            assert json.loads(head)["contentType"] == "text/event-stream"
            await stop(config, task)
            await asyncio.to_thread(stream.communicate, timeout=5)
            assert receipts(factories[0])[0]["jobEmpty"]
        finally:
            if stream is not None:
                if stream.poll() is None:
                    stream.kill()
                    await asyncio.to_thread(stream.wait, timeout=3)
                stream.stdout.close()
                stream.stderr.close()
            if not task.done():
                await stop(config, task)

    asyncio.run(exercise())

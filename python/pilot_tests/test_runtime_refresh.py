"""Prepared refresh is independent of live HTTP reads and drains with its boot."""

import asyncio
import json
from dataclasses import asdict
from threading import Event
from uuid import uuid4

import pytest

from book_builder.service import runtime
from book_builder.service.inventory import InventoryService
from book_builder.service.source_publication import SourcePublications
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_gateway import request
from pilot_tests.test_isolated_inventory_views import receipts
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401
from pilot_tests.test_source_publication import generation


def write_request(config, candidate, predecessor):
    descriptor = asdict(candidate)
    descriptor["storage_key"] = candidate.directory.name
    del descriptor["directory"]
    value = {
        "schema": "companion-source-refresh-1",
        "instance_id": str(config.database.instance_id),
        "source_instance_id": str(config.database.source_instance),
        "boot_id": str(config.boot_id),
        "request_id": str(uuid4()),
        "expected_generation": predecessor,
        "generation": descriptor,
    }
    path = config.enrollment / "source-refresh.json"
    pending = path.with_name("source-refresh.next")
    with pending.open("x", encoding="utf-8") as output:
        output.write(json.dumps(value))
    pending.replace(path)
    return path


async def wait_for_file(path, task):
    async with asyncio.timeout(12):
        while not path.exists():
            if task.done():
                await task
                pytest.fail("Runtime ended while waiting for refresh evidence")
            await asyncio.sleep(0.02)
    return json.loads(path.read_bytes())


async def read_inventory(framework, publication):
    result = await asyncio.to_thread(
        framework,
        request("/inventory/query", b'{"search":"COMP"}'),
        publication["audience"],
        surface="service",
        binary=True,
        endpoint=publication["endpoint"],
        certificate_sha256=publication["certificate_sha256"],
    )
    assert result.returncode == 0, result.stderr.decode()
    head, _, body = result.stdout.partition(b"\n")
    assert json.loads(head)["status"] == 200
    return json.loads(body)


@pytest.mark.timeout(60, func_only=True)
def test_runtime_refresh_keeps_authenticated_reads_then_exposes_new_selection(
    runtime_config,  # noqa: F811
    framework_signer,  # noqa: F811
    monkeypatch,
):
    config, factories = runtime_config
    original = InventoryService.publish_refresh
    entered, release = Event(), Event()

    def held(owner, *args, **kwargs):
        entered.set()
        assert release.wait(12)
        return original(owner, *args, **kwargs)

    monkeypatch.setattr(InventoryService, "publish_refresh", held)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            candidate = generation(config.generations, stock=4)
            write_request(config, candidate, publication["generation_id"])
            assert await asyncio.to_thread(entered.wait, 5)
            before = await read_inventory(framework_signer, publication)
            assert before["generation_id"] == publication["generation_id"]
            assert before["result"]["items"][0]["to_make"] == 7
            release.set()
            result = await wait_for_file(config.runtime / "source-refresh.json", task)
            assert result["outcome"] == "published" and result["cursor"] == "2"
            after = await read_inventory(framework_signer, publication)
            assert after["generation_id"] == candidate.generation_id
            assert after["result"]["items"][0]["to_make"] == 1
        finally:
            release.set()
            await stop(config, task)
        assert all(row["jobEmpty"] and not row["forcedStop"] for row in receipts(factories[-1]))

    asyncio.run(exercise())


def test_shutdown_fences_in_progress_refresh_and_joins_it_before_database_close(
    runtime_config,  # noqa: F811
    monkeypatch,
):
    config, factories = runtime_config
    entered, release = Event(), Event()
    owners = []
    original = InventoryService.publish_refresh

    def held(owner, *args, **kwargs):
        owners.append(owner)
        entered.set()
        assert release.wait(12)
        return original(owner, *args, **kwargs)

    monkeypatch.setattr(InventoryService, "publish_refresh", held)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        stopping = None
        try:
            publication = await ready(config, task)
            write_request(config, generation(config.generations, stock=4), publication["generation_id"])
            assert await asyncio.to_thread(entered.wait, 5)
            stopping = asyncio.create_task(stop(config, task))
            async with asyncio.timeout(5):
                while not owners[0]._closed:
                    await asyncio.sleep(0.02)
            assert not task.done()
            release.set()
            await stopping
            result = json.loads((config.runtime / "source-refresh.json").read_bytes())
            assert result["outcome"] == "not_confirmed"
            current = SourcePublications(
                config.database,
                generations=config.generations,
                source_instance=config.database.source_instance,
            ).current()
            assert current.generation.generation_id == publication["generation_id"]
        finally:
            release.set()
            if stopping is not None:
                await stopping
            elif not task.done():
                await stop(config, task)
        assert all(row["jobEmpty"] for row in receipts(factories[-1]))

    asyncio.run(exercise())


def test_refresh_persistence_failure_halts_refresh_but_preserves_read_service(
    runtime_config,  # noqa: F811
    framework_signer,  # noqa: F811
):
    config, _factories = runtime_config

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            pending = config.runtime / "source-refresh.json.next"
            pending.write_bytes(b"interrupted fixture")
            write_request(config, generation(config.generations, stock=4), publication["generation_id"])
            marker = await wait_for_file(config.runtime / "source-refresh-halted.json", task)
            assert marker["boot_id"] == str(config.boot_id)
            assert pending.read_bytes() == b"interrupted fixture"
            current = await read_inventory(framework_signer, publication)
            assert current["generation_id"] == publication["generation_id"]
            assert not task.done() and (config.runtime / "ready.json").exists()
        finally:
            await stop(config, task)

    asyncio.run(exercise())

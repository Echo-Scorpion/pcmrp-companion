"""Real backend lifetime owns an isolated drawing child without losing reads."""

import asyncio
import json
import os
import shutil
import threading
from dataclasses import replace
from uuid import uuid4

import pytest

from book_builder.service import runtime
from book_builder.service.host_library import read_library_worker_configuration
from book_builder.service.library_acquisition import LibraryAcquisition
from book_builder.service.library_publication import LibraryPublications
from book_builder.service.library_resources import LibraryError, LibraryResource
from pilot_tests import test_service_runtime as fixtures
from pilot_tests.frozen_package import copy_frozen_package, copy_library_host

service_cluster = fixtures.service_cluster
service_database = fixtures.service_database
signing_key = fixtures.signing_key
framework_signer = fixtures.framework_signer
runtime_config = fixtures.runtime_config


@pytest.mark.parametrize("mode", ["frozen-failure", "active-stop", "unconfirmed-cleanup"])
def test_runtime_keeps_inventory_available_and_drains_library_owner(
    runtime_config, framework_signer, monkeypatch, mode
):
    active_stop = mode == "active-stop"
    unconfirmed = mode == "unconfirmed-cleanup"
    host = os.environ.get("PCMRP_LIBRARY_HOST")
    worker = os.environ.get("PCMRP_LIBRARY_WORKER_FROZEN")
    if os.name != "nt" or not host or not worker:
        pytest.skip("Built native library host and retained frozen worker required")
    initial, factories = runtime_config
    root = initial.runtime.parent
    shutil.copytree(initial.enrollment, root / "backend")
    for name in (
        "library/generations",
        "library/publications",
        "runtime/library/commands",
        "runtime/library/attempts",
    ):
        (root / name).mkdir(parents=True, exist_ok=True)
    copy_library_host(host, root / "library-host")
    copy_frozen_package(worker, root / "library-worker", expected="LibraryWorker.exe")
    resource = LibraryResource(str(uuid4()), "test-drive", "pdfs")
    publications = LibraryPublications(root / "library", instance_id=initial.database.instance_id, resource=resource)
    template = {
        "schema": "companion-library-worker-1",
        "instance_id": str(initial.database.instance_id),
        "resource_id": resource.resource_id,
        "drive_id": resource.drive_id,
        "folder_id": resource.folder_id,
        "download_host": "test.sharepoint.com",
        "tenant_id": str(uuid4()),
        "application_id": str(uuid4()),
        "certificate_thumbprint": "A" * 40,
        "certificate_sha256": "b" * 64,
        "deadline_seconds": 15,
    }
    (root / "backend/library-worker.json").write_text(json.dumps(template))
    acquisition = read_library_worker_configuration(root, publications)
    config = replace(
        initial, enrollment=root / "backend", library_publications=publications, library_acquisition=acquisition
    )
    attempt = uuid4().hex
    command = {
        "schema": "companion-library-command-1",
        "instance_id": str(config.database.instance_id),
        "resource_id": resource.resource_id,
        "boot_id": str(config.boot_id),
        "attempt_id": attempt,
        "worker_configuration_sha256": acquisition.configuration_sha256,
    }
    (root / "backend/library-acquisition.json").write_text(json.dumps(command))
    result_path = root / "runtime/library/commands" / (attempt + ".json")
    entered, finished = threading.Event(), threading.Event()
    if active_stop:

        def waiting(self, raw, stop):
            entered.set()
            assert stop.wait(12), "Runtime must signal its actual blocking borrower"
            finished.set()
            return {
                "worker_started": True,
                "exit_code": 1,
                "job_empty": True,
                "forced_stop": True,
                "deadline_expired": False,
                "cancelled": True,
            }

        monkeypatch.setattr(LibraryAcquisition, "execute", waiting)
    elif unconfirmed:

        def uncertain(self, raw, stop):
            self._unverified = True
            raise LibraryError("Synthetic unconfirmed cleanup")

        monkeypatch.setattr(LibraryAcquisition, "execute", uncertain)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            ready = await fixtures.ready(config, task)
            if active_stop:
                assert await asyncio.to_thread(entered.wait, 3)
            else:
                async with asyncio.timeout(20):
                    while not (root / "runtime/library/halted.json" if unconfirmed else result_path).exists():
                        assert not task.done()
                        await asyncio.sleep(0.02)
            result = await asyncio.to_thread(
                framework_signer,
                fixtures.request("/inventory/query", b'{"search":"COMP"}'),
                ready["audience"],
                surface="service",
                binary=True,
                endpoint=ready["endpoint"],
                certificate_sha256=ready["certificate_sha256"],
            )
            assert result.returncode == 0
            head, _, body = result.stdout.partition(b"\n")
            assert json.loads(head)["status"] == 200 and json.loads(body)["result"]["items"][0]["to_make"] == 7
        finally:
            if unconfirmed:
                with pytest.raises(LibraryError, match="cleanup"):
                    await fixtures.stop(config, task)
            else:
                await fixtures.stop(config, task)

    asyncio.run(exercise())
    if unconfirmed:
        assert (root / "runtime/library/halted.json").exists()
        assert (root / "runtime/library/pending.json").exists()
        assert not result_path.exists()
        assert not (config.runtime / "ready.json").exists()
        return
    result = json.loads(result_path.read_bytes())
    assert result["job_empty"] is True and result["normal_exit"] is False and result["published"] is False
    assert not (root / "runtime/library/pending.json").exists() and not (root / "runtime/library/halted.json").exists()
    assert not (root / "library/active.json").exists()
    assert all(row["jobEmpty"] and not row["forcedStop"] for row in fixtures.receipts(factories[-1]))
    if active_stop:
        assert finished.is_set()
    else:
        process = json.loads((root / "runtime/library/attempts" / attempt / "process.json").read_bytes())
        assert process["job_empty"] is True and process["exit_code"] == 1 and not process["forced_stop"]

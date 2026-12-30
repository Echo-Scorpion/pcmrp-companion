"""Report runtime opt-in, real native work, pool isolation and readiness loss."""

import asyncio
import json
import sys
import threading
import time
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from datetime import date
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from book_builder.service import runtime
from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy import PolicyService
from book_builder.service.report_jobs import ReportJobs
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import PrepareReport
from book_builder.service.runtime_documents import HostReports, ReportRuntimeConfig
from book_builder.service.source_publication import SourcePublications
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_gateway import request
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_host_worker import enrolled as enrolled
from pilot_tests.test_service_policy import ADMIN
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401


@pytest.fixture
def document_runtime(runtime_config, monkeypatch):  # noqa: F811
    if not HOST.is_file():
        pytest.skip("Built native document host required")
    config, views = runtime_config
    workspace = config.runtime / "documents"
    workspace.mkdir()
    config = replace(
        config, reports=ReportRuntimeConfig(config.database.instance_id, HOST, Path(sys.executable), workspace)
    )
    owners, operations = [], []

    def execution(host, executable, root, *, checklist):
        return DocumentExecution(host, executable, root, source_entry=ENTRY, checklist=checklist)

    def host(service, stop_request):
        owner = HostReports(service, stop_request)
        owners.append(owner)
        return owner

    operation_type = runtime.InventoryOperations

    def inventory(*args, **kwargs):
        operations.append(args[1])
        return operation_type(*args, **kwargs)

    monkeypatch.setattr(runtime, "DocumentExecution", execution)
    monkeypatch.setattr(runtime, "HostReports", host)
    monkeypatch.setattr(runtime, "InventoryOperations", inventory)
    yield config, views, owners, operations


def command(config):
    selection = PolicyService(config.database, source_instance=config.database.source_instance).read(ADMIN)
    source = SourcePublications(
        config.database, generations=config.generations, source_instance=config.database.source_instance
    ).current()
    day = date.fromisoformat(planning_as_of_date())
    with LocalInventoryViews().open(source.generation, selection.values, day) as view:
        table = view.read(
            "report_inputs", {"aerials": [], "sales_order": ["SO1"], "unit_types": [], "include_sub_assemblies": False}
        )["result"]
    return PrepareReport(
        command_id=uuid4(),
        generation_id=source.generation.generation_id,
        policy_revision=selection.revision,
        business_date=day,
        table_id=table["table_id"],
        sales_order=("SO1",),
        visible_parts=("COMP",),
    )


def test_runtime_prepares_with_all_inventory_database_leases_occupied(document_runtime):
    config, _, owners, inventories = document_runtime
    selection = command(config)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            await ready(config, task)
            owner = owners[0]
            assert owner.service._database is not inventories[0]
            with ExitStack() as leases:
                for _ in range(4):
                    leases.enter_context(inventories[0].connect())
                admitted = owner.service.admit(ADMIN, selection)
                async with asyncio.timeout(12):
                    while owner.service.read(ADMIN, admitted.job_id).state != "completed":
                        await asyncio.sleep(0.02)
                view = owner.service.reviewed(ADMIN, admitted.job_id)
                assert view["preparation_id"] == admitted.job_id.hex and "resource" not in view
        finally:
            await stop(config, task)
        assert owners[0]._done.is_set() and not owners[0]._thread.is_alive()
        receipts = list(config.reports.workspace.glob("*/*/process.json"))
        assert len(receipts) == 1 and json.loads(receipts[0].read_bytes())["job_empty"] is True

    asyncio.run(exercise())


async def check_inventory(signer, publication):
    result = await asyncio.to_thread(
        signer,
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
    assert json.loads(body)["result"]["items"][0]["to_make"] == 7


def test_busy_report_queue_keeps_inventory_ready_and_resumes_once(
    document_runtime,
    service_cluster,  # noqa: F811
    framework_signer,  # noqa: F811
    monkeypatch,
):
    config, _, owners, _ = document_runtime
    jobs = ReportJobs(config.database, source_instance=config.database.source_instance)
    job = jobs.admit(ADMIN, command(config))
    deferred = threading.Event()
    claim = ReportJobs.claim

    def observe(self, *, boot_id):
        attempt = claim(self, boot_id=boot_id)
        if attempt is None:
            deferred.set()
        return attempt

    monkeypatch.setattr(ReportJobs, "claim", observe)

    async def exercise(owner):
        task = asyncio.create_task(runtime.serve(config))
        try:
            # The coordinator starts with a durable job, while a different
            # transaction still holds the guard needed for a new claim.
            with owner.transaction():
                owner.execute(
                    "SELECT singleton FROM companion_service.report_execution_guard WHERE singleton FOR UPDATE"
                )
                publication = await ready(config, task)
                assert await asyncio.to_thread(deferred.wait, 5)
                await check_inventory(framework_signer, publication)
                assert jobs.read(ADMIN, job.job_id).state == "queued"
                assert not list(config.reports.workspace.glob("*/*/launch.json"))
            async with asyncio.timeout(12):
                while jobs.read(ADMIN, job.job_id).state != "completed":
                    await asyncio.sleep(0.05)
            owners[0].check_running()
            assert (config.runtime / "ready.json").exists()
        finally:
            await stop(config, task)
        assert not owners[0]._thread.is_alive()
        assert len(list(config.reports.workspace.glob("*/*/launch.json"))) == 1

    with psycopg.connect(
        make_conninfo(service_cluster.conninfo, dbname="pcmrp_service_" + config.database.instance_id.hex),
        autocommit=True,
    ) as owner:
        asyncio.run(exercise(owner))


def test_slow_report_prewarm_does_not_delay_authenticated_inventory(
    document_runtime,
    framework_signer,  # noqa: F811
    monkeypatch,
):
    config, _, owners, _ = document_runtime
    entered = threading.Event()
    release = threading.Event()
    ended = threading.Event()
    calls = []
    listener = threading.current_thread()

    def slow_launch(execution):
        calls.append(threading.current_thread())
        entered.set()
        # Don't deadlock the test if startup blocks the listener again.
        if threading.current_thread() is not listener:
            release.wait(15)
        ended.set()

    monkeypatch.setattr(DocumentExecution, "enable_document_standby", slow_launch)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            assert await asyncio.to_thread(entered.wait, 5)
            assert calls == [owners[0]._thread]
            await check_inventory(framework_signer, publication)
            assert not ended.is_set()
        finally:
            release.set()
            await stop(config, task)
        assert ended.is_set() and not owners[0]._thread.is_alive()
        assert len(calls) == 1

    asyncio.run(exercise())


def test_running_document_allows_authenticated_inventory_and_stop_drains_job(
    document_runtime,
    framework_signer,  # noqa: F811
    monkeypatch,
):
    config, _, owners, _ = document_runtime
    selection = command(config)
    sleeper = config.runtime / "inert_report.py"
    sleeper.write_text("from pathlib import Path\nimport time\nPath('entered').write_text('yes')\ntime.sleep(60)\n")

    def execution(host, executable, root, *, checklist):
        return DocumentExecution(host, executable, root, source_entry=sleeper, checklist=checklist)

    monkeypatch.setattr(runtime, "DocumentExecution", execution)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            job = owners[0].service.admit(ADMIN, selection)
            async with asyncio.timeout(10):
                while not list((config.reports.workspace / config.database.instance_id.hex).glob("*/entered")):
                    await asyncio.sleep(0.02)
            await check_inventory(framework_signer, publication)
            assert owners[0].service.read(ADMIN, job.job_id).state == "running"
        finally:
            await stop(config, task)
        # A fresh enrolled connection reads durable state after pool shutdown.
        outcome = ReportJobs(config.database, source_instance=config.database.source_instance).read(ADMIN, job.job_id)
        assert outcome.state == "failed" and outcome.error == "worker_lost"
        receipt = next(config.reports.workspace.glob("*/*/process.json"))
        assert json.loads(receipt.read_bytes())["job_empty"] is True

    asyncio.run(exercise())


@pytest.mark.parametrize("when", ["existing", "ownership"])
def test_stop_fence_preserves_queued_work_without_a_claim(document_runtime, monkeypatch, when):
    config, _, _, _ = document_runtime
    jobs = ReportJobs(config.database, source_instance=config.database.source_instance)
    job = jobs.admit(ADMIN, command(config))
    stop_request = config.runtime / "stop.request"
    prewarms = []
    monkeypatch.setattr(DocumentExecution, "enable_document_standby", lambda execution: prewarms.append(execution))
    if when == "existing":
        stop_request.write_text("stop")
    else:
        original_worker = ReportService.worker

        @contextmanager
        def stop_after_ownership(service):
            with original_worker(service):
                stop_request.write_text("stop")
                yield service

        monkeypatch.setattr(ReportService, "worker", stop_after_ownership)

    original_operations = runtime.InventoryOperations

    def operations(*args, **kwargs):
        owner = original_operations(*args, **kwargs)
        prepare = owner.inventory.prepare_current

        def warm():
            # Expose the old race deterministically: Inventory startup can be
            # slower than the independently started document coordinator.
            deadline = time.monotonic() + 3
            while jobs.read(ADMIN, job.job_id).state == "queued" and time.monotonic() < deadline:
                time.sleep(0.01)
            return prepare()

        owner.inventory.prepare_current = warm
        return owner

    monkeypatch.setattr(runtime, "InventoryOperations", operations)
    if when == "existing":
        # Existing boot enrollment already rejects a stale stop file.
        with pytest.raises(ValueError, match="prepared before a new boot"):
            asyncio.run(runtime.serve(config))
    else:
        asyncio.run(runtime.serve(config))
    assert not prewarms
    assert jobs.read(ADMIN, job.job_id).state == "queued"
    assert not list(config.reports.workspace.glob("*/*/launch.json"))
    assert not (config.runtime / "ready.json").exists()


def test_lost_document_coordinator_withdraws_runtime_readiness(document_runtime):
    config, _, owners, _ = document_runtime

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            await ready(config, task)
            owners[0].service._session.close()  # Only this disposable fixture's exact owned session.
            with pytest.raises(RuntimeError, match="Report coordinator"):
                await asyncio.wait_for(task, 12)
            assert not (config.runtime / "ready.json").exists()
            assert not (config.runtime / "audience.txt").exists()
            assert owners[0]._done.is_set() and not owners[0]._thread.is_alive()
        finally:
            if not task.done():
                await stop(config, task)

    asyncio.run(exercise())


def test_competing_coordinator_prevents_runtime_readiness(document_runtime):
    config, _, _, _ = document_runtime
    workspace = config.runtime / "competing-documents"
    workspace.mkdir()
    execution = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    owner = ReportService(
        config.database,
        source_instance=config.database.source_instance,
        generations=config.generations,
        execution=execution,
        boot_id=uuid4(),
    )
    with owner.worker():
        with pytest.raises(RuntimeError, match="Report coordinator"):
            asyncio.run(runtime.serve(config))
        owner._confirm_owner()
    assert not (config.runtime / "ready.json").exists()
    assert not list(config.reports.workspace.glob("*/*/launch.json"))


def test_unverified_document_cleanup_cannot_report_success(document_runtime, monkeypatch):
    config, _, owners, _ = document_runtime

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            await ready(config, task)
            execution = owners[0].service._execution
            close = execution.close

            def failed_receipt():
                close()
                raise DocumentExecutionError("cleanup_unverified")

            with monkeypatch.context() as patch:
                patch.setattr(execution, "close", failed_receipt)
                with pytest.raises(DocumentExecutionError, match="cleanup_unverified"):
                    await stop(config, task)
            assert not (config.runtime / "ready.json").exists()
            assert not owners[0]._thread.is_alive()
        finally:
            if not task.done():
                await stop(config, task)

    asyncio.run(exercise())


def report_enrollment(root, instance):
    for name in ("document-host", "document-worker", "runtime/documents"):
        (root / name).mkdir()
    for name in ("document-host/Pcmrp.DocumentWorkerHost.exe", "document-worker/DocumentWorker.exe"):
        (root / name).write_bytes(b"synthetic configuration fixture; never executed")
    value = {"schema": "companion-document-worker-1", "instance_id": instance}
    (root / "backend/document-worker.json").write_text(json.dumps(value))
    return value


def test_report_opt_in_uses_only_fixed_protected_paths(enrolled):  # noqa: F811
    from book_builder.service.host_worker import configuration

    root, database, _ = enrolled
    assert configuration(root).reports is None
    report_enrollment(root, database["instance_id"])
    config = configuration(root)
    assert config.reports.workspace == root / "runtime/documents"
    assert config.reports.host == root / "document-host/Pcmrp.DocumentWorkerHost.exe"
    assert config.reports.executable == root / "document-worker/DocumentWorker.exe"
    with pytest.raises(ValueError, match="differs"):
        replace(config, reports=replace(config.reports, instance_id=uuid4()))


@pytest.mark.parametrize("mutation", ["instance", "path", "authority", "budget", "duplicate", "missing", "oversize"])
def test_invalid_report_opt_in_never_falls_back_to_disabled(enrolled, mutation):  # noqa: F811
    from book_builder.service.host_worker import configuration

    root, database, _ = enrolled
    value = report_enrollment(root, database["instance_id"])
    if mutation == "instance":
        value["instance_id"] = str(uuid4())
    elif mutation == "path":
        value["executable"] = "C:/untrusted.exe"
    elif mutation == "authority":
        value["actor_sid"] = ADMIN.sid
    elif mutation == "budget":
        value["deadline_seconds"] = 999
    elif mutation == "missing":
        (root / "document-worker/DocumentWorker.exe").unlink()
    raw = json.dumps(value)
    if mutation == "duplicate":
        raw = raw[:-1] + ',"schema":"companion-document-worker-1"}'
    elif mutation == "oversize":
        raw += " " * 4097
    (root / "backend/document-worker.json").write_text(raw)
    with pytest.raises((ValueError, OSError)):
        configuration(root)

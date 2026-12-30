"""Opt-in checks of the actual frozen Report payload, never an installed app."""

import asyncio
import base64
import json
import os
import subprocess
import time
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.enrollment_files import ordinary
from book_builder.service import runtime
from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError
from book_builder.service.inventory import InventoryQuery
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.isolated_views import IsolatedInventoryViews
from book_builder.service.report_queries import ReportScopeQuery
from book_builder.service.report_work import CalculateReportTable
from book_builder.service.runtime_documents import ReportRuntimeConfig
from pilot_tests.test_document_worker_lifetime import HOST
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_isolated_inventory_views import HOST as VIEW_HOST
from pilot_tests.test_report_document_inputs import retained as retained
from pilot_tests.test_runtime_documents import command, document_runtime  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN
from pilot_tests.test_service_report_generation import generation_work as generation_work
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401


@pytest.fixture
def frozen_worker():
    supplied = os.environ.get("COMPANION_FROZEN_DOCUMENT_WORKER")
    if not supplied:
        pytest.skip("Explicit verified frozen Report worker required")
    path = Path(supplied)
    assert path.is_absolute() and path.resolve(strict=True) == path and path.is_file()
    assert HOST.is_file(), "Built native document owner required"
    return path


@pytest.fixture(params=["cold", "standby"])
def start_document(request, monkeypatch):
    def start(owner):
        if request.param == "cold":
            return
        owner.enable_document_standby()
        standby = owner._standby
        deadline = time.monotonic() + 15
        while not standby.ready():
            assert standby.process.poll() is None and time.monotonic() < deadline
            time.sleep(0.02)

        def no_fallback(*_):
            raise AssertionError("Ready document standby discarded")

        monkeypatch.setattr(owner, "launch_cold", no_fallback)

    return start


def test_frozen_report_retains_original_bytes_and_reopened_cleanup(frozen_worker, retained, tmp_path, start_document):  # noqa: F811
    attempt, source, policy, _, _ = retained
    workspace = tmp_path / "frozen-work"
    workspace.mkdir()
    owner = DocumentExecution(HOST, frozen_worker, workspace)
    try:
        start_document(owner)
        prepared = owner.execute(attempt, source, policy, policy_revision=1)
        payload = json.loads(base64.b64decode(prepared["resource"]["data_base64"], validate=True))
        assert payload["items"][0]["net_needed"] == 7
        assert payload["view"] == prepared["view"]
        assert prepared["view"]["preparation_id"] == attempt.job_id.hex
        assert "path" not in prepared["resource"]
        assert owner.cleanup_verified(attempt)
    finally:
        owner.close()
    reopened = DocumentExecution(HOST, frozen_worker, workspace)
    try:
        assert reopened.cleanup_verified(attempt)
    finally:
        reopened.close()


def test_frozen_business_rejection_releases_only_verified_slot(frozen_worker, retained, tmp_path):  # noqa: F811
    attempt, source, policy, _, _ = retained
    workspace = tmp_path / "frozen-failure"
    workspace.mkdir()
    owner = DocumentExecution(HOST, frozen_worker, workspace)
    missing = replace(attempt, command=attempt.command.model_copy(update={"sales_order": ("MISSING-ORDER",)}))
    try:
        with pytest.raises(DocumentExecutionError, match="no_units"):
            owner.execute(missing, source, policy, policy_revision=1)
        assert owner.cleanup_verified(missing)
        next_attempt = replace(attempt, job_id=uuid4(), attempt_id=uuid4())
        assert (
            owner.execute(next_attempt, source, policy, policy_revision=1)["view"]["preparation_id"]
            == next_attempt.job_id.hex
        )
        assert owner.cleanup_verified(next_attempt)
    finally:
        owner.close()


def test_runtime_enrolled_claim_executes_frozen_report(frozen_worker, document_runtime, monkeypatch):  # noqa: F811
    config, _, owners, _ = document_runtime
    config = replace(
        config,
        reports=ReportRuntimeConfig(config.database.instance_id, HOST, frozen_worker, config.reports.workspace),
    )
    monkeypatch.setattr(runtime, "DocumentExecution", DocumentExecution)
    selection = command(config)

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            await ready(config, task)
            job = owners[0].service.admit(ADMIN, selection)
            async with asyncio.timeout(15):
                while owners[0].service.read(ADMIN, job.job_id).state != "completed":
                    await asyncio.sleep(0.02)
            assert owners[0].service.reviewed(ADMIN, job.job_id)["preparation_id"] == job.job_id.hex
        finally:
            await stop(config, task)
        assert not owners[0]._thread.is_alive()
        receipt = next(config.reports.workspace.glob("*/*/process.json"))
        value = json.loads(receipt.read_bytes())
        assert value["job_empty"] is True and value["exit_code"] == 0

    asyncio.run(exercise())


def test_frozen_table_preserves_the_canonical_rows(frozen_worker, retained, tmp_path, start_document):  # noqa: F811
    attempt, source, policy, _, inputs = retained
    command = CalculateReportTable(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=attempt.command.business_date,
        sales_order=attempt.command.sales_order,
    )
    attempt = replace(attempt, command=command)
    workspace = tmp_path / "frozen-table"
    workspace.mkdir()
    owner = DocumentExecution(HOST, frozen_worker, workspace)
    try:
        start_document(owner)
        result = owner.execute(attempt, source, policy, policy_revision=1)
        assert result["view"]["items"] == inputs["items"]
        assert result["view"]["table_id"] == inputs["table_id"]
        assert owner.cleanup_verified(attempt)
    finally:
        owner.close()


def test_frozen_generation_retains_the_verified_original(frozen_worker, generation_work, tmp_path, start_document):  # noqa: F811
    from pypdf import PdfReader

    from book_builder.document_artifact import read_verified_pdf

    attempt, original, prepared = generation_work
    workspace = tmp_path / "frozen-pdf"
    workspace.mkdir()
    owner = DocumentExecution(HOST, frozen_worker, workspace)
    try:
        start_document(owner)
        result = owner.execute(attempt, None, None, policy_revision=1, retained_preparation=original)
        root = owner.directory(attempt)
        assert owner.cleanup_verified(attempt)
        assert result["source"] == prepared["view"]["source"]
        data = read_verified_pdf(str(root / result["relative_path"]), result["artifact"])
        assert data and (root / "operations.db").is_file()
        text = "\n".join(page.extract_text() for page in PdfReader(root / result["relative_path"]).pages)
        assert "COMP" in text and "7" in text
        assert result["preparation_id"] == attempt.command.preparation_id.hex
        request = json.loads((root / "request.json").read_bytes())
        assert request["generation"] is None and request["policy"] is None
        receipt = json.loads((root / "process.json").read_bytes())
        assert receipt["operation"] == "generate" and receipt["job_empty"] and receipt["exit_code"] == 0
    finally:
        owner.close()


@pytest.mark.parametrize("name", ["InventoryServiceWorker", "CompanionEnrollment"])
def test_frozen_host_entry_imports_without_ambient_python(name):
    supplied = os.environ.get("COMPANION_FROZEN_SERVICE_PAYLOAD")
    if not supplied:
        pytest.skip("Explicit verified frozen service payload required")
    root = Path(supplied)
    assert root.is_absolute() and root.resolve(strict=True) == root
    executable = root / name / f"{name}.exe"
    ordinary(executable)
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("PYTHON", "PCMRP", "PG"))}
    result = subprocess.run(
        [str(executable), "--help"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
        env=environment,
        timeout=15,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    assert b"usage:" in result.stdout and b"--root" in result.stdout


def test_frozen_practice_worker_imports_before_refusing_arguments(tmp_path):
    """The practice entry shares the service imports. Never enter a real PracticeSession."""
    supplied = os.environ.get("COMPANION_FROZEN_PRACTICE_WORKER")
    if not supplied:
        pytest.skip("Explicit verified practice worker required")
    worker = Path(supplied)
    assert worker.is_absolute() and worker.resolve(strict=True) == worker
    assert worker.name == "CompanionPractice.exe"
    ordinary(worker)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PYTHON", "PCMRP", "COMPANION", "PG"))}
    env.update(dict.fromkeys(("LOCALAPPDATA", "APPDATA", "TMP", "TEMP"), str(tmp_path)))
    result = subprocess.run(
        [str(worker), "--invalid-argument"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=30,
        env=env,
        cwd=tmp_path,
    )
    # main() returns 2 after importing the operator and before touching enrollment.
    assert result.returncode == 2, result.stderr.decode(errors="replace")
    assert not result.stdout and not result.stderr
    assert not (tmp_path / "PCMRPCompanion").exists()


def test_frozen_inventory_view_preserves_canonical_and_report_inputs(retained, tmp_path):  # noqa: F811
    supplied = os.environ.get("COMPANION_FROZEN_SERVICE_PAYLOAD")
    if not supplied:
        pytest.skip("Explicit verified frozen service payload required")
    root = Path(supplied)
    assert root.is_absolute() and root.resolve(strict=True) == root
    executable = root / "InventoryViewWorker/InventoryViewWorker.exe"
    ordinary(executable)
    assert VIEW_HOST.is_file(), "Built native Inventory owner required"
    attempt, source, policy, _, _ = retained
    workspace = tmp_path / "frozen-inventory"
    workspace.mkdir()
    owner = IsolatedInventoryViews(VIEW_HOST, executable, workspace)
    try:
        with LocalInventoryViews().open(source, policy, attempt.command.business_date) as canonical:
            with owner.open(source, policy, attempt.command.business_date) as isolated:
                for operation, query in (
                    ("query", InventoryQuery(search="COMP")),
                    ("report_inputs", ReportScopeQuery(sales_order=("SO1",))),
                ):
                    params = query.model_dump(mode="json")
                    assert isolated.read(operation, params) == canonical.read(operation, params)
    finally:
        owner.close()
    receipt = json.loads(next(workspace.glob("*/process.json")).read_bytes())
    assert receipt["jobEmpty"] is True and receipt["exitCode"] == 0 and receipt["forcedStop"] is False

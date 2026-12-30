"""Actual packaged export under native ownership on an owned temporary cluster."""

import json
import os
import secrets
import subprocess
from hashlib import sha256
from uuid import UUID, uuid4

import pytest

from book_builder.pilot.backup_archive import BackupTools, verify_archive
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from book_builder.pilot.schema import create_synthetic_instance
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_backup_setup import prepare_export
from pilot_tests.test_database_lifetime import FIXTURE, SETUP, database_installation, wait_ready  # noqa: F401


@pytest.mark.timeout(150, func_only=True)
def test_frozen_export_retains_data_and_empty_native_job(database_installation):  # noqa: F811
    frozen = os.environ.get("PCMRP_PILOT_ENROLLMENT_FROZEN")
    if not frozen:
        pytest.skip("Rebuilt frozen enrollment helper required")
    root = database_installation
    copy_frozen_package(frozen, root / "enrollment", expected="PilotBackendEnrollment.exe")
    bootstrap = json.loads((root / "admin/bootstrap.json").read_text())
    instance = UUID(bootstrap["instance_id"])
    with (root / "database-runtime/export-fixture.log").open("wb") as diagnostic:
        process = subprocess.Popen(
            [str(FIXTURE), "database-runtime", str(root)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=diagnostic,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            wait_ready(process, root)
            database = create_synthetic_instance(
                bootstrap["owner_conninfo"],
                bootstrap_token=UUID(bootstrap["bootstrap_token"]),
                instance_id=instance,
                administrator_sid=bootstrap["administrator_sid"],
                runtime_password=secrets.token_urlsafe(32),
            )
            (root / "backend/instance.id").write_text(str(instance))
            (root / "backend/backend.json").write_text(
                json.dumps(
                    {
                        "schema": "policy-host-1",
                        "synthetic": True,
                        "instance_id": str(instance),
                        "conninfo": database.conninfo,
                    }
                )
            )
            actor = Actor(bootstrap["administrator_sid"], uuid4())
            PolicyService(database).change(actor, ChangeDefault(uuid4(), 1, 18))
            jobs = ReportJobs(database)
            jobs.prepare(actor, command_id=uuid4(), revision=2)
            with jobs.worker() as worker:
                attempt = worker.claim()
                worker.complete(attempt, render_report(attempt.capture))
            prepare_export(root, instance, existing_tools=True)
            request = uuid4().hex
            completed = subprocess.run(
                [str(SETUP), "--root", str(root), "--operation", "ExportBackup", "--request", request],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=75,
            )
            assert completed.returncode == 0, completed.stderr.decode(errors="replace")
            directory = root / "admin/operations" / request
            result = json.loads((directory / "operation.json").read_text())
            receipt = json.loads((directory / "setup.result.json").read_text())
            assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False and receipt["exitCode"] == 0
            assert receipt["operationSha256"] == sha256((directory / "operation.json").read_bytes()).hexdigest().upper()
            tools = BackupTools(
                root / "postgres/bin",
                {
                    name: sha256((root / "postgres/bin" / (name + ".exe")).read_bytes()).hexdigest()
                    for name in ("pg_dump", "pg_restore")
                },
            )
            verified = verify_archive(directory / "archive", result["manifestSha256"].lower(), instance, tools)
            manifest = json.loads(verified.manifest)
            assert manifest["inventory"]["versions"]["rows"] == 2
            assert manifest["inventory"]["commands"]["rows"] == 1
            assert len(manifest["artifacts"]) == 1
        finally:
            try:
                (root / "database-runtime/stop.request").write_text("stop")
            finally:
                try:
                    process.wait(timeout=35)
                except subprocess.TimeoutExpired:
                    process.kill()  # Exact retained native fixture; its Job closes.
                    process.wait(timeout=10)
    assert process.returncode == 0
    terminal = json.loads((root / "database-runtime/supervisor.json").read_text())
    assert terminal["jobEmpty"] is True and terminal["forcedStop"] is False
    assert not (root / "database/data/postmaster.pid").exists()

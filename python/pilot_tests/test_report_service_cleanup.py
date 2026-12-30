"""A terminal service Job can recover a Report whose helper receipt was lost."""

import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.policy import Actor
from book_builder.pilot.report_jobs import ReportBusy, ReportJobs
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.native_deadline import write_service_deadline
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_service_supervisor import service_fixture  # noqa: F401


@pytest.fixture
def stopped_host(tmp_path, policy_instance):
    root = tmp_path / "installation"
    for name in ("admin", "backend", "runtime"):
        (root / name).mkdir(parents=True)
    instance, boot = policy_instance.instance_id, uuid4()
    (root / "admin/cluster.id").write_text(str(instance))
    (root / "backend/instance.id").write_text(str(instance))
    (root / "backend/backend.json").write_text(
        json.dumps(
            {
                "schema": "policy-host-1",
                "synthetic": True,
                "instance_id": str(instance),
                "conninfo": policy_instance.conninfo,
            }
        )
    )
    for name in ("boot.id", "supervisor.launch"):
        (root / "runtime" / name).write_text(boot.hex)
    receipt = {
        "schema": "pilot-supervisor-1",
        "synthetic": True,
        "phase": "stopped",
        "jobEmpty": True,
        "forcedStop": True,
        "bootToken": boot.hex,
        "instanceId": str(instance),
        "workerExitCode": 72,
        "observedAtUtc": "2026-10-01T15:00:00Z",
    }
    (root / "runtime/supervisor.json").write_text(json.dumps(receipt))
    return root, boot


def test_service_receipt_recovers_missing_helper_evidence_without_retry(stopped_host, policy_instance):
    from book_builder.pilot.report_recovery import recover_report

    root, boot = stopped_host
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    prepared = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker(boot_id=boot) as worker:
        attempt = worker.claim()
    assert not (root / "runtime/reports").exists()  # No helper receipt or orphan PDF is needed.
    result = recover_report(root)
    assert result["status"] == "reconciled"
    assert result["instanceId"] == str(policy_instance.instance_id)
    assert result["bootToken"] == boot.hex
    failed = jobs.read(actor, prepared.report_id)
    assert failed.state == "failed" and failed.attempt_id == attempt.attempt_id
    assert failed.error == "worker_lost"
    assert [row["state"] for row in jobs.history(actor, prepared.report_id)] == [
        "queued",
        "running",
        "uncertain",
        "failed",
    ]
    assert recover_report(root)["status"] == "no-change"
    with pytest.raises(KeyError):
        jobs.download(actor, prepared.report_id)
    assert (
        jobs.retry(actor, prepared.report_id, command_id=uuid4(), expected_revision=failed.state_revision).state
        == "queued"
    )
    assert recover_report(root)["status"] == "no-change"
    assert jobs.read(actor, prepared.report_id).state == "queued"


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "partial",
        "running",
        "not_empty",
        "wrong_boot",
        "wrong_instance",
        "wrong_claim",
        "foreign_enrollment",
        "duplicate",
        "alias",
    ],
)
def test_invalid_service_cleanup_cannot_change_report(stopped_host, policy_instance, fault):
    from book_builder.pilot.report_recovery import recover_report

    root, boot = stopped_host
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    prepared = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker(boot_id=boot) as worker:
        worker.claim()
    path = root / "runtime/supervisor.json"
    value = json.loads(path.read_text())
    if fault == "missing":
        path.unlink()
    elif fault == "partial":
        path.write_text('{"schema":')
    elif fault == "wrong_claim":
        (root / "runtime/supervisor.launch").write_text(uuid4().hex)
    elif fault == "foreign_enrollment":
        (root / "admin/cluster.id").write_text(str(uuid4()))
    elif fault == "duplicate":
        path.write_text(path.read_text()[:-1] + ', "jobEmpty": true}')
    elif fault == "alias":
        (root / "alias.json").hardlink_to(path)
    else:
        field, changed = {
            "running": ("phase", "running"),
            "not_empty": ("jobEmpty", False),
            "wrong_boot": ("bootToken", uuid4().hex),
            "wrong_instance": ("instanceId", str(uuid4())),
        }[fault]
        value[field] = changed
        path.write_text(json.dumps(value))
    with pytest.raises((ValueError, OSError)):
        recover_report(root)
    assert jobs.read(actor, prepared.report_id).state == "running"
    assert len(jobs.history(actor, prepared.report_id)) == 2


def test_service_receipt_does_not_cover_a_different_attempt_boot(stopped_host, policy_instance):
    from book_builder.pilot.report_recovery import recover_report

    root, _ = stopped_host
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    prepared = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        worker.claim()
    assert recover_report(root)["status"] == "cleanup-required"
    assert jobs.read(actor, prepared.report_id).state == "uncertain"
    with pytest.raises(ReportBusy):
        jobs.prepare(actor, command_id=uuid4(), revision=1)


def test_recovery_cannot_take_a_live_report_lease(stopped_host, policy_instance):
    from book_builder.pilot.report_recovery import recover_report

    root, boot = stopped_host
    with ReportJobs(policy_instance).worker(boot_id=boot):
        with pytest.raises(ReportBusy):
            recover_report(root)


@pytest.mark.parametrize("status,code", [("reconciled", 0), ("no-change", 0), ("cleanup-required", 1)])
def test_recovery_cli_reports_blocked_capacity_as_failure(enrollment_tool, monkeypatch, capsys, status, code):  # noqa: F811
    from book_builder.pilot import report_recovery

    monkeypatch.setattr(sys, "argv", ["enrollment", "--root", "C:/synthetic", "--mode", "RecoverReport"])
    monkeypatch.setattr(report_recovery, "recover_report", lambda root: {"status": status})
    assert enrollment_tool.main() == code
    assert json.loads(capsys.readouterr().out)["status"] == status


@pytest.mark.timeout(80, func_only=True)
def test_native_terminal_receipt_allows_frozen_recovery(stopped_host, policy_instance, service_fixture):  # noqa: F811
    executable = os.environ.get("PCMRP_PILOT_ENROLLMENT_FROZEN")
    native = (
        Path(__file__).resolve().parents[2]
        / "scripts/probes/policy-service/setup-host/bin/Release/net481/Pcmrp.PilotSetup.exe"
    )
    if not executable or not native.is_file():
        pytest.skip("Rebuilt frozen enrollment entry and native setup host required")
    root, boot = stopped_host
    copy_frozen_package(executable, root / "enrollment", expected="PilotBackendEnrollment.exe")
    (root / "admin/temp").mkdir()
    (root / "admin/operations").mkdir()
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    prepared = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker(boot_id=boot) as worker:
        worker.claim()
    # Only the inert fixture's two synthetic receipts are removed. The actual
    # service supervisor below must create its own claim and terminal evidence.
    (root / "runtime/supervisor.launch").unlink()
    (root / "runtime/supervisor.json").unlink()
    (root / "runtime/temp").mkdir()
    (root / "synthetic.marker").write_text("owned fixture")
    write_service_deadline(root)
    subprocess.run(
        [str(service_fixture), "forced", str(root)],
        check=True,
        capture_output=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    terminal = json.loads((root / "runtime/supervisor.json").read_text())
    assert terminal["jobEmpty"] is True and terminal["forcedStop"] is True
    for status in ("reconciled", "no-change"):
        request = uuid4().hex
        subprocess.run(
            [str(native), "--root", str(root), "--operation", "RecoverReport", "--request", request],
            check=True,
            capture_output=True,
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        operation = root / "admin/operations" / request
        assert json.loads((operation / "operation.json").read_text())["status"] == status
        receipt = json.loads((operation / "setup.result.json").read_text())
        assert receipt["jobEmpty"] is True and receipt["forcedStop"] is False and receipt["exitCode"] == 0
    assert jobs.read(actor, prepared.report_id).state == "failed"

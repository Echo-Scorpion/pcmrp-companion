"""Actual isolated Windows rendering and deadline cleanup, without printing."""

import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.pilot.planning import PilotPlanning
from book_builder.pilot.policy import Actor, PolicyService
from book_builder.pilot.report_attempt import ReportAttempt
from pilot_tests.report_preflight import HOST


@pytest.fixture
def report_host():
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built Windows ReportHost required for process ownership checks")
    return HOST


@pytest.mark.parametrize(
    "frozen", [pytest.param(False, marks=pytest.mark.report_source), True], ids=["source", "frozen"]
)
def test_report_renders_in_owned_child(policy_instance, report_host, tmp_path, frozen):
    from book_builder.pilot.report_execution import ReportExecution

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    capture = PilotPlanning(PolicyService(policy_instance)).capture(actor)
    executable = (
        Path(os.environ.get("PCMRP_PILOT_REPORT_FROZEN", "missing-report-worker")) if frozen else Path(sys.executable)
    )
    if frozen and not executable.is_file():
        pytest.skip("Frozen pilot Report worker not supplied")
    runner = ReportExecution(report_host, executable, tmp_path, source=not frozen)
    attempt = ReportAttempt(policy_instance.instance_id, uuid4(), uuid4(), uuid4(), capture)
    artifact = runner.render(attempt)
    assert artifact.content.startswith(b"%PDF") and artifact.pages == 1
    receipt = json.loads(next(tmp_path.glob("*/*/process.json")).read_text())
    assert receipt == {
        "identity": attempt.identity(),
        "outcome": "exited",
        "jobEmpty": True,
        "forcedStop": False,
        "exitCode": 0,
    }
    assert runner.cleanup_verified(attempt)


def native_attempt(tmp_path):
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), {"synthetic": "process ownership"})
    directory = tmp_path / str(attempt.instance_id) / str(attempt.attempt_id)
    directory.mkdir(parents=True)
    (directory / "capture.json").write_bytes(attempt.payload())
    args = [str(attempt.instance_id), str(attempt.report_id), str(attempt.attempt_id), str(attempt.boot_id)]
    return directory, args


def test_report_deadline_ends_process_and_preserves_receipt(report_host, tmp_path):
    arguments = subprocess.list2cmdline(["-c", "import time; time.sleep(60)"])
    directory, identity = native_attempt(tmp_path)
    process = subprocess.Popen(
        [str(report_host), sys.executable, arguments, str(directory), "200", *identity],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        assert process.wait(timeout=8) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        process.stdin.close()
    receipt = json.loads((directory / "process.json").read_text())
    assert receipt["outcome"] == "deadline_exceeded"
    assert receipt["jobEmpty"] and receipt["forcedStop"]


def test_coordinator_pipe_loss_cancels_owned_work(report_host, tmp_path):
    arguments = subprocess.list2cmdline(["-c", "import time; time.sleep(60)"])
    directory, identity = native_attempt(tmp_path)
    process = subprocess.Popen(
        [str(report_host), sys.executable, arguments, str(directory), "20000", *identity],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        process.stdin.close()
        assert process.wait(timeout=8) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
    receipt = json.loads((directory / "process.json").read_text())
    assert receipt["outcome"] == "coordinator_lost"
    assert receipt["jobEmpty"] and receipt["forcedStop"]


@pytest.mark.report_source
def test_verified_attempt_receipt_releases_uncertain_work_only_for_explicit_retry(
    policy_instance, report_host, tmp_path
):
    from book_builder.pilot.report_execution import ReportExecution
    from book_builder.pilot.report_jobs import ReportJobs

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    runner = ReportExecution(report_host, Path(sys.executable), tmp_path, source=True)
    with jobs.worker() as previous:
        attempt = previous.claim()
        runner.render(attempt)
        # Simulate loss after verified rendering but before database publication.
    with jobs.worker() as resumed:
        assert jobs.read(actor, first.report_id).state == "uncertain"
        receipt = next(tmp_path.glob("*/*/process.json"))
        original = receipt.read_bytes()
        for field in ("instanceId", "reportId", "attemptId", "bootId", "captureSha256"):
            changed = json.loads(original)
            changed["identity"][field] = str(uuid4())
            receipt.write_text(json.dumps(changed))
            assert not resumed.reconcile(runner)
        receipt.write_text('{"identity":')
        assert not resumed.reconcile(runner)
        assert jobs.read(actor, first.report_id).state == "uncertain"
        receipt.write_bytes(original)
        assert resumed.reconcile(runner)
        assert not resumed.reconcile(runner)
        reconciled = jobs.read(actor, first.report_id)
        assert reconciled.state == "failed" and reconciled.error == "worker_lost"
        assert resumed.claim() is None
        with pytest.raises(KeyError):
            jobs.download(actor, first.report_id)
        retried = jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=reconciled.state_revision)
        assert retried.state == "queued"
        next_attempt = resumed.claim()
        assert next_attempt.attempt_id != attempt.attempt_id
        assert next_attempt.capture == attempt.capture
    assert [row["state"] for row in jobs.history(actor, first.report_id)] == [
        "queued",
        "running",
        "uncertain",
        "failed",
        "queued",
        "running",
    ]


def test_report_host_never_launches_the_same_attempt_twice(report_host, tmp_path):
    directory, identity = native_attempt(tmp_path)
    arguments = subprocess.list2cmdline(
        [
            "-c",
            "from pathlib import Path; p=Path('child-runs.txt'); p.write_text(p.read_text()+'x' if p.exists() else 'x')",
        ]
    )
    for expected in (0, 70):
        process = subprocess.Popen(
            [str(report_host), sys.executable, arguments, str(directory), "5000", *identity],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            assert process.wait(timeout=12) == expected
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            process.stdin.close()
        if expected == 0:
            (directory / "process.json").rename(directory / "accepted-process.json")
    assert (directory / "child-runs.txt").read_text() == "x"
    assert not (directory / "process.json").exists()

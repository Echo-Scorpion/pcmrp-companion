"""Real native supervisor ownership without installing a Windows service."""

import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from pilot_tests.native_deadline import write_service_deadline

FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "scripts/probes/policy-service/service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe"
)


@pytest.fixture
def service_fixture():
    if os.name != "nt" or not FIXTURE.is_file():
        pytest.skip("Built Windows ServiceRuntime fixture required")
    return FIXTURE


def test_service_readiness_is_bound_to_profile_process_boot_and_instance(service_fixture):
    result = subprocess.run(
        [str(service_fixture), "profiles"], capture_output=True, timeout=5, creationflags=subprocess.CREATE_NO_WINDOW
    )
    assert result.returncode == 0, result.stderr.decode()
    assert b"17 service profile checks passed" in result.stdout


def test_deadline_faults_are_rejected_before_claiming_a_boot_or_creating_a_process(service_fixture, tmp_path):
    (tmp_path / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    result = subprocess.run(
        [str(service_fixture), "deadlines", str(tmp_path)],
        capture_output=True,
        timeout=5,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    assert b"native deadline admission checks passed" in result.stdout


def test_owned_suspended_process_runs_only_after_single_resume(service_fixture, tmp_path):
    (tmp_path / "runtime/temp").mkdir(parents=True)
    (tmp_path / "backend").mkdir()
    (tmp_path / "runtime/boot.id").write_text(uuid4().hex, encoding="ascii")
    (tmp_path / "backend/instance.id").write_text(str(uuid4()), encoding="ascii")
    write_service_deadline(tmp_path)
    (tmp_path / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    result = subprocess.run(
        [str(service_fixture), "suspended", str(tmp_path)],
        capture_output=True,
        timeout=15,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    assert len(list(tmp_path.glob("child-*.started"))) == 1


@pytest.mark.parametrize("iteration", range(3))
def test_simultaneous_supervisors_cannot_share_a_boot(service_fixture, tmp_path, iteration):
    root = tmp_path / f"race-{iteration}"
    (root / "runtime/temp").mkdir(parents=True)
    (root / "backend").mkdir()
    boot, instance = uuid4(), uuid4()
    (root / "runtime/boot.id").write_text(boot.hex, encoding="ascii")
    (root / "backend/instance.id").write_text(str(instance), encoding="ascii")
    write_service_deadline(root)
    (root / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    result = subprocess.run(
        [str(service_fixture), "race", str(root)],
        capture_output=True,
        timeout=20,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    status = json.loads((root / "runtime/supervisor.json").read_text())
    assert status["phase"] == "stopped" and status["jobEmpty"] is True and status["forcedStop"] is False
    assert status["instanceId"] == str(instance) and status["bootToken"] == boot.hex
    assert (root / "runtime/supervisor.launch").read_text() == boot.hex
    assert status["workerExitCode"] == 0


@pytest.mark.timeout(65, func_only=True)
def test_pilot_grace_expires_then_verifies_forced_job_cleanup(service_fixture, tmp_path):
    # This check deliberately consumes the production 40-second drain budget;
    # its test deadline includes the native startup/forced-stop bounds.
    (tmp_path / "runtime/temp").mkdir(parents=True)
    (tmp_path / "backend").mkdir()
    boot, instance = uuid4(), uuid4()
    (tmp_path / "runtime/boot.id").write_text(boot.hex, encoding="ascii")
    (tmp_path / "backend/instance.id").write_text(str(instance), encoding="ascii")
    write_service_deadline(tmp_path)
    (tmp_path / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    result = subprocess.run(
        [str(service_fixture), "forced", str(tmp_path)],
        capture_output=True,
        timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    status = json.loads((tmp_path / "runtime/supervisor.json").read_text())
    assert status["phase"] == "stopped" and status["jobEmpty"] is True and status["forcedStop"] is True
    assert status["instanceId"] == str(instance) and status["bootToken"] == boot.hex
    assert (tmp_path / "runtime/supervisor.launch").read_text() == boot.hex
    assert status["workerExitCode"] == 73


@pytest.mark.timeout(40, func_only=True)
def test_native_launch_deadline_retains_late_cleanup_owner(service_fixture, tmp_path):
    # The fixture holds a real suspended process past the actual 20-second
    # startup budget, then releases it for cleanup without ever executing it.
    (tmp_path / "runtime/temp").mkdir(parents=True)
    (tmp_path / "backend").mkdir()
    boot, instance = uuid4(), uuid4()
    (tmp_path / "runtime/boot.id").write_text(boot.hex, encoding="ascii")
    (tmp_path / "backend/instance.id").write_text(str(instance), encoding="ascii")
    write_service_deadline(tmp_path)
    (tmp_path / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    result = subprocess.run(
        [str(service_fixture), "late", str(tmp_path)],
        capture_output=True,
        timeout=35,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    status = json.loads((tmp_path / "runtime/supervisor.json").read_text())
    assert status["phase"] == "startup_failed" and status["jobEmpty"] is True and status["forcedStop"] is True
    assert status["instanceId"] == str(instance) and status["bootToken"] == boot.hex
    assert (tmp_path / "runtime/supervisor.launch").read_text() == boot.hex
    assert status["workerExitCode"] == 73
    assert not list(tmp_path.glob("child-*.started"))

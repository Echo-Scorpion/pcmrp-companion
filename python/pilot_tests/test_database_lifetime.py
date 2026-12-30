"""Native ownership of a temporary database, without SCM or machine enrollment."""

import ctypes
import json
import os
import shutil
import socket
import subprocess
import time
from contextlib import ExitStack
from ctypes import wintypes
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest

from pilot_tests.postgres_runtime import copy_runtime
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401

BASE = Path(__file__).resolve().parents[2]
FIXTURE = BASE / "scripts/probes/policy-service/service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe"
SETUP = BASE / "scripts/probes/policy-service/setup-host/bin/Release/net481/Pcmrp.PilotSetup.exe"


def wait_ready(process, root):
    deadline = time.monotonic() + 28
    while time.monotonic() < deadline and process.poll() is None:
        if (root / "database-runtime/ready.json").exists():
            return json.loads((root / "database-runtime/ready.json").read_text())
        time.sleep(0.05)
    raise AssertionError(f"Owned database did not become ready; fixture exit {process.poll()}")


@pytest.fixture
def database_installation(tmp_path, enrollment_tool):  # noqa: F811
    pg_ctl = shutil.which("pg_ctl")
    if os.name != "nt" or not FIXTURE.is_file() or not SETUP.is_file() or not pg_ctl:
        pytest.skip("Built Windows host fixtures and selected PostgreSQL are required")
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", 18447))
        except OSError:
            pytest.skip("Fixed pilot port occupied; existing listeners are untouched")
    root = tmp_path / "owned database lifetime"
    for name in ("admin", "database", "backend"):
        (root / name).mkdir(parents=True)
    enrollment_tool.prepare_cluster(root, "S-1-5-21-1-2-3-1001")
    (root / "admin/temp").mkdir()
    (root / "database-runtime/temp").mkdir(parents=True)
    (root / "database-runtime/boot.id").write_text(uuid4().hex)
    (root / "synthetic.marker").write_text("owned fixture")
    copy_runtime(Path(pg_ctl), root / "postgres")
    subprocess.run(
        [str(SETUP), "--root", str(root), "--operation", "Initialize"],
        check=True,
        capture_output=True,
        timeout=75,
    )
    return root


@pytest.mark.timeout(85, func_only=True)
def test_database_retains_committed_rows_across_verified_stop_and_new_boot(database_installation):
    root = database_installation
    conninfo = json.loads((root / "admin/bootstrap.json").read_text())["owner_conninfo"]
    old_boot = (root / "database-runtime/boot.id").read_text()
    for iteration in range(2):
        diagnostic = root / "database-runtime" / f"fixture-{iteration}.log"
        with diagnostic.open("wb") as output:
            process = subprocess.Popen(
                [str(FIXTURE), "database-runtime", str(root)],
                stdout=subprocess.DEVNULL,
                stderr=output,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        try:
            ready = wait_ready(process, root)
            assert ready["instanceId"] == (root / "admin/cluster.id").read_text()
            assert ready["bootToken"] == (root / "database-runtime/boot.id").read_text()
            with psycopg.connect(conninfo) as connection:
                assert connection.execute("SHOW fsync").fetchone()[0] == "on"
                if iteration == 0:
                    connection.execute("CREATE TABLE lifetime_test (value integer NOT NULL)")
                    connection.execute("INSERT INTO lifetime_test VALUES (42)")
                assert connection.execute("SELECT value FROM lifetime_test").fetchall() == [(42,)]
            with ExitStack() as clients:
                connections = [clients.enter_context(psycopg.connect(conninfo)) for _ in range(8)]
                assert all(
                    client.execute("SELECT value FROM lifetime_test").fetchall() == [(42,)] for client in connections
                )
        finally:
            (root / "database-runtime/stop.request").write_text("stop")
            try:
                process.wait(timeout=35)
            except subprocess.TimeoutExpired:
                process.kill()  # Exact retained fixture handle; its Job closes too.
                process.wait(timeout=10)
        assert process.returncode == 0, diagnostic.read_text(errors="replace")
        receipt = json.loads((root / "database-runtime/supervisor.json").read_text())
        assert receipt["schema"] == "pilot-database-supervisor-1"
        assert receipt["phase"] == "stopped" and receipt["jobEmpty"] is True
        assert receipt["forcedStop"] is False
        assert not (root / "database-runtime/ready.json").exists()
        assert not (root / "database/data/postmaster.pid").exists()
        if iteration == 0:
            # A used boot is rejected until an explicit, verified stopped-boot
            # transition retains its receipt and prepares the next identity.
            rejected = subprocess.run([str(FIXTURE), "database-runtime", str(root)], timeout=5, capture_output=True)
            assert rejected.returncode == 1
            (root / "admin/first-database-stop.json").write_text(json.dumps(receipt))
            for name in ("boot.id", "stop.request", "supervisor.launch", "supervisor.json"):
                (root / "database-runtime" / name).unlink()
            (root / "database-runtime/boot.id").write_text(uuid4().hex)
    assert receipt["bootToken"] != old_boot


def test_application_drains_before_database_expiry_after_delayed_start(database_installation):
    result = subprocess.run(
        [str(FIXTURE), "deadline-order", str(database_installation)],
        capture_output=True,
        timeout=40,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode()
    for profile in ("runtime", "database-runtime"):
        receipt = json.loads((database_installation / profile / "supervisor.json").read_text())
        assert receipt["phase"] == "stopped" and receipt["jobEmpty"] is True
        assert receipt["forcedStop"] is False
    app = json.loads((database_installation / "runtime/supervisor.json").read_text())
    assert app["workerExitCode"] == 0


def test_database_refuses_existing_pid_evidence_without_adoption(database_installation):
    root = database_installation
    retained = root / "database/data/postmaster.pid"
    retained.write_text("retained prior cluster evidence\n")
    result = subprocess.run([str(FIXTURE), "database-runtime", str(root)], capture_output=True, timeout=5)
    assert result.returncode == 1
    assert retained.read_text() == "retained prior cluster evidence\n"
    assert not (root / "database-runtime/supervisor.launch").exists()
    assert not (root / "database-runtime/ready.json").exists()


def test_database_service_rejects_arbitrary_registration_or_runtime_arguments():
    service = BASE / "scripts/probes/policy-service/database/bin/Release/net481/Pcmrp.PilotDatabase.exe"
    if os.name != "nt" or not service.is_file():
        pytest.skip("Built fixed Windows database service required")
    assert subprocess.run([str(service), "--root", "somewhere"], capture_output=True, timeout=5).returncode == 2
    # Registration must fail before SCM access: this binary is not at its fixed
    # protected ProgramData installation path, even if the test user is admin.
    assert subprocess.run([str(service), "--register"], capture_output=True, timeout=5).returncode == 1


def test_failed_database_start_keeps_terminal_cleanup_and_refuses_blind_retry(database_installation):
    root = database_installation
    with (root / "database/postgresql.conf").open("a") as config:
        config.write("\nnot_a_valid_postgresql_setting = on\n")
    command = [str(FIXTURE), "database-runtime", str(root)]
    result = subprocess.run(command, capture_output=True, timeout=30)
    assert result.returncode == 1
    receipt = json.loads((root / "database-runtime/supervisor.json").read_text())
    assert receipt["phase"] == "startup_failed" and receipt["jobEmpty"] is True
    assert not (root / "database-runtime/ready.json").exists()
    assert subprocess.run(command, capture_output=True, timeout=5).returncode == 1
    assert json.loads((root / "database-runtime/supervisor.json").read_text()) == receipt


@pytest.mark.timeout(45, func_only=True)
@pytest.mark.parametrize("timing", ["before_stop", "during_signal"])
def test_changed_postmaster_file_cannot_redirect_shutdown(database_installation, timing):
    root = database_installation
    process = subprocess.Popen(
        [str(FIXTURE), "database-signal-race" if timing == "during_signal" else "database-runtime", str(root)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        wait_ready(process, root)
        if timing == "during_signal":
            (root / "database-runtime/stop.request").write_text("stop")
            deadline = time.monotonic() + 6
            while not (root / "signal-held").exists() and time.monotonic() < deadline:
                time.sleep(0.02)
            assert (root / "signal-held").is_file()
        retained = root / "database/data/postmaster.pid"
        lines = retained.read_text().splitlines()
        # The test process is deliberately outside the database Job. A damaged
        # control file must never cause a stop signal to be sent to this PID.
        lines[0] = str(os.getpid())
        retained.write_text("\n".join(lines) + "\n")
    finally:
        (root / "signal-release").write_text("release")
        (root / "database-runtime/stop.request").write_text("stop")
        try:
            process.wait(timeout=35)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)
    assert process.returncode == 0
    receipt = json.loads((root / "database-runtime/supervisor.json").read_text())
    assert receipt["phase"] == "stopped" and receipt["jobEmpty"] is True
    assert receipt["forcedStop"] is False
    assert not (root / "database-runtime/ready.json").exists()


@pytest.mark.timeout(45, func_only=True)
def test_database_owner_loss_ends_postmaster_without_inventing_cleanup_receipt(database_installation):
    root = database_installation
    process = subprocess.Popen(
        [str(FIXTURE), "database-runtime", str(root)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    held = None
    try:
        wait_ready(process, root)
        pid = int((root / "database/data/postmaster.pid").read_text().splitlines()[0])
        held = kernel.OpenProcess(0x100000, False, pid)
        assert held
        process.kill()  # Exact retained supervisor handle simulates its loss.
        process.wait(timeout=10)
        assert kernel.WaitForSingleObject(held, 5000) == 0
        assert not (root / "database-runtime/supervisor.json").exists()
        assert (root / "database-runtime/supervisor.launch").exists()
        result = subprocess.run([str(FIXTURE), "database-runtime", str(root)], capture_output=True, timeout=5)
        assert result.returncode == 1
        assert not (root / "database-runtime/supervisor.json").exists()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        if held:
            kernel.CloseHandle(held)

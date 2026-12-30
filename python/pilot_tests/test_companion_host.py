"""Fixed permanent native profiles against synthetic, explicitly owned fixtures."""

import json
import socket
import subprocess
import time
from contextlib import contextmanager
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from book_builder.service.host_history import prepare_boot, read_terminal_cleanup
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_database_lifetime import BASE, database_installation  # noqa: F401

HOST = BASE / "scripts/service/host-tests/bin/Release/net481/Pcmrp.CompanionHostTests.exe"


@contextmanager
def native(root, command, runtime):
    process = subprocess.Popen(
        [str(HOST), *command],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        yield process
    finally:
        if process.poll() is None:
            (root / runtime / "stop.request").write_text("stop", encoding="ascii")
            try:
                process.wait(timeout=35)
            except subprocess.TimeoutExpired:
                process.kill()  # Exact fixture handle: its owned Job closes.
                process.wait(timeout=5)
        process.stderr.close()


def host_ready(root, process):
    deadline = time.monotonic() + 28
    while not (root / "host-ready").exists():
        assert process.poll() is None, "Native fixture exited before readiness"
        assert time.monotonic() < deadline, "Native fixture startup deadline"
        time.sleep(0.02)


def test_companion_profile_admission_and_existing_pilot_profiles():
    old = BASE / "scripts/probes/policy-service/service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe"
    for program in (HOST, old):
        result = subprocess.run([str(program), "profiles"], capture_output=True, timeout=10)
        assert result.returncode == 0, result.stderr.decode()


@pytest.mark.parametrize("component", ["service", "database"])
def test_companion_entry_refuses_arbitrary_paths_and_registration_away_from_enrollment(component):
    name = "Pcmrp.CompanionService" if component == "service" else "Pcmrp.CompanionDatabase"
    entry = BASE / "scripts/service" / component / "bin/Release/net481" / f"{name}.exe"
    assert subprocess.run([str(entry), "--root", "somewhere"], capture_output=True, timeout=5).returncode == 2
    assert subprocess.run([str(entry), "--register"], capture_output=True, timeout=5).returncode == 1


@pytest.mark.parametrize("failure", ["source_missing", "source_nil", "worker_wrong_source", "worker_exit", None])
def test_companion_native_lifetime_binds_source_and_records_owned_stop(tmp_path, failure):
    root = tmp_path / "companion"
    (root / "runtime/temp").mkdir(parents=True)
    (root / "backend").mkdir()
    (root / "synthetic.marker").write_text("test", encoding="ascii")
    (root / "runtime/boot.id").write_text(uuid4().hex, encoding="ascii")
    (root / "backend/instance.id").write_text(str(uuid4()), encoding="ascii")
    source = str(uuid4())
    if failure != "source_missing":
        (root / "backend/source-instance.id").write_text(
            "00000000-0000-0000-0000-000000000000" if failure == "source_nil" else source, encoding="ascii"
        )
    child = "child-wrong-source" if failure == "worker_wrong_source" else "child"
    if failure == "worker_exit":
        child = "invalid-fixture-command"
    command = ["runtime", str(root), str(HOST), subprocess.list2cmdline([child, str(root)])]
    with native(root, command, "runtime") as process:
        if failure is None:
            host_ready(root, process)
            running = json.loads((root / "runtime/supervisor.json").read_bytes())
            assert running["phase"] == "running" and running["sourceInstanceId"] == source
            (root / "runtime/stop.request").write_text("stop", encoding="ascii")
        _, error = process.communicate(timeout=12)
        assert process.returncode == (0 if failure is None else 1), error.decode()
    if failure in ("source_missing", "source_nil"):
        assert not (root / "runtime/supervisor.launch").exists()
        return
    terminal = json.loads((root / "runtime/supervisor.json").read_bytes())
    assert terminal["schema"] == "companion-supervisor-1" and "synthetic" not in terminal
    assert terminal["jobEmpty"]
    assert terminal["phase"] == ("stopped" if failure is None else "startup_failed")
    if failure is None:
        assert not terminal["forcedStop"] and terminal["workerExitCode"] == 0
    before = (root / "runtime/supervisor.json").read_bytes()
    result = subprocess.run([str(HOST), *command], capture_output=True, timeout=5)
    assert result.returncode == 1 and (root / "runtime/supervisor.json").read_bytes() == before


@pytest.mark.timeout(85, func_only=True)
def test_companion_database_retains_rows_without_pilot_expiry(database_installation):  # noqa: F811
    # Reuse only the synthetic cluster initializer; no enrolled pilot is altered.
    root = database_installation
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", 15434))
        except OSError:
            pytest.skip("Fixed service database fixture port occupied; listener untouched")
    path = root / "database/postgresql.conf"
    original = path.read_text(encoding="utf-8")
    assert "18447" in original
    path.write_text(original.replace("18447", "15434"), encoding="utf-8")
    conninfo = make_conninfo(json.loads((root / "admin/bootstrap.json").read_bytes())["owner_conninfo"], port=15434)
    for iteration in range(2):
        with native(root, ["database", str(root)], "database-runtime") as process:
            host_ready(root, process)
            ready = json.loads((root / "database-runtime/ready.json").read_bytes())
            assert ready["schema"] == "companion-database-ready-1" and len(ready) == 4
            assert ready["port"] == 15434
            with psycopg.connect(conninfo) as connection:
                if iteration == 0:
                    connection.execute("CREATE TABLE permanent_fixture (value integer)")
                    connection.execute("INSERT INTO permanent_fixture VALUES (42)")
                assert connection.execute("SELECT value FROM permanent_fixture").fetchall() == [(42,)]
            (root / "database-runtime/stop.request").write_text("stop", encoding="ascii")
            _, error = process.communicate(timeout=35)
            assert process.returncode == 0, error.decode()
        receipt = json.loads((root / "database-runtime/supervisor.json").read_bytes())
        assert receipt["schema"] == "companion-database-supervisor-1" and "synthetic" not in receipt
        assert receipt["jobEmpty"] and not receipt["forcedStop"] and receipt["startExitCode"] == 0
        assert not (root / "database-runtime/ready.json").exists()
        assert not (root / "database/data/postmaster.pid").exists()
        if iteration == 0:
            refused = subprocess.run([str(HOST), "database", str(root)], capture_output=True, timeout=5)
            assert refused.returncode == 1
            old_boot = read_terminal_cleanup(root, "database").boot_id.hex
            result = prepare_boot(root, "database")
            assert result["previousBoot"] == old_boot and result["bootToken"] != old_boot
            assert (root / "admin/boots/database" / old_boot / "complete.json").is_file()
            (root / "host-ready").unlink()

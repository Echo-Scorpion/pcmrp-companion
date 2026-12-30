"""Administrator preparation retains exact stopped-boot history and Reports."""

import json
from uuid import uuid4

import pytest


@pytest.fixture
def stopped_host(tmp_path):
    root = tmp_path.resolve()
    instance, boot = uuid4(), uuid4()
    for name in ("admin", "backend", "database", "runtime/temp", "runtime/reports", "database-runtime/temp"):
        (root / name).mkdir(parents=True, exist_ok=True)
    for name in ("admin/cluster.id", "backend/instance.id", "database/instance.id"):
        (root / name).write_text(str(instance))
    (root / "runtime/boot.id").write_text(boot.hex)
    (root / "runtime/deadline.txt").write_text(
        f"pilot-app-deadline-1\n{instance}\n{boot.hex}\n{uuid4().hex}\n2800000", encoding="ascii"
    )
    (root / "runtime/supervisor.launch").write_text(boot.hex)
    (root / "runtime/supervisor.json").write_text(
        json.dumps(
            {
                "schema": "pilot-supervisor-1",
                "synthetic": True,
                "phase": "stopped",
                "jobEmpty": True,
                "forcedStop": False,
                "bootToken": boot.hex,
                "instanceId": str(instance),
                "workerExitCode": 0,
                "observedAtUtc": "2026-10-01T17:00:00Z",
            }
        )
    )
    return root, instance, boot


def test_next_boot_keeps_exact_history_and_retained_report(stopped_host):
    from book_builder.pilot.boot_history import prepare_boot

    root, instance, boot = stopped_host
    report = root / "runtime/reports/unfinished-capture.json"
    report.write_bytes(b"retained input; never regenerate or delete")
    old = {path.name: path.read_bytes() for path in (root / "runtime").iterdir() if path.is_file()}
    result = prepare_boot(root, "app")
    assert result["schema"] == "pilot-boot-prepared-1"
    assert result["instanceId"] == str(instance)
    assert result["previousBoot"] == boot.hex
    assert result["bootToken"] != boot.hex
    assert (root / "runtime/boot.id").read_text() == result["bootToken"]
    archive = root / "admin/boots/app" / boot.hex
    assert {name: (archive / name).read_bytes() for name in old} == old
    assert not (root / "runtime/supervisor.launch").exists()
    assert not (root / "runtime/deadline.txt").exists()
    assert report.read_bytes() == b"retained input; never regenerate or delete"


@pytest.mark.parametrize("profile,directory", [("app", "runtime"), ("database", "database-runtime")])
def test_first_boot_is_created_once_without_inventing_prior_cleanup(stopped_host, profile, directory):
    from book_builder.pilot.boot_history import prepare_boot

    root, instance, _ = stopped_host
    for path in (root / "runtime").iterdir():
        if path.is_file():
            path.unlink()
    result = prepare_boot(root, profile)
    assert result["previousBoot"] is None
    assert result["instanceId"] == str(instance)
    assert (root / directory / "boot.id").read_text() == result["bootToken"]
    assert not (root / directory / "supervisor.json").exists()
    with pytest.raises(ValueError):
        prepare_boot(root, profile)


def test_database_rotation_uses_database_receipt_and_preserves_app_boot(stopped_host):
    from book_builder.pilot.boot_history import prepare_boot

    root, _, app_boot = stopped_host
    database_boot = uuid4()
    prior = json.loads((root / "runtime/supervisor.json").read_text())
    prior.update(schema="pilot-database-supervisor-1", bootToken=database_boot.hex, startExitCode=0)
    del prior["workerExitCode"]
    (root / "database-runtime/boot.id").write_text(database_boot.hex)
    (root / "database-runtime/supervisor.launch").write_text(database_boot.hex)
    (root / "database-runtime/supervisor.json").write_text(json.dumps(prior))
    result = prepare_boot(root, "database")
    assert result["previousBoot"] == database_boot.hex
    assert (root / "runtime/boot.id").read_text() == app_boot.hex
    assert (root / "runtime/supervisor.launch").read_text() == app_boot.hex
    assert (root / "admin/boots/database" / database_boot.hex / "complete.json").is_file()


def test_database_pid_evidence_is_retained_for_explicit_recovery(stopped_host):
    from book_builder.pilot.boot_history import prepare_boot

    root, _, _ = stopped_host
    (root / "database/data").mkdir()
    marker = root / "database/data/postmaster.pid"
    marker.write_text("retained uncertain process identity")
    with pytest.raises(ValueError, match="PID"):
        prepare_boot(root, "database")
    assert marker.read_text() == "retained uncertain process identity"
    assert not (root / "database-runtime/boot.id").exists()


@pytest.mark.parametrize(
    "changes",
    [
        {"jobEmpty": False},
        {"jobEmpty": "true"},
        {"phase": "running"},
        {"instanceId": str(uuid4())},
        {"bootToken": uuid4().hex},
        {"schema": "pilot-database-supervisor-1"},
        {"forcedStop": 0},
    ],
)
def test_uncertain_cleanup_cannot_replace_boot_or_release_history(stopped_host, changes):
    from book_builder.pilot.boot_history import prepare_boot

    root, _, boot = stopped_host
    path = root / "runtime/supervisor.json"
    value = json.loads(path.read_text())
    value.update(changes)
    path.write_text(json.dumps(value))
    with pytest.raises(ValueError):
        prepare_boot(root, "app")
    assert (root / "runtime/boot.id").read_text() == boot.hex
    assert not (root / "admin/boots").exists()


@pytest.mark.parametrize("name", ["unexpected.txt", "temp/unfinished.tmp"])
def test_unexpected_runtime_work_is_preserved_for_inspection(stopped_host, name):
    from book_builder.pilot.boot_history import prepare_boot

    root, _, boot = stopped_host
    path = root / "runtime" / name
    path.write_bytes(b"preserve")
    with pytest.raises(ValueError):
        prepare_boot(root, "app")
    assert path.read_bytes() == b"preserve"
    assert (root / "runtime/boot.id").read_text() == boot.hex


def test_archive_write_failure_keeps_old_boot_and_blocks_blind_retry(stopped_host, monkeypatch):
    from pathlib import Path

    from book_builder.pilot.boot_history import prepare_boot

    root, _, boot = stopped_host
    archive = root / "admin/boots/app" / boot.hex
    original = Path.open

    def disk_failure(path, *args, **kwargs):
        if path == archive / "supervisor.json":
            raise OSError("simulated archive storage failure")
        return original(path, *args, **kwargs)

    with monkeypatch.context() as fault:
        fault.setattr(Path, "open", disk_failure)
        with pytest.raises(OSError):
            prepare_boot(root, "app")
    assert (root / "runtime/boot.id").read_text() == boot.hex
    assert (root / "runtime/supervisor.launch").read_text() == boot.hex
    assert (archive / "preparation.json").is_file()
    assert not (archive / "complete.json").exists()
    with pytest.raises(FileExistsError):
        prepare_boot(root, "app")


def test_database_evidence_cannot_authorize_report_cleanup(stopped_host):
    from book_builder.pilot.report_recovery import StoppedServiceCleanup

    root, instance, boot = stopped_host
    value = json.loads((root / "runtime/supervisor.json").read_text())
    value.update(schema="pilot-database-supervisor-1", startExitCode=0)
    del value["workerExitCode"]
    for name in ("boot.id", "supervisor.launch"):
        (root / "database-runtime" / name).write_text(boot.hex)
    (root / "database-runtime/supervisor.json").write_text(json.dumps(value))
    # Even the same instance and boot cannot make a database receipt cover the
    # app's Report process tree. Report recovery always selects the app schema.
    (root / "runtime/supervisor.json").write_text(json.dumps(value))
    with pytest.raises(ValueError):
        StoppedServiceCleanup(root, instance)


def test_pilot_boot_write_failure_does_not_allow_initial_retry(stopped_host, monkeypatch):
    from book_builder import boot_archive
    from book_builder.pilot.boot_history import prepare_boot

    root, _, boot = stopped_host
    write = boot_archive._write_new

    def fail(path, value):
        if path == root / "runtime/boot.id":
            raise OSError("synthetic boot write failure")
        write(path, value)

    with monkeypatch.context() as patch:
        patch.setattr(boot_archive, "_write_new", fail)
        with pytest.raises(OSError):
            prepare_boot(root, "app")
    archive = root / "admin/boots/app" / boot.hex
    assert (archive / "supervisor.json").is_file() and not (archive / "complete.json").exists()
    with pytest.raises(FileExistsError):
        prepare_boot(root, "app")
    assert not (root / "admin/boots/app/initial").exists()

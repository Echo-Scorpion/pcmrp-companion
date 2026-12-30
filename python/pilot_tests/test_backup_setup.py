"""Installed export admission binds only fixed protected enrollment inputs."""

import json
from hashlib import sha256
from uuid import uuid4

import pytest
from psycopg.conninfo import conninfo_to_dict

from book_builder.pilot import backup_setup
from book_builder.pilot.backup_archive import BackupToolError, verify_archive
from pilot_tests.postgres_runtime import copy_backup_tools
from pilot_tests.test_backup_archive import backup_tools  # noqa: F401
from pilot_tests.test_principal_commands import unconnected_principal  # noqa: F401
from pilot_tests.test_principal_setup import principal_root  # noqa: F401


def prepare_export(root, instance, binaries=None, *, existing_tools=False):
    runtime = root / "runtime"
    runtime.mkdir()
    boot = uuid4().hex
    (runtime / "boot.id").write_text(boot)
    (runtime / "supervisor.launch").write_text(boot)
    (runtime / "supervisor.json").write_text(
        json.dumps(
            {
                "schema": "pilot-supervisor-1",
                "synthetic": True,
                "phase": "stopped",
                "jobEmpty": True,
                "forcedStop": False,
                "bootToken": boot,
                "instanceId": str(instance),
                "workerExitCode": 0,
                "observedAtUtc": "2026-10-06T15:47:00Z",
            }
        )
    )
    tools = root / "postgres/bin"
    if existing_tools:
        assert tools.is_dir()
    elif binaries is not None:
        copy_backup_tools(binaries, tools)
    else:
        tools.mkdir(parents=True)
        for name in ("pg_dump", "pg_restore"):
            (tools / (name + ".exe")).write_bytes(b"inert tool; never executed")
    entries = [
        {
            "path": "postgres/bin/" + name + ".exe",
            "bytes": (tools / (name + ".exe")).stat().st_size,
            "sha256": sha256((tools / (name + ".exe")).read_bytes()).hexdigest().upper(),
        }
        for name in ("pg_dump", "pg_restore")
    ]
    manifest = {"schema": "pilot-payload-1", "synthetic": True, "stage": "inputs-only", "files": entries}
    path = root / "payload-manifest.json"
    path.write_text(json.dumps(manifest))
    owner = {
        "schema": "pilot-host-owner-1",
        "synthetic": True,
        "phase": "disabled",
        "instanceId": str(instance),
        "root": str(root),
        "packageIdentity": sha256(path.read_bytes()).hexdigest().upper(),
    }
    (root / "ownership.json").write_text(json.dumps(owner))
    operation = root / "admin/operations" / uuid4().hex
    operation.mkdir(parents=True)
    (operation / "setup.launch").write_text(str(instance))
    return operation


@pytest.mark.parametrize(
    "fault",
    [
        "request",
        "launch",
        "app_boot",
        "app_running",
        "app_job",
        "host_ready",
        "host_instance",
        "host_root",
        "manifest",
        "tool",
        "linked",
        "missing_tool",
        "duplicate_tool",
    ],
)
def test_invalid_export_admission_never_connects_or_starts_a_tool(unconnected_principal, monkeypatch, fault):  # noqa: F811
    root, instance = unconnected_principal
    operation = prepare_export(root, instance)
    if fault == "request":
        operation = root / "admin" / uuid4().hex
        operation.mkdir()
    elif fault == "launch":
        (operation / "setup.launch").write_text(str(uuid4()))
    elif fault == "app_boot":
        (root / "runtime/boot.id").write_text(uuid4().hex)
    elif fault in ("app_running", "app_job"):
        path = root / "runtime/supervisor.json"
        value = json.loads(path.read_text())
        value["phase" if fault == "app_running" else "jobEmpty"] = "running" if fault == "app_running" else False
        path.write_text(json.dumps(value))
    elif fault.startswith("host_"):
        path = root / "ownership.json"
        value = json.loads(path.read_text())
        key, changed = {
            "host_ready": ("phase", "ready"),
            "host_instance": ("instanceId", str(uuid4())),
            "host_root": ("root", str(root.parent)),
        }[fault]
        value[key] = changed
        path.write_text(json.dumps(value))
    elif fault == "manifest":
        with (root / "payload-manifest.json").open("ab") as output:
            output.write(b" ")
    elif fault == "tool":
        (root / "postgres/bin/pg_dump.exe").write_bytes(b"changed")
    elif fault == "linked":
        (root / "alias").hardlink_to(root / "payload-manifest.json")
    else:
        path = root / "payload-manifest.json"
        value = json.loads(path.read_text())
        value["files"] = value["files"][:1] * (2 if fault == "duplicate_tool" else 1)
        path.write_text(json.dumps(value))
        owner = json.loads((root / "ownership.json").read_text())
        owner["packageIdentity"] = sha256(path.read_bytes()).hexdigest().upper()
        (root / "ownership.json").write_text(json.dumps(owner))

    def forbidden(*_, **__):
        pytest.fail("Invalid installed export reached the archive owner")

    monkeypatch.setattr(backup_setup, "export_archive", forbidden)
    with pytest.raises(ValueError):
        backup_setup.export_request(root, operation)
    assert not (operation / "archive").exists()


@pytest.mark.parametrize("grouped", [False, True])
def test_export_keeps_safe_tool_failure_evidence(unconnected_principal, monkeypatch, grouped):  # noqa: F811
    root, instance = unconnected_principal
    operation = prepare_export(root, instance)
    diagnostic = {
        "tool": "pg_dump",
        "category": "cleanup",
        "exitCode": None,
        "childExited": False,
        "forcedStop": False,
        "stderrBytes": 0,
        "stderrPrefixSha256": sha256(b"").hexdigest(),
    }

    def fail(*_):
        error = BackupToolError(diagnostic)
        if grouped:
            raise ExceptionGroup("tool cleanup", [ExceptionGroup("facts", [error]), OSError("private diagnostic")])
        raise error

    monkeypatch.setattr(backup_setup, "export_archive", fail)
    with pytest.raises(ExceptionGroup if grouped else BackupToolError):
        backup_setup.export_request(root, operation)
    evidence = json.loads((operation / "backup.failure.json").read_text())
    assert evidence["requestId"] == operation.name and evidence["diagnostics"] == [diagnostic]
    assert "private diagnostic" not in (operation / "backup.failure.json").read_text()
    assert not (operation / "operation.json").exists()


def test_installed_export_reads_enrolled_database_and_seals_exact_archive(
    principal_root,  # noqa: F811
    policy_instance,
    local_postgres,
    backup_tools,  # noqa: F811
    monkeypatch,
):
    target = conninfo_to_dict(local_postgres.conninfo)
    monkeypatch.setattr(backup_setup, "DATABASE_PORT", int(target["port"]))
    monkeypatch.setattr(backup_setup, "BOOTSTRAP_ROLE", target["user"])
    operation = prepare_export(principal_root, policy_instance.instance_id, backup_tools.directory)
    result = backup_setup.export_request(principal_root, operation)
    assert result["instanceId"] == str(policy_instance.instance_id)
    assert result["requestId"] == operation.name
    assert result["appBootToken"] == (principal_root / "runtime/boot.id").read_text()
    verified = verify_archive(
        operation / "archive", result["manifestSha256"].lower(), policy_instance.instance_id, backup_tools
    )
    assert len(verified.content) == result["archiveBytes"]
    assert sha256(verified.content).hexdigest().upper() == result["archiveSha256"]
    with pytest.raises(FileExistsError):
        backup_setup.export_request(principal_root, operation)

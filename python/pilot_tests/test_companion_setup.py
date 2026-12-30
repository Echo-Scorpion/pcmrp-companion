"""Actual native setup owner, fixed commands and separate owned database lifetime."""

import json
import os
import shutil
import socket
import subprocess
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest

from book_builder.service import host_enrollment
from book_builder.service.database import ServiceRuntimeDatabase
from book_builder.service.host_history import read_terminal_cleanup
from book_builder.service.policy import PolicyService
from pilot_tests.companion_host_admission import invoke_host_setup, read_host_receipt
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.postgres_runtime import copy_runtime
from pilot_tests.test_companion_enrollment import BASE, selected  # noqa: F401
from pilot_tests.test_companion_host import host_ready, native
from pilot_tests.test_service_policy import ADMIN, baseline
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE

SETUP = BASE / "scripts/service/setup-host/bin/Release/net481/Pcmrp.CompanionSetup.exe"
CHILD = BASE / "scripts/service/setup-tests/bin/Release/net481/Pcmrp.CompanionSetupFixture.exe"


def run(root, mode, expected=0, request=None):
    request = request or uuid4().hex
    result = subprocess.run(
        [str(SETUP), "--root", str(root), "--operation", mode, "--request", request],
        capture_output=True,
        timeout=75,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == expected, result.stderr.decode()
    directory = root / "admin/operations" / request
    return directory, result


def receipt(directory, *, exit_code=0, verified=True):
    value = json.loads((directory / "setup.result.json").read_bytes())
    assert value["schema"] == "companion-setup-result-1" and "synthetic" not in value
    assert value["jobEmpty"] is True and value["forcedStop"] is False
    assert value["exitCode"] == exit_code and value["operationVerified"] is verified
    return value


@pytest.mark.parametrize("mode,request_id", [("Run", None), ("Prepare", "../escape"), ("Enroll", "A" * 32)])
def test_native_setup_rejects_unfixed_commands_without_writes(selected, mode, request_id):  # noqa: F811
    directory, _ = run(selected, mode, expected=1, request=request_id)
    assert not directory.exists() and not any((selected / "admin/operations").iterdir())


@pytest.mark.parametrize("scenario,code", [("failed-child", 7), ("missing-result", 0)])
def test_failed_or_unverified_operation_retains_observed_child_cleanup(selected, scenario, code):  # noqa: F811
    enrollment = selected / "enrollment"
    enrollment.mkdir()
    shutil.copyfile(CHILD, enrollment / "CompanionEnrollment.exe")
    (selected / "synthetic.marker").write_text(scenario, encoding="ascii")
    directory, _ = run(selected, "Prepare", expected=1)
    value = receipt(directory, exit_code=code, verified=False)
    assert value["operationSha256"] is None
    before = (directory / "setup.result.json").read_bytes()
    run(selected, "Prepare", expected=1, request=directory.name)
    assert (directory / "setup.result.json").read_bytes() == before


def test_initialization_failure_is_claimed_across_new_requests(selected):  # noqa: F811
    host_enrollment.prepare_cluster(selected)
    binaries = selected / "postgres/bin"
    binaries.mkdir(parents=True)
    shutil.copyfile(CHILD, binaries / "initdb.exe")
    (selected / "synthetic.marker").write_text("missing-result", encoding="ascii")
    directory, _ = run(selected, "Initialize", expected=1)
    receipt(directory, verified=False)
    assert (selected / "admin/initialize.launch").read_text(encoding="ascii") == directory.name
    again, _ = run(selected, "Initialize", expected=1)
    assert not again.exists() and not (selected / "database/data").exists()


def test_initializer_uses_only_the_temporarily_granted_directory(selected):  # noqa: F811
    host_enrollment.prepare_cluster(selected)
    binaries = selected / "postgres/bin"
    binaries.mkdir(parents=True)
    shutil.copyfile(CHILD, binaries / "initdb.exe")
    (selected / "synthetic.marker").write_text("initializer-temp", encoding="ascii")
    directory, _ = run(selected, "Initialize", expected=1)
    receipt(directory, verified=False)  # Inert child writes no database.
    assert not (directory / "temp").exists()
    assert (selected / "admin/temp/fixture-output").read_text() == "temporary write verified"


@pytest.mark.parametrize("fault", ["missing", "retained-file", "retained-directory"])
def test_initializer_rejects_unavailable_or_retained_temp_before_claim(selected, fault):  # noqa: F811
    host_enrollment.prepare_cluster(selected)
    binaries = selected / "postgres/bin"
    binaries.mkdir(parents=True)
    shutil.copyfile(CHILD, binaries / "initdb.exe")
    (selected / "synthetic.marker").write_text("initializer-temp", encoding="ascii")
    temporary = selected / "admin/temp"
    if fault == "missing":
        temporary.rmdir()
    elif fault == "retained-file":
        (temporary / "prior-output").write_text("retained", encoding="ascii")
    else:
        (temporary / "prior-output").mkdir()
    directory, _ = run(selected, "Initialize", expected=1)
    assert not directory.exists() and not (selected / "admin/initialize.launch").exists()
    if fault != "missing":
        assert (temporary / "prior-output").exists()


@pytest.mark.parametrize("identity", ["service.id", "source-instance.id"])
def test_initializer_rejects_changed_selected_identity_before_claim(selected, identity):  # noqa: F811
    host_enrollment.prepare_cluster(selected)
    binaries = selected / "postgres/bin"
    binaries.mkdir(parents=True)
    shutil.copyfile(CHILD, binaries / "initdb.exe")
    (selected / "synthetic.marker").write_text("missing-result", encoding="ascii")
    (selected / "admin" / identity).write_text(str(uuid4()), encoding="ascii")
    directory, _ = run(selected, "Initialize", expected=1)
    assert not directory.exists() and not (selected / "admin/initialize.launch").exists()
    assert not (selected / "database/data").exists()


def test_native_root_with_trailing_separator_is_rejected_before_claim(selected):  # noqa: F811
    (selected / "enrollment").mkdir()
    shutil.copyfile(CHILD, selected / "enrollment/CompanionEnrollment.exe")
    (selected / "synthetic.marker").write_text("missing-result", encoding="ascii")
    result = subprocess.run(
        [str(SETUP), "--root", str(selected) + "\\", "--operation", "Prepare", "--request", uuid4().hex],
        capture_output=True,
        timeout=5,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 1
    assert not any((selected / "admin/operations").iterdir())


@pytest.mark.timeout(150, func_only=True)
def test_frozen_new_cluster_enrollment_and_verified_database_boots(selected):  # noqa: F811
    entry = os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN")
    pg_ctl = shutil.which("pg_ctl")
    if not entry or not pg_ctl:
        pytest.skip("Rebuilt Companion enrollment and selected PostgreSQL required")
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", 15434))
        except OSError:
            pytest.skip("Fixed Companion fixture port occupied; existing listener untouched")
    root = selected
    (root / "setup-host").mkdir()
    shutil.copyfile(SETUP, root / "setup-host/Pcmrp.CompanionSetup.exe")
    copy_frozen_package(entry, root / "enrollment", expected="CompanionEnrollment.exe")
    copy_runtime(Path(pg_ctl), root / "postgres")
    for name in ("database-runtime/temp", "runtime/temp", "runtime/views"):
        (root / name).mkdir(parents=True)
    (root / "synthetic.marker").write_text("owned fixture", encoding="ascii")
    for mode in ("Prepare", "Initialize", "PrepareDatabaseBoot"):
        directory, _ = invoke_host_setup(root, mode)
        value = receipt(directory)
        assert (value["operationSha256"] is None) == (mode == "Initialize")
    bootstrap = json.loads((root / "admin/bootstrap.json").read_bytes())
    with native(root, ["database", str(root)], "database-runtime") as process:
        host_ready(root, process)
        assert read_host_receipt(root, "database", "Ready")["instanceId"] == (root / "admin/cluster.id").read_text()
        with psycopg.connect(bootstrap["owner_conninfo"]) as connection:
            assert connection.execute("SHOW pcmrp.service_bootstrap").fetchone()[0] == bootstrap["bootstrap_token"]
            assert connection.execute("SELECT current_user").fetchone()[0] == "pcmrp_service_bootstrap"
            for setting in ("fsync", "full_page_writes", "synchronous_commit"):
                assert connection.execute(f"SHOW {setting}").fetchone()[0] == "on"
        directory, _ = invoke_host_setup(root, "Enroll")
        receipt(directory)
        config = json.loads((root / "backend/backend.json").read_bytes())
        database = ServiceRuntimeDatabase(UUID(config["instance_id"]), UUID(INSTANCE), config["conninfo"])
        with database.pooled() as pooled:
            selected_policy = PolicyService(pooled, source_instance=UUID(INSTANCE)).read(ADMIN)
            assert selected_policy.values == baseline() and selected_policy.generation_id is None
        duplicate, _ = run(root, "Enroll", expected=1)
        receipt(duplicate, exit_code=1, verified=False)
        (root / "generations").mkdir()
        prepared = generation(root / "generations", stock=-2)
        (root / "admin/initial-source.json").write_text(
            json.dumps(
                {
                    "schema": "companion-initial-source-1",
                    "storage_key": prepared.directory.name,
                    "generation_id": prepared.generation_id,
                }
            ),
            encoding="utf-8",
        )
        directory, _ = invoke_host_setup(root, "PublishInitial")
        receipt(directory)
        published = json.loads((directory / "operation.json").read_bytes())
        assert published["generationId"] == prepared.generation_id and published["cursor"] == "1"
        assert (
            PolicyService(database, source_instance=UUID(INSTANCE)).read(ADMIN).generation_id == prepared.generation_id
        )
        duplicate, _ = run(root, "PublishInitial", expected=1)
        receipt(duplicate, exit_code=1, verified=False)
        directory, _ = invoke_host_setup(root, "PrepareAppBoot")
        receipt(directory)
        assert (root / "runtime/boot.id").is_file()
    assert process.returncode == 0
    assert read_host_receipt(root, "database", "Cleanup")["jobEmpty"] is True
    old_boot = read_terminal_cleanup(root, "database").boot_id.hex
    directory, _ = invoke_host_setup(root, "PrepareDatabaseBoot")
    receipt(directory)
    operation = json.loads((directory / "operation.json").read_bytes())
    assert operation["previousBoot"] == old_boot and operation["bootToken"] != old_boot
    assert not (root / "database/data/postmaster.pid").exists()
    assert not (root / "runtime/supervisor.launch").exists()  # App was prepared, never started.

"""Actual frozen Report maintenance inside the native setup/database owners."""

import json
import os
import shutil
import socket
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest

from book_builder.service import database, enrollment, host_enrollment
from book_builder.service.host_configuration import read_database_configuration
from book_builder.service.host_history import read_terminal_cleanup
from book_builder.service.policy import PolicyService
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.postgres_runtime import copy_runtime
from pilot_tests.test_companion_enrollment import selected  # noqa: F401
from pilot_tests.test_companion_host import HOST, host_ready, native
from pilot_tests.test_companion_setup import SETUP, receipt, run
from pilot_tests.test_service_policy import ADMIN, baseline


@pytest.mark.timeout(180, func_only=True)
def test_frozen_upgrade_reconciliation_and_boot_preserve_legacy_enrollment(selected, monkeypatch):  # noqa: F811
    entry = os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN")
    pg_ctl = shutil.which("pg_ctl")
    if os.name != "nt" or not entry or not pg_ctl or not HOST.is_file() or not SETUP.is_file():
        pytest.skip("Fresh frozen enrollment and built native setup/database fixture required")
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
    for name in (
        "database-runtime/temp",
        "runtime/temp",
        "runtime/views",
        "runtime/documents",
        "document-host",
        "document-worker",
    ):
        (root / name).mkdir(parents=True)
    (root / "synthetic.marker").write_text("owned Report maintenance fixture", encoding="ascii")
    for mode in ("Prepare", "Initialize", "PrepareDatabaseBoot"):
        directory, _ = run(root, mode)
        receipt(directory)
    bootstrap = json.loads((root / "admin/bootstrap.json").read_bytes())
    with native(root, ["database", str(root)], "database-runtime") as process:
        host_ready(root, process)
        # Only fixture creation uses the preserved four-migration source. The
        # subsequent transition executes the actual newly frozen child with
        # its unmodified schema-five resources and real protected credentials.
        with monkeypatch.context() as patch:
            patch.setattr(database, "MIGRATIONS", database.MIGRATIONS[:4])
            patch.setattr(database, "SCHEMA_VERSION", 4)
            patch.setattr(enrollment, "SCHEMA_VERSION", 4)
            patch.setattr(enrollment, "grant_report_runtime", lambda *_: None)
            host_enrollment.enroll(root)
        runtime, _ = read_database_configuration(root / "backend")
        backend_bytes = (root / "backend/backend.json").read_bytes()
        package_rows = []
        for name in (
            "document-host/Pcmrp.DocumentWorkerHost.exe",
            "document-host/Pcmrp.DocumentWorkerHost.exe.config",
            "document-worker/DocumentWorker.exe",
        ):
            # Maintenance checks these bytes without executing Document work.
            raw = b"inert entry bound to the canonical fixture manifest: " + name.encode()
            (root / name).write_bytes(raw)
            package_rows.append(dict(path=name, bytes=len(raw), sha256=sha256(raw).hexdigest().upper()))
        manifest = json.dumps(dict(schema="companion-payload-1", stage="inputs-only", files=package_rows)).encode()
        (root / "payload-manifest.json").write_bytes(manifest)
        selection = dict(
            schema="companion-report-upgrade-1",
            instance_id=str(runtime.instance_id),
            source_instance_id=str(runtime.source_instance),
            cluster_id=bootstrap["cluster_id"],
            command_id=str(uuid4()),
            previous_sha256=database.schema_digest(4),
            next_sha256=database.schema_digest(5),
            manifest_sha256=sha256(manifest).hexdigest(),
        )
        (root / "admin/report-upgrade.json").write_text(json.dumps(selection), encoding="utf-8")
        directory, _ = run(root, "UpgradeReports")
        receipt(directory)
        upgraded = json.loads((directory / "operation.json").read_bytes())
        assert upgraded["commandId"] == selection["command_id"] and upgraded["appliedAtUtc"].endswith("Z")
        with runtime.pooled() as pooled:
            assert PolicyService(pooled, source_instance=runtime.source_instance).read(ADMIN).values == baseline()
        duplicate, _ = run(root, "UpgradeReports", expected=1)
        receipt(duplicate, exit_code=1, verified=False)
        directory, _ = run(root, "ReconcileReports")
        receipt(directory)
        reconciled = json.loads((directory / "operation.json").read_bytes())
        assert reconciled["appliedAtUtc"] == upgraded["appliedAtUtc"]
        assert (root / "backend/backend.json").read_bytes() == backend_bytes
        with psycopg.connect(bootstrap["owner_conninfo"]) as control:
            assert control.execute(
                "SELECT datallowconn FROM pg_database WHERE datname=%s", ("pcmrp_service_" + runtime.instance_id.hex,)
            ).fetchone() == (True,)
        directory, _ = run(root, "PrepareAppBoot")
        receipt(directory)
        boot = json.loads((directory / "operation.json").read_bytes())
        assert (
            boot["documentConfigurationSha256"]
            == sha256((root / "backend/document-worker.json").read_bytes()).hexdigest()
        )
    assert process.returncode == 0
    assert read_terminal_cleanup(root, "database").instance_id == UUID(bootstrap["cluster_id"])
    assert json.loads((root / "database-runtime/supervisor.json").read_bytes())["jobEmpty"] is True
    assert not (root / "database/data/postmaster.pid").exists()
    assert not (root / "runtime/supervisor.launch").exists()

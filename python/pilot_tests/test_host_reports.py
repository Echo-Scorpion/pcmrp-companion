"""Protected Report bridge against exact disposable schema-four enrollment."""

import base64
import json
import os
import subprocess
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest

from book_builder.service import host_reports
from book_builder.service.database import EnrollmentMismatch, schema_digest
from book_builder.service.host_enrollment import Bootstrap
from pilot_tests.test_service_schema_upgrade import legacy, owner, readback, service_cluster  # noqa: F401


def test_document_entries_accept_the_canonical_manifest_shape(tmp_path):
    root = tmp_path.resolve()
    rows = []
    for name in (
        "document-host/Pcmrp.DocumentWorkerHost.exe",
        "document-host/Pcmrp.DocumentWorkerHost.exe.config",
        "document-worker/DocumentWorker.exe",
    ):
        path = root / name
        path.parent.mkdir(exist_ok=True)
        raw = b"canonical manifest fixture"
        path.write_bytes(raw)
        rows.append(dict(path=name, bytes=len(raw), sha256=sha256(raw).hexdigest().upper()))
    manifest = json.dumps(dict(schema="companion-payload-1", stage="inputs-only", files=rows)).encode()
    (root / "payload-manifest.json").write_bytes(manifest)
    host_reports._package(root, sha256(manifest).hexdigest())


@pytest.fixture
def protected(legacy, tmp_path, monkeypatch):  # noqa: F811
    runtime, cluster = legacy
    root = tmp_path.resolve()
    cluster_id = uuid4()
    for name in ("admin/operations", "backend", "database", "runtime/documents", "document-host", "document-worker"):
        (root / name).mkdir(parents=True, exist_ok=True)
    for name, identity in (
        ("admin/cluster.id", cluster_id),
        ("database/instance.id", cluster_id),
        ("admin/service.id", runtime.instance_id),
        ("backend/instance.id", runtime.instance_id),
        ("admin/source-instance.id", runtime.source_instance),
        ("backend/source-instance.id", runtime.source_instance),
    ):
        (root / name).write_text(str(identity), encoding="ascii")
    (root / "backend/backend.json").write_text(
        json.dumps(
            {
                "schema": "companion-host-1",
                "instance_id": str(runtime.instance_id),
                "source_instance_id": str(runtime.source_instance),
                "conninfo": runtime.conninfo,
                "port": 18450,
            }
        ),
        encoding="utf-8",
    )
    rows = []
    for name in host_reports._DOCUMENT_FILES:
        raw = b"inert protected Report entry: " + name.encode()
        (root / name).write_bytes(raw)
        rows.append(dict(path=name, bytes=len(raw), sha256=sha256(raw).hexdigest().upper()))
    manifest = json.dumps(dict(schema="companion-payload-1", stage="inputs-only", files=rows)).encode()
    (root / "payload-manifest.json").write_bytes(manifest)
    selection = dict(
        schema="companion-report-upgrade-1",
        instance_id=str(runtime.instance_id),
        source_instance_id=str(runtime.source_instance),
        cluster_id=str(cluster_id),
        command_id=str(uuid4()),
        previous_sha256=schema_digest(4),
        next_sha256=schema_digest(5),
        manifest_sha256=sha256(manifest).hexdigest(),
    )
    (root / "admin/report-upgrade.json").write_text(json.dumps(selection), encoding="utf-8")
    # Other host-enrollment tests exercise protected baseline/certificate and
    # fixed-port parsing. Substitute only that already-validated boundary so
    # these tests retain the disposable cluster's independently chosen port.
    monkeypatch.setattr(
        host_reports, "selected_inputs", lambda _: SimpleNamespace(source_instance=runtime.source_instance)
    )
    monkeypatch.setattr(
        host_reports,
        "_bootstrap",
        lambda *_: Bootstrap(cluster_id, runtime.instance_id, cluster.bootstrap_token, cluster.conninfo),
    )
    return root, selection, legacy


def operation(root):
    request = uuid4().hex
    directory = root / "admin/operations" / request
    directory.mkdir()
    (directory / "setup.launch").write_bytes(b"companion-setup-1")
    (directory / "selection.sha256").write_text(
        sha256((root / "admin/report-upgrade.json").read_bytes()).hexdigest(), encoding="ascii"
    )
    return request


def version(enrolled):
    with owner(enrolled) as connection:
        return connection.execute("SELECT schema_version FROM companion_service.enrollment WHERE singleton").fetchone()[
            0
        ]


def test_upgrade_activates_only_exact_package_and_matching_explicit_readback(protected):
    root, selection, enrolled = protected
    before = readback(enrolled)
    result = host_reports.upgrade_reports(root, operation(root))
    assert result["commandId"] == selection["command_id"]
    assert result["appliedAtUtc"].endswith("Z")
    after = readback(enrolled)
    for name in ("state", "baseline", "principals"):
        assert before[name] == after[name]
    assert version(enrolled) == 5
    configuration = (root / "backend/document-worker.json").read_bytes()
    assert host_reports.read_report_configuration(root, enrolled[0].instance_id) is not None
    original = root / "runtime/documents/retained-original.pdf"
    original.write_bytes(b"retained original is not inspected or regenerated")
    with pytest.raises(ValueError, match="retains work"):
        host_reports.upgrade_reports(root, operation(root))
    reconciled = host_reports.upgrade_reports(root, operation(root), reconcile_only=True)
    assert reconciled["appliedAtUtc"] == result["appliedAtUtc"]
    assert (root / "backend/document-worker.json").read_bytes() == configuration
    assert original.read_bytes() == b"retained original is not inspected or regenerated"
    assert readback(enrolled) == after


@pytest.mark.parametrize(
    "fault", ["selection", "package", "entry", "identity", "work", "configuration", "extra-field", "partial-pair"]
)
def test_invalid_admission_preserves_database_and_has_no_global_claim(protected, fault):
    root, selection, enrolled = protected
    before = readback(enrolled)
    request = operation(root)
    if fault == "selection":
        (root / "admin/report-upgrade.json").write_bytes(b"{}")
    elif fault == "package":
        (root / "payload-manifest.json").write_bytes(b"{}")
    elif fault == "entry":
        (root / "document-worker/DocumentWorker.exe").write_bytes(b"changed entry")
    elif fault == "identity":
        (root / "backend/instance.id").write_text(str(uuid4()), encoding="ascii")
    elif fault == "work":
        (root / "runtime/documents/prior.json").write_bytes(b"unknown intent")
    elif fault == "configuration":
        (root / "backend/document-worker.json").write_bytes(b"{}")
    elif fault == "extra-field":
        selection["worker_arguments"] = "unreviewed"
        (root / "admin/report-upgrade.json").write_text(json.dumps(selection), encoding="utf-8")
        request = operation(root)
    else:
        (root / "document-host/Pcmrp.DocumentWorkerHost.exe.config").unlink()
    with pytest.raises((ValueError, FileNotFoundError)):
        host_reports.upgrade_reports(root, request)
    assert not (root / "admin/report-upgrade.launch").exists()
    assert readback(enrolled) == before


def test_failed_maintenance_cannot_be_retried_through_readback(protected):
    root, _, enrolled = protected
    before = readback(enrolled)
    # A schema-four client is opened directly; current runtime admission
    # correctly refuses it. Maintenance must refuse rather than terminate it.
    with psycopg.connect(enrolled[0].conninfo) as client:
        with pytest.raises(EnrollmentMismatch, match="drained service"):
            host_reports.upgrade_reports(root, operation(root))
        assert client.execute("SELECT 1").fetchone() == (1,)
    with pytest.raises(ValueError, match="retains work"):
        host_reports.upgrade_reports(root, operation(root))
    with pytest.raises(EnrollmentMismatch, match="no committed transition"):
        host_reports.upgrade_reports(root, operation(root), reconcile_only=True)
    assert not (root / "backend/document-worker.json").exists()
    assert readback(enrolled) == before


@pytest.mark.parametrize("fault", ["lost-acknowledgement", "changed-package"])
def test_committed_sql_without_activation_requires_explicit_matching_reconciliation(protected, monkeypatch, fault):
    root, _, enrolled = protected
    original = root / "document-worker/DocumentWorker.exe"
    original_bytes = original.read_bytes()
    execute = host_reports.upgrade_service_database

    def interrupted(*args, **kwargs):
        result = execute(*args, **kwargs)
        if fault == "changed-package":
            original.write_bytes(b"changed after SQL commit")
            return result
        raise RuntimeError("synthetic lost SQL acknowledgement")

    monkeypatch.setattr(host_reports, "upgrade_service_database", interrupted)
    with pytest.raises((RuntimeError, ValueError)):
        host_reports.upgrade_reports(root, operation(root))
    assert version(enrolled) == 5
    assert not (root / "backend/document-worker.json").exists()
    monkeypatch.setattr(host_reports, "upgrade_service_database", execute)
    if fault == "changed-package":
        with pytest.raises(ValueError):
            host_reports.upgrade_reports(root, operation(root), reconcile_only=True)
        original.write_bytes(original_bytes)
    host_reports.upgrade_reports(root, operation(root), reconcile_only=True)
    assert (root / "backend/document-worker.json").is_file()


def test_native_receipt_rejects_changed_configuration_command_and_extra_fields(protected):
    host = Path(os.environ.get("PCMRP_COMPANION_SETUP_HOST", "missing-native-setup"))
    if os.name != "nt" or not host.is_file():
        pytest.skip("Built native Companion setup host required")
    root, _, _ = protected
    request = operation(root)
    result = host_reports.upgrade_reports(root, request)
    directory = root / "admin/operations" / request
    receipt = directory / "operation.json"
    receipt.write_text(json.dumps(result), encoding="utf-8")
    script = """
$ErrorActionPreference='Stop'
$assembly=[Reflection.Assembly]::LoadFile('HOST')
$method=$assembly.GetType('Pcmrp.CompanionSetup.Program').GetMethod('Verify',[Reflection.BindingFlags]'NonPublic,Static')
try{$null=$method.Invoke($null,[object[]]@('ROOT','UpgradeReports','OPERATION'));Write-Output 'accepted'}
catch{if($_.Exception.GetBaseException() -isnot [IO.IOException]){throw};Write-Output 'rejected'}
"""
    for key, path in (("HOST", host), ("ROOT", root), ("OPERATION", directory)):
        script = script.replace(key, str(path.resolve()).replace("'", "''"))

    def accepted():
        response = subprocess.run(
            ["powershell.exe", "-NoProfile", "-EncodedCommand", base64.b64encode(script.encode("utf-16-le")).decode()],
            capture_output=True,
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        assert response.returncode == 0, response.stderr.decode(errors="replace")
        return response.stdout.strip() == b"accepted"

    assert accepted()
    result["extra"] = True
    receipt.write_text(json.dumps(result), encoding="utf-8")
    assert not accepted()
    del result["extra"]
    command = result["commandId"]
    result["commandId"] = str(uuid4())
    receipt.write_text(json.dumps(result), encoding="utf-8")
    assert not accepted()
    result["commandId"] = command
    receipt.write_text(json.dumps(result), encoding="utf-8")
    configuration = root / "backend/document-worker.json"
    configuration.write_bytes(configuration.read_bytes() + b" ")
    assert not accepted()

"""Companion history retains exact evidence and cannot adopt a pilot lifetime."""

import base64
import hashlib
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.host_history import prepare_boot, read_terminal_cleanup


def configured_library_workspace(root):
    instance = (root / "backend/instance.id").read_text()
    resource = str(uuid4())
    for name in (
        "library/generations",
        "library/publications",
        "runtime/library/attempts",
        "runtime/library/commands",
        "library-host",
        "library-worker",
    ):
        (root / name).mkdir(parents=True, exist_ok=True)
    for name in ("library-host/Pcmrp.LibraryWorkerHost.exe", "library-worker/LibraryWorker.exe"):
        (root / name).write_bytes(b"inert fixture")
    (root / "backend/library.json").write_text(
        json.dumps(
            {
                "schema": "companion-library-enrollment-1",
                "instance_id": instance,
                "resource_id": resource,
                "drive_id": "test-drive",
                "folder_id": "test-folder",
            }
        )
    )
    raw = json.dumps(
        {
            "schema": "companion-library-worker-1",
            "instance_id": instance,
            "resource_id": resource,
            "drive_id": "test-drive",
            "folder_id": "test-folder",
            "download_host": "test.sharepoint.com",
            "tenant_id": str(uuid4()),
            "application_id": str(uuid4()),
            "certificate_thumbprint": "A" * 40,
            "certificate_sha256": "b" * 64,
            "deadline_seconds": 30,
        }
    ).encode()
    (root / "backend/library-worker.json").write_bytes(raw)
    return raw


@pytest.fixture(params=["app", "database"])
def stopped_companion(tmp_path, request):
    root, profile = tmp_path.resolve(), request.param
    service, source, cluster, boot = uuid4(), uuid4(), uuid4(), uuid4()
    for name in ("admin", "backend", "database/data", "runtime/temp", "runtime/views", "database-runtime/temp"):
        (root / name).mkdir(parents=True, exist_ok=True)
    identities = {
        "admin/service.id": service,
        "backend/instance.id": service,
        "admin/source-instance.id": source,
        "backend/source-instance.id": source,
        "admin/cluster.id": cluster,
        "database/instance.id": cluster,
    }
    for name, identity in identities.items():
        (root / name).write_text(str(identity), encoding="ascii")
    runtime = root / ("runtime" if profile == "app" else "database-runtime")
    for name in ("boot.id", "supervisor.launch"):
        (runtime / name).write_text(boot.hex, encoding="ascii")
    value = {
        "schema": "companion-supervisor-1" if profile == "app" else "companion-database-supervisor-1",
        "phase": "stopped",
        "jobEmpty": True,
        "forcedStop": False,
        "bootToken": boot.hex,
        "instanceId": str(service if profile == "app" else cluster),
        "workerExitCode" if profile == "app" else "startExitCode": 0,
        "observedAtUtc": "2026-10-09T12:00:00Z",
    }
    if profile == "app":
        value["sourceInstanceId"] = str(source)
    (runtime / "supervisor.json").write_text(json.dumps(value), encoding="utf-8")
    return root, profile, runtime, value


def test_verified_companion_rotation_preserves_history_and_resources(stopped_companion):
    root, profile, runtime, value = stopped_companion
    (root / "runtime/views/retained").mkdir()
    retained = root / "runtime/views/retained/private.json"
    retained.write_bytes(b"retained calculation evidence")
    database = root / "database/data/retained"
    database.write_bytes(b"retained database bytes")
    snapshot = {path.name: path.read_bytes() for path in runtime.iterdir() if path.is_file()}
    terminal = read_terminal_cleanup(root, profile)
    assert terminal.boot_id.hex == value["bootToken"]
    result = prepare_boot(root, profile)
    assert result["schema"] == "companion-boot-prepared-1" and "synthetic" not in result
    assert result["instanceId"] == value["instanceId"]
    assert ("sourceInstanceId" in result) == (profile == "app")
    assert result["bootToken"] != value["bootToken"]
    archive = root / "admin/boots" / profile / value["bootToken"]
    assert all((archive / name).read_bytes() == content for name, content in snapshot.items())
    assert (runtime / "boot.id").read_text(encoding="ascii") == result["bootToken"]
    assert (archive / "complete.json").read_bytes() == (archive / "preparation.json").read_bytes()
    assert not (runtime / "supervisor.launch").exists()
    assert retained.read_bytes() == b"retained calculation evidence"
    assert database.read_bytes() == b"retained database bytes"
    with pytest.raises(ValueError):
        prepare_boot(root, profile)


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
@pytest.mark.parametrize("retained", [False, True], ids=["empty", "retained-fence"])
def test_boot_preserves_enrolled_library_workspace_and_binds_configuration(stopped_companion, retained):
    root, profile, runtime, _ = stopped_companion
    raw = configured_library_workspace(root)
    evidence = runtime / "library/pending.json"
    if retained:
        evidence.write_bytes(b"opaque acquisition intent; preserve for inspection")
    result = prepare_boot(root, profile)
    assert result["libraryConfigurationSha256"] == hashlib.sha256(raw).hexdigest()
    assert (runtime / "library/attempts").is_dir() and (runtime / "library/commands").is_dir()
    if retained:
        assert evidence.read_bytes() == b"opaque acquisition intent; preserve for inspection"


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
def test_boot_rejects_unenrolled_library_workspace_before_claim(stopped_companion):
    root, profile, runtime, _ = stopped_companion
    (runtime / "library").mkdir()
    with pytest.raises(ValueError):
        prepare_boot(root, profile)
    assert not (root / "admin/boots").exists()


def configured_report_workspace(root):
    for name in ("document-host", "document-worker", "runtime/documents"):
        (root / name).mkdir()
    for name in ("document-host/Pcmrp.DocumentWorkerHost.exe", "document-worker/DocumentWorker.exe"):
        (root / name).write_bytes(b"inert Report fixture")
    raw = json.dumps(
        {"schema": "companion-document-worker-1", "instance_id": (root / "backend/instance.id").read_text()}
    ).encode()
    (root / "backend/document-worker.json").write_bytes(raw)
    return raw


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
@pytest.mark.parametrize("retained", [False, True])
def test_report_boot_preserves_attempts_and_originals_with_enrollment_binding(stopped_companion, retained):
    root, profile, runtime, _ = stopped_companion
    raw = configured_report_workspace(root)
    original = runtime / "documents/retained-original.pdf"
    if retained:
        original.write_bytes(b"opaque retained original, never parsed by boot preparation")
    result = prepare_boot(root, profile)
    assert result["documentConfigurationSha256"] == hashlib.sha256(raw).hexdigest()
    if retained:
        assert original.read_bytes() == b"opaque retained original, never parsed by boot preparation"


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
def test_book_boot_binds_enrollment_and_preserves_renderer_evidence(stopped_companion, monkeypatch):
    root, profile, runtime, _ = stopped_companion
    configured_report_workspace(root)
    workspace = runtime / "book-render"
    workspace.mkdir()
    evidence = workspace / "retained.json"
    evidence.write_bytes(b"retained conversion evidence")
    with pytest.raises(ValueError, match="Unenrolled Book"):
        prepare_boot(root, profile)
    assert not (root / "admin/boots").exists()
    resources = root / "book-checklists"
    (resources / "templates").mkdir(parents=True)
    admission = b"fixture renderer enrollment"
    (resources / "renderer-admission.json").write_bytes(admission)
    raw = json.dumps(
        {
            "schema": "companion-book-checklist-1",
            "instance_id": (root / "backend/instance.id").read_text(),
            "renderer_sha256": hashlib.sha256(admission).hexdigest(),
        }
    ).encode()
    (root / "backend/book-checklist.json").write_bytes(raw)
    # The unit fixture path can exceed the renderer's shorter Windows limit.
    from book_builder.service.document_protocol import BookChecklistInputs

    monkeypatch.setattr(
        "book_builder.service.runtime_documents.read_book_checklist_configuration",
        lambda *_: BookChecklistInputs(
            templates=str(resources / "templates"),
            template_manifest=str(resources / "manifest.json"),
            admission=str(resources / "renderer-admission.json"),
            admission_sha256=hashlib.sha256(admission).hexdigest(),
            workspace=str(workspace),
        ),
    )
    result = prepare_boot(root, profile)
    assert result["bookChecklistConfigurationSha256"] == hashlib.sha256(raw).hexdigest()
    assert evidence.read_bytes() == b"retained conversion evidence"


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
@pytest.mark.parametrize("fault", ["unenrolled", "wrong-instance", "missing-worker", "initial-retained"])
def test_report_boot_refuses_unowned_or_invalid_work_before_claim(stopped_companion, fault):
    root, profile, runtime, _ = stopped_companion
    configured_report_workspace(root)
    if fault == "unenrolled":
        (root / "backend/document-worker.json").unlink()
    elif fault == "wrong-instance":
        (root / "backend/document-worker.json").write_text(
            json.dumps({"schema": "companion-document-worker-1", "instance_id": str(uuid4())})
        )
    elif fault == "missing-worker":
        (root / "document-worker/DocumentWorker.exe").unlink()
    else:
        for name in ("boot.id", "supervisor.launch", "supervisor.json"):
            (runtime / name).unlink()
        (runtime / "documents/retained-request.json").write_bytes(b"retain unknown work")
    with pytest.raises((ValueError, FileNotFoundError)):
        prepare_boot(root, profile)
    assert not (root / "admin/boots").exists()


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
def test_initial_library_work_requires_prior_lifetime_evidence(stopped_companion):
    root, profile, runtime, _ = stopped_companion
    configured_library_workspace(root)
    for name in ("boot.id", "supervisor.launch", "supervisor.json"):
        (runtime / name).unlink()
    (runtime / "library/pending.json").write_bytes(b"preserve unowned intent")
    with pytest.raises(ValueError, match="prior lifetime"):
        prepare_boot(root, profile)
    assert not (root / "admin/boots").exists()


def test_source_refresh_evidence_is_archived_only_with_its_app_boot(stopped_companion):
    root, profile, runtime, value = stopped_companion
    names = ("source-refresh.json", "source-refresh.json.next", "source-refresh-halted.json")
    for name in names:
        (runtime / name).write_bytes(b"retained refresh evidence")
    if profile == "database":
        with pytest.raises(ValueError):
            prepare_boot(root, profile)
        assert all((runtime / name).exists() for name in names)
    else:
        prepare_boot(root, profile)
        archive = root / "admin/boots/app" / value["bootToken"]
        assert all((archive / name).read_bytes() == b"retained refresh evidence" for name in names)
        assert all(not (runtime / name).exists() for name in names)


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
@pytest.mark.parametrize("library", [False, True], ids=["inventory", "configured-library"])
def test_frozen_setup_archives_refresh_evidence_before_preparing_another_boot(stopped_companion, library):
    entry = Path(os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN", "missing-companion-enrollment"))
    if os.name != "nt" or not entry.is_file():
        pytest.skip("Frozen Companion setup worker required")
    root, _profile, runtime, prior = stopped_companion
    if library:
        raw = configured_library_workspace(root)
        (runtime / "library/pending.json").write_bytes(b"retained acquisition fence")
    evidence = {"source-refresh.json": b"retained result", "source-refresh-halted.json": b"retained halt"}
    for name, content in evidence.items():
        (runtime / name).write_bytes(content)
    operation_id = uuid4().hex
    operation = root / "admin/operations" / operation_id
    operation.mkdir(parents=True)
    (operation / "setup.launch").write_bytes(b"companion-setup-1")
    result = subprocess.run(
        [str(entry), "--root", str(root), "--mode", "PrepareAppBoot", "--request", operation_id],
        capture_output=True,
        timeout=15,
        check=False,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stdout.decode() + result.stderr.decode()
    prepared = json.loads((operation / "operation.json").read_bytes())
    assert prepared["previousBoot"] == prior["bootToken"]
    assert prepared["bootToken"] != prior["bootToken"]
    archive = root / "admin/boots/app" / prior["bootToken"]
    assert all((archive / name).read_bytes() == content for name, content in evidence.items())
    assert all(not (runtime / name).exists() for name in evidence)
    if library:
        assert prepared["libraryConfigurationSha256"] == hashlib.sha256(raw).hexdigest()
        assert (runtime / "library/pending.json").read_bytes() == b"retained acquisition fence"


@pytest.mark.parametrize("stopped_companion", ["app"], indirect=True)
@pytest.mark.parametrize("capability", ["library", "document"])
def test_native_boot_receipt_binds_current_configuration(stopped_companion, capability):
    host = Path(os.environ.get("PCMRP_COMPANION_SETUP_HOST", "missing-native-setup"))
    if os.name != "nt" or not host.is_file():
        pytest.skip("Built native Companion setup host required")
    root, profile, _, _ = stopped_companion
    raw = configured_library_workspace(root) if capability == "library" else configured_report_workspace(root)
    prepared = prepare_boot(root, profile)
    operation = root / "admin/operations" / uuid4().hex
    operation.mkdir(parents=True)
    (operation / "operation.json").write_bytes(json.dumps(prepared, indent=2).encode("utf-8"))
    escaped = [str(path.resolve()).replace("'", "''") for path in (host, root, operation)]
    script = """
$ErrorActionPreference='Stop'
$assembly=[Reflection.Assembly]::LoadFile('HOST')
$type=$assembly.GetType('Pcmrp.CompanionSetup.Program')
$method=$type.GetMethod('Verify',[Reflection.BindingFlags]'NonPublic,Static')
try{$null=$method.Invoke($null,[object[]]@('ROOT','PrepareAppBoot','OPERATION'));Write-Output 'accepted'}
catch{if($_.Exception.GetBaseException() -isnot [IO.IOException]){throw};Write-Output 'rejected'}
"""
    for token, value in zip(("HOST", "ROOT", "OPERATION"), escaped, strict=True):
        script = script.replace(token, value)

    def accepted():
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-EncodedCommand", base64.b64encode(script.encode("utf-16-le")).decode()],
            capture_output=True,
            timeout=15,
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        assert result.returncode == 0, result.stderr.decode(errors="replace")
        return result.stdout.strip() == b"accepted"

    assert accepted()
    (root / f"backend/{capability}-worker.json").write_bytes(raw + b" ")
    assert not accepted()


@pytest.mark.parametrize(
    "fault",
    [
        "pilot",
        "source",
        "instance",
        "boot",
        "running",
        "busy",
        "extra",
        "duplicate",
        "exit_bool",
        "exit_negative",
        "linked",
    ],
)
def test_invalid_receipt_cannot_advance_or_archive(stopped_companion, fault):
    root, profile, runtime, value = stopped_companion
    path = runtime / "supervisor.json"
    if fault == "pilot":
        value["schema"] = value["schema"].replace("companion", "pilot")
        value["synthetic"] = True
    elif fault == "source":
        value["sourceInstanceId"] = str(uuid4())
    elif fault == "instance":
        value["instanceId"] = str(uuid4())
    elif fault == "boot":
        value["bootToken"] = uuid4().hex
    elif fault == "running":
        value["phase"] = "running"
    elif fault == "busy":
        value["jobEmpty"] = False
    elif fault == "extra":
        value["unexpected"] = True
    elif fault.startswith("exit_"):
        value["workerExitCode" if profile == "app" else "startExitCode"] = True if fault == "exit_bool" else -1
    path.write_text(json.dumps(value), encoding="utf-8")
    if fault == "duplicate":
        path.write_text(json.dumps(value)[:-1] + ',"jobEmpty":true}', encoding="utf-8")
    elif fault == "linked":
        (root / "alias").hardlink_to(path)
    before = (runtime / "boot.id").read_bytes()
    with pytest.raises(ValueError):
        prepare_boot(root, profile)
    assert (runtime / "boot.id").read_bytes() == before
    assert not (root / "admin/boots").exists()


@pytest.mark.parametrize("fault", ["admin", "native", "unknown", "temp", "partial", "pid_or_views"])
def test_preparation_requires_unchanged_enrollment_and_complete_stopped_records(stopped_companion, fault):
    root, profile, runtime, _ = stopped_companion
    if fault in ("admin", "native"):
        path = (
            root / "admin" / ("service.id" if profile == "app" else "cluster.id")
            if fault == "admin"
            else root / ("backend" if profile == "app" else "database") / "instance.id"
        )
        path.write_text(str(uuid4()), encoding="ascii")
    elif fault == "unknown":
        (runtime / "deadline.txt").write_text("not a pilot", encoding="ascii")
    elif fault == "temp":
        (runtime / "temp/unfinished").write_bytes(b"inspect")
    elif fault == "partial":
        (runtime / "supervisor.launch").unlink()
    elif profile == "database":
        (root / "database/data/postmaster.pid").write_bytes(b"uncertain process")
    else:
        for path in runtime.iterdir():
            if path.is_file():
                path.unlink()
        (runtime / "views/unowned").mkdir()
    with pytest.raises(ValueError):
        prepare_boot(root, profile)
    assert not (root / "admin/boots").exists()


def test_initial_boot_is_claimed_once(stopped_companion):
    root, profile, runtime, _ = stopped_companion
    for path in runtime.iterdir():
        if path.is_file():
            path.unlink()
    result = prepare_boot(root, profile)
    assert result["previousBoot"] is None
    with pytest.raises(ValueError):
        prepare_boot(root, profile)


def test_failed_archive_keeps_evidence_and_refuses_blind_retry(stopped_companion, monkeypatch):
    root, profile, runtime, value = stopped_companion
    archive = root / "admin/boots" / profile / value["bootToken"]
    original = Path.open

    def fail(path, *args, **kwargs):
        if path == archive / "supervisor.json":
            raise OSError("synthetic disk failure")
        return original(path, *args, **kwargs)

    before = (runtime / "supervisor.json").read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", fail)
        with pytest.raises(OSError):
            prepare_boot(root, profile)
    assert (runtime / "supervisor.json").read_bytes() == before
    assert (runtime / "boot.id").read_text(encoding="ascii") == value["bootToken"]
    assert (archive / "preparation.json").is_file() and not (archive / "complete.json").exists()
    with pytest.raises(FileExistsError):
        prepare_boot(root, profile)


@pytest.mark.parametrize("stage", ["boot", "completion", "unlink"])
def test_failure_after_archiving_cannot_be_reclassified_as_initial(stopped_companion, monkeypatch, stage):
    from book_builder import boot_archive

    root, profile, runtime, value = stopped_companion
    archive = root / "admin/boots" / profile / value["bootToken"]
    prior = {path.name: path.read_bytes() for path in runtime.iterdir() if path.is_file()}
    write, unlink = boot_archive._write_new, Path.unlink
    calls = 0

    def fail_write(path, content):
        if path == (runtime / "boot.id" if stage == "boot" else archive / "complete.json"):
            raise OSError("synthetic final write failure")
        write(path, content)

    def fail_unlink(path, *args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("synthetic partial removal")
        return unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(boot_archive, "_write_new", fail_write)
        if stage == "unlink":
            patch.setattr(Path, "unlink", fail_unlink)
        with pytest.raises(OSError):
            prepare_boot(root, profile)
    assert all((archive / name).read_bytes() == content for name, content in prior.items())
    assert not (archive / "complete.json").exists()
    with pytest.raises((ValueError, OSError)):
        prepare_boot(root, profile)
    assert not (root / "admin/boots" / profile / "initial").exists()


def test_completed_history_cannot_authorize_new_initial_enrollment(stopped_companion):
    root, profile, runtime, _ = stopped_companion
    prepare_boot(root, profile)
    (runtime / "boot.id").unlink()
    with pytest.raises(ValueError, match="initial"):
        prepare_boot(root, profile)
    assert not (root / "admin/boots" / profile / "initial").exists()

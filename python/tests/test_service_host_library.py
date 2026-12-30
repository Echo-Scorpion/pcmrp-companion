"""Private host commands bind resource, package metadata and current app boot."""

import asyncio
import hashlib
import json
import threading
from dataclasses import replace
from uuid import uuid4

import pytest

from book_builder.service import host_library as module
from book_builder.service.host_library import HostLibraryAcquisition, read_library_worker_configuration
from book_builder.service.library_publication import LibraryPublications
from book_builder.service.library_resources import LibraryError, LibraryResource


@pytest.fixture
def enrolled(tmp_path):
    for name in (
        "backend",
        "library/generations",
        "library/publications",
        "runtime/library/attempts",
        "runtime/library/commands",
        "library-host",
        "library-worker",
    ):
        (tmp_path / name).mkdir(parents=True, exist_ok=True)
    for name in ("library-host/Pcmrp.LibraryWorkerHost.exe", "library-worker/LibraryWorker.exe"):
        (tmp_path / name).write_bytes(b"configuration fixture only; never executed")
    instance, boot = uuid4(), uuid4()
    resource = LibraryResource(str(uuid4()), "test-drive", "pdfs")
    publications = LibraryPublications(tmp_path / "library", instance_id=instance, resource=resource)
    template = {
        "schema": "companion-library-worker-1",
        "instance_id": str(instance),
        "resource_id": resource.resource_id,
        "drive_id": resource.drive_id,
        "folder_id": resource.folder_id,
        "download_host": "test.sharepoint.com",
        "tenant_id": str(uuid4()),
        "application_id": str(uuid4()),
        "certificate_thumbprint": "A" * 40,
        "certificate_sha256": "b" * 64,
        "deadline_seconds": 30,
    }
    (tmp_path / "backend/library-worker.json").write_text(json.dumps(template))
    return tmp_path, publications, template, boot


def command(config, boot, attempt=None):
    return {
        "schema": "companion-library-command-1",
        "instance_id": str(config.instance_id),
        "resource_id": config.resource.resource_id,
        "boot_id": str(boot),
        "attempt_id": attempt or uuid4().hex,
        "worker_configuration_sha256": config.configuration_sha256,
    }


def write_command(config, value):
    (config.root / "backend/library-acquisition.json").write_text(json.dumps(value))


def test_configuration_rejects_unexplained_workspace_members(enrolled):
    root, publications, _, _ = enrolled
    (root / "runtime/library/unexplained").write_bytes(b"preserve for inspection")
    with pytest.raises(LibraryError):
        read_library_worker_configuration(root, publications)


@pytest.mark.parametrize("fault", ["oversized", "linked", "directory"])
def test_configuration_rejects_unsafe_retained_fences(enrolled, fault):
    root, publications, _, _ = enrolled
    path = root / "runtime/library/pending.json"
    if fault == "directory":
        path.mkdir()
    else:
        path.write_bytes(b"x" * (8193 if fault == "oversized" else 1))
        if fault == "linked":
            (root / "alias").hardlink_to(path)
    with pytest.raises(LibraryError):
        read_library_worker_configuration(root, publications)


def fake_owner(monkeypatch, *, failure=False, waiting=False):
    calls, launched = [], threading.Event()

    def execute(self, raw, stop):
        calls.append(json.loads(raw))
        launched.set()
        if waiting:
            assert stop.wait(3), "Runtime must notify the actual acquisition child to stop"
        if failure:
            raise LibraryError("Synthetic unknown cleanup")
        return {
            "job_empty": True,
            "worker_started": True,
            "exit_code": 1 if waiting else 0,
            "forced_stop": waiting,
            "cancelled": waiting,
            "deadline_expired": False,
        }

    monkeypatch.setattr(module.LibraryAcquisition, "execute", execute)
    return calls, launched


def test_optional_enrollment_uses_only_fixed_paths_and_same_resource(enrolled):
    root, publications, template, _ = enrolled
    config = read_library_worker_configuration(root, publications)
    assert config.root == root and config.resource == publications.resource
    assert (
        config.configuration_sha256 == hashlib.sha256((root / "backend/library-worker.json").read_bytes()).hexdigest()
    )
    request = json.loads(config.request("1" * 32))
    assert request == {**template, "schema": "companion-library-request-1", "attempt_id": "1" * 32}
    assert "certificate_thumbprint" not in repr(config)
    with pytest.raises(LibraryError):
        read_library_worker_configuration(root, None)
    (root / "backend/library-worker.json").unlink()
    assert read_library_worker_configuration(root, publications) is None


@pytest.mark.parametrize(
    "field,changed",
    [
        ("instance_id", str(uuid4())),
        ("resource_id", str(uuid4())),
        ("drive_id", "foreign"),
        ("folder_id", "foreign"),
        ("schema", "wrong"),
        ("path", "outside"),
        ("attempt_id", "1" * 32),
        ("deadline_seconds", 1801),
    ],
)
def test_enrollment_refuses_foreign_or_unbounded_worker(enrolled, field, changed):
    root, publications, template, _ = enrolled
    (root / "backend/library-worker.json").write_text(json.dumps({**template, field: changed}))
    with pytest.raises(LibraryError):
        read_library_worker_configuration(root, publications)


def test_exact_command_runs_once_and_distinct_explicit_command_can_follow(enrolled, monkeypatch):
    root, publications, _, boot = enrolled
    config = read_library_worker_configuration(root, publications)
    value = command(config, boot)
    owner = HostLibraryAcquisition(config, boot)
    calls, _ = fake_owner(monkeypatch)
    owner.poll()
    assert not calls
    write_command(config, value)
    owner.poll()
    owner.poll()
    assert len(calls) == 1 and calls[0]["attempt_id"] == value["attempt_id"]
    result = json.loads((root / "runtime/library/commands" / (value["attempt_id"] + ".json")).read_bytes())
    assert result["normal_exit"] is True and result["published"] is False
    assert result["boot_id"] == str(boot) and result["job_empty"] is True
    assert not (root / "runtime/library/pending.json").exists()
    write_command(config, command(config, boot))
    owner.poll()
    assert len(calls) == 2
    assert not (root / "library/active.json").exists()


@pytest.mark.parametrize(
    "field,changed",
    [
        ("boot_id", str(uuid4())),
        ("instance_id", str(uuid4())),
        ("resource_id", str(uuid4())),
        ("attempt_id", "../outside"),
        ("worker_configuration_sha256", "0" * 64),
        ("unexpected", True),
    ],
)
def test_changed_command_cannot_start_child(enrolled, monkeypatch, field, changed):
    root, publications, _, boot = enrolled
    config = read_library_worker_configuration(root, publications)
    value = {**command(config, boot), field: changed}
    write_command(config, value)
    calls, _ = fake_owner(monkeypatch)
    with pytest.raises(LibraryError):
        HostLibraryAcquisition(config, boot).poll()
    assert not calls and not (root / "runtime/library/pending.json").exists()


def test_interrupted_command_halts_without_retry_and_restart_cannot_erase_intent(enrolled, monkeypatch):
    root, publications, _, boot = enrolled
    config = read_library_worker_configuration(root, publications)
    write_command(config, command(config, boot))
    owner = HostLibraryAcquisition(config, boot)
    calls, _ = fake_owner(monkeypatch, failure=True)
    asyncio.run(owner.run(asyncio.Event()))
    assert len(calls) == 1
    assert (root / "runtime/library/pending.json").is_file()
    assert (root / "runtime/library/halted.json").is_file()
    write_command(config, command(config, boot))
    with pytest.raises(LibraryError, match="inspection"):
        HostLibraryAcquisition(config, uuid4()).poll()
    assert len(calls) == 1


def test_lost_retirement_acknowledgement_keeps_complete_receipt_and_fence(enrolled, monkeypatch):
    from pathlib import Path

    root, publications, _, boot = enrolled
    config = read_library_worker_configuration(root, publications)
    value = command(config, boot)
    write_command(config, value)
    calls, _ = fake_owner(monkeypatch)
    original = Path.unlink

    def lost(self, *args, **kwargs):
        if self == root / "runtime/library/pending.json":
            raise OSError("Synthetic lost retirement")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", lost)
    asyncio.run(HostLibraryAcquisition(config, boot).run(asyncio.Event()))
    assert len(calls) == 1 and (root / "runtime/library/pending.json").exists()
    assert (root / "runtime/library/commands" / (value["attempt_id"] + ".json")).exists()


def test_stop_drains_actual_child_before_loop_finishes(enrolled, monkeypatch):
    root, publications, _, boot = enrolled
    config = read_library_worker_configuration(root, publications)
    value = command(config, boot)
    write_command(config, value)
    owner = HostLibraryAcquisition(config, boot)
    calls, launched = fake_owner(monkeypatch, waiting=True)

    async def exercise():
        stop = asyncio.Event()
        task = asyncio.create_task(owner.run(stop))
        assert await asyncio.to_thread(launched.wait, 3)
        stop.set()
        owner.stop()
        await asyncio.wait_for(task, 4)

    asyncio.run(exercise())
    result = json.loads((root / "runtime/library/commands" / (value["attempt_id"] + ".json")).read_bytes())
    assert len(calls) == 1 and result["normal_exit"] is False and result["job_empty"] is True


def test_template_cannot_be_changed_to_another_resource(enrolled):
    root, publications, template, _ = enrolled
    config = read_library_worker_configuration(root, publications)
    changed = replace(config, template=json.dumps({**template, "resource_id": str(uuid4())}).encode())
    with pytest.raises(LibraryError):
        changed.request(uuid4().hex)

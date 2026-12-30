"""Host child ownership is distinct from successful candidate publication."""

import io
import json
import threading
from uuid import UUID, uuid4

import pytest

from book_builder.service import library_acquisition as module
from book_builder.service.library_acquisition import LibraryAcquisition
from book_builder.service.library_request import read_library_request
from book_builder.service.library_resources import LibraryError, LibraryResource


@pytest.fixture
def enrolled(tmp_path):
    host, worker, workspace = (tmp_path / name for name in ("host.exe", "worker.exe", "attempts"))
    host.write_bytes(b"fixture host; never executed")
    worker.write_bytes(b"fixture worker; never executed")
    workspace.mkdir()
    value = {
        "schema": "companion-library-request-1",
        "attempt_id": uuid4().hex,
        "instance_id": str(uuid4()),
        "resource_id": str(uuid4()),
        "drive_id": "test-drive",
        "folder_id": "pdfs",
        "download_host": "test.sharepoint.com",
        "tenant_id": str(uuid4()),
        "application_id": str(uuid4()),
        "certificate_thumbprint": "A" * 40,
        "certificate_sha256": "b" * 64,
        "deadline_seconds": 30,
    }
    owner = LibraryAcquisition(
        host,
        worker,
        workspace,
        instance_id=UUID(value["instance_id"]),
        resource=LibraryResource(value["resource_id"], "test-drive", "pdfs"),
    )
    return owner, value, workspace


def raw(value):
    return json.dumps(value).encode()


def install_process(monkeypatch, *, change=None, code=0, waiting=False):
    calls = []
    launched = threading.Event()

    class Process:
        def __init__(self, args, **kwargs):
            from pathlib import Path

            calls.append((args, kwargs))
            self.root, digest = Path(args[3]), args[4]
            config = json.loads((self.root / "request.json").read_bytes())
            self.receipt = {
                "schema": "companion-library-process-1",
                "attempt_id": config["attempt_id"],
                "configuration_sha256": digest,
                "deadline_seconds": config["deadline_seconds"],
                "maximum_memory_bytes": 2147483648,
                "worker_started": True,
                "job_empty": True,
                "forced_stop": False,
                "exit_code": 0,
                "deadline_expired": False,
                "cancelled": False,
                **(change or {}),
            }
            self.returncode = None if waiting else code
            self.stdin = io.BytesIO()
            if not waiting:
                self.write_receipt()
            launched.set()

        def write_receipt(self):
            (self.root / "process.json").write_bytes(raw(self.receipt))

        def poll(self):
            return self.returncode

        def wait(self, timeout):
            if self.returncode is None:
                assert self.stdin.closed, "Parent pipe must close before cancellation wait"
                self.returncode = 75
                self.receipt.update(cancelled=True, forced_stop=True, exit_code=1)
                self.write_receipt()
            return self.returncode

        def kill(self):
            pytest.fail("A verified child should not require forced helper termination")

    monkeypatch.setattr(module.subprocess, "Popen", Process)
    # Test metadata/process sequencing on non-Windows without launching a process.
    monkeypatch.setattr(module.subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    return calls, launched


def test_parent_pins_request_and_retains_attempt_without_publication(enrolled, monkeypatch):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch)
    result = owner.execute(raw(value), threading.Event())
    assert result["job_empty"] is True and result["exit_code"] == 0
    root = workspace / value["attempt_id"]
    assert (root / "request.json").read_bytes() == raw(value)
    assert set(path.name for path in root.iterdir()) == {
        "owner-started.json",
        "owner-finished.json",
        "request.json",
        "process.json",
    }
    assert calls[0][0][2].startswith("--root ")
    assert calls[0][1]["creationflags"] == module.subprocess.CREATE_NO_WINDOW
    assert calls[0][1]["stdin"] == module.subprocess.PIPE
    with pytest.raises(LibraryError, match="already exists"):
        owner.execute(raw(value), threading.Event())
    assert len(calls) == 1


def test_failed_worker_with_empty_job_allows_only_a_distinct_attempt(enrolled, monkeypatch):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch, change={"exit_code": 1}, code=75)
    assert owner.execute(raw(value), threading.Event())["exit_code"] == 1
    second = {**value, "attempt_id": uuid4().hex}
    assert owner.execute(raw(second), threading.Event())["job_empty"] is True
    assert len(calls) == 2 and len(list(workspace.iterdir())) == 2


@pytest.mark.parametrize(
    "change,code",
    [
        ({"job_empty": False}, 75),
        ({"job_empty": 1}, 0),
        ({"configuration_sha256": "0" * 64}, 0),
        ({"exit_code": 1}, 0),
        ({"exit_code": False}, 0),
        ({"unexpected": True}, 0),
        ({}, 70),
    ],
)
def test_unknown_cleanup_latches_capacity_and_preserves_evidence(enrolled, monkeypatch, change, code):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch, change=change, code=code)
    with pytest.raises(LibraryError, match="confirm cleanup"):
        owner.execute(raw(value), threading.Event())
    with pytest.raises(LibraryError, match="cleanup"):
        owner.verify_stopped()
    with pytest.raises(LibraryError, match="inspection"):
        owner.execute(raw({**value, "attempt_id": uuid4().hex}), threading.Event())
    assert len(calls) == 1 and (workspace / value["attempt_id"] / "process.json").is_file()


def test_stop_and_concurrent_request_keep_actual_process_capacity(enrolled, monkeypatch):
    owner, value, _ = enrolled
    calls, launched = install_process(monkeypatch, waiting=True)
    stop, result = threading.Event(), []
    thread = threading.Thread(target=lambda: result.append(owner.execute(raw(value), stop)))
    thread.start()
    try:
        assert launched.wait(3)
        with pytest.raises(LibraryError, match="still active"):
            owner.verify_stopped()
        with pytest.raises(LibraryError, match="capacity occupied"):
            owner.execute(raw({**value, "attempt_id": uuid4().hex}), threading.Event())
    finally:
        stop.set()
        thread.join(3)
    assert not thread.is_alive() and len(calls) == 1
    assert result[0]["cancelled"] is True and result[0]["job_empty"] is True
    owner.verify_stopped()


def test_restart_cannot_forget_unconfirmed_cleanup(enrolled, monkeypatch):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch, change={"job_empty": False}, code=75)
    with pytest.raises(LibraryError):
        owner.execute(raw(value), threading.Event())
    restarted = LibraryAcquisition(
        owner._host, owner._executable, workspace, instance_id=owner._instance, resource=owner._resource
    )
    with pytest.raises(LibraryError):
        restarted.execute(raw({**value, "attempt_id": uuid4().hex}), threading.Event())
    assert len(calls) == 1, "Restart must preserve the cleanup fence before another child starts"


def test_restart_admits_verified_cleanup_but_refuses_changed_receipts(enrolled, monkeypatch):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch)
    owner.execute(raw(value), threading.Event())
    restarted = LibraryAcquisition(
        owner._host, owner._executable, workspace, instance_id=owner._instance, resource=owner._resource
    )
    restarted.execute(raw({**value, "attempt_id": uuid4().hex}), threading.Event())
    assert len(calls) == 2
    path = workspace / value["attempt_id"] / "process.json"
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(LibraryError, match="inspection"):
        restarted.execute(raw({**value, "attempt_id": uuid4().hex}), threading.Event())
    assert len(calls) == 2


def test_stopped_wrong_resource_and_full_history_do_not_launch(enrolled, monkeypatch):
    owner, value, workspace = enrolled
    calls, _ = install_process(monkeypatch)
    stop = threading.Event()
    stop.set()
    with pytest.raises(LibraryError, match="before launch"):
        owner.execute(raw(value), stop)
    with pytest.raises(LibraryError, match="differs"):
        owner.execute(raw({**value, "resource_id": str(uuid4())}), threading.Event())
    assert not list(workspace.iterdir())
    for _ in range(module.MAX_ATTEMPTS):
        (workspace / uuid4().hex).mkdir()
    with pytest.raises(LibraryError, match="history is full"):
        owner.execute(raw(value), threading.Event())
    assert not calls


@pytest.mark.parametrize(
    "field,changed",
    [
        ("attempt_id", "../escape"),
        ("instance_id", str(UUID(int=0))),
        ("tenant_id", "common"),
        ("application_id", "https://example.invalid"),
        ("certificate_thumbprint", "a" * 40),
        ("certificate_sha256", "B" * 64),
        ("deadline_seconds", True),
        ("deadline_seconds", 1801),
        ("download_host", "other.example"),
        ("download_host", "test.sharepoint.com/elsewhere"),
        ("unexpected", "field"),
    ],
)
def test_request_metadata_rejects_unsafe_values_without_importing_worker(enrolled, field, changed):
    _, value, _ = enrolled
    with pytest.raises(LibraryError):
        read_library_request(raw({**value, field: changed}))


def test_request_rejects_duplicate_oversized_and_nonbyte_documents(enrolled):
    _, value, _ = enrolled
    assert read_library_request(raw(value))[0] == value
    for invalid in (
        b"{" + raw(value)[1:-1] + b',"schema":"duplicate"}',
        b" " * 8193,
        raw(value).decode(),
        raw(value).decode().encode("utf-16"),
        b"\xef\xbb\xbf" + raw(value),
    ):
        with pytest.raises(LibraryError):
            read_library_request(invalid)

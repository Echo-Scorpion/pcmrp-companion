"""Synthetic practice enrollment and lifetime checks. No native process or database."""

import ctypes
import hashlib
import io
import json
import os
import sys
from contextlib import ExitStack, contextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest

from book_builder.service import practice_documents as documents
from book_builder.service import practice_operator as practice

HOME = Path("private/PCMRPCompanion/Rehearsals/Companion-Preview/Home")
ROOT = HOME / "PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough"
HOST = "document-host/Pcmrp.DocumentWorkerHost.exe"
WORKER = "document-worker/DocumentWorker.exe"
DEPENDENCY = "document-worker/_internal/base_library.zip"
PYTHON = "document-worker/_internal/python313.dll"
RUNTIME = "document-worker/_internal/VCRUNTIME140.dll"
REQUIRED = (HOST, WORKER, DEPENDENCY, HOST + ".config", PYTHON, RUNTIME)
OPERATOR = "S-1-5-21-1-2-3-1001"
READER = f"(A;OI;0x1200a9;;;{OPERATOR})"
SYSTEM = "(A;OI;0x1f01ff;;;SY)"
OWNER = "(A;OI;0x130000;;;S-1-3-4)"
WINDOWS = pytest.mark.skipif(os.name != "nt", reason="Windows security descriptors and anonymous pipes")
SCHEMA = "companion-practice-documents-1"
ENVELOPE = b'{"signedRelease":"QUJD"}'


def digest(content):
    return hashlib.sha256(content).hexdigest().upper()


def manifest(database):
    return {
        "schema": SCHEMA,
        "instance_id": str(database.instance_id),
        "source_instance_id": str(database.source_instance),
        "files": [{"path": name, "bytes": 3, "sha256": digest(b"abc")} for name in REQUIRED],
    }


@pytest.fixture
def database():
    return SimpleNamespace(instance_id=uuid4(), source_instance=uuid4())


@pytest.mark.parametrize("field", ["instance_id", "source_instance_id", "schema", "actor_sid", "workspace", "printer"])
def test_manifest_cannot_change_enrollment_or_add_authority(database, field):
    body = manifest(database) | {field: str(uuid4())}
    with pytest.raises(ValueError, match="enrollment"):
        documents._members(json.dumps(body).encode(), database)


@pytest.mark.parametrize(
    "change",
    [
        {"path": "other/DocumentWorker.exe"},
        {"path": "/absolute/worker"},
        {"path": "document-worker/_internal/../worker"},
        {"path": "document-worker/_internal/missing//member"},
        {"path": "document-worker/_internal/.:extra"},
        {"path": "document-worker/_internal/CON"},
        {"path": "document-worker/_internal/alias~1"},
        {"path": "document-worker/_internal/redir\\external"},
        {"path": "document-worker/_internal/X:/external"},
        {"path": "document-worker/_internal/base_library.zip "},
        {"path": "document-host/other.config"},
        {"bytes": True},
        {"bytes": -1},
        {"bytes": 2**30},
        {"sha256": "a" * 64},
        {"arguments": ["--source"]},
    ],
)
def test_only_bounded_ordinary_payload_members_are_eligible(database, change):
    body = manifest(database)
    body["files"][2].update(change)
    with pytest.raises(ValueError, match="entry"):
        documents._members(json.dumps(body).encode(), database)


@pytest.mark.parametrize("name", REQUIRED)
@pytest.mark.parametrize("missing", [True, False])
def test_all_required_document_runtime_members_must_be_nonempty(database, name, missing):
    body = manifest(database)
    row = next(item for item in body["files"] if item["path"] == name)
    if missing:
        # Keep a full-length file list so the member check itself must catch the omission.
        row["path"] = "document-worker/_internal/unrelated.dll"
    else:
        row.update(bytes=0, sha256=digest(b""))
    with pytest.raises(ValueError, match="Missing"):
        documents._members(json.dumps(body).encode(), database)


@pytest.mark.parametrize("name", ["extra.dll", "extension.pyd", "bundle.zip", "other.EXE"])
def test_empty_runtime_binaries_do_not_count_as_dependencies(database, name):
    body = manifest(database)
    body["files"].append({"path": f"document-worker/_internal/{name}", "bytes": 0, "sha256": digest(b"")})
    with pytest.raises(ValueError, match="Missing"):
        documents._members(json.dumps(body).encode(), database)


def test_unique_member_names_required(database):
    body = manifest(database)
    rows = body["files"]
    rows.append(rows[2] | {"path": DEPENDENCY.replace("zip", "ZIP")})
    with pytest.raises(ValueError):
        documents._members(json.dumps(body).encode(), database)
    with pytest.raises(ValueError, match="Duplicate"):
        documents._members(b'{"schema":"a","schema":"b"}', database)


def test_signed_receipt_covers_raw_bytes_and_only_the_enrolled_files(monkeypatch, database):
    body = json.dumps(manifest(database)).encode()
    signature = json.dumps({"schema": SCHEMA, "manifest_sha256": digest(body)}).encode()
    run = Mock(return_value=SimpleNamespace(stdout=signature))
    monkeypatch.setattr(documents, "subprocess", SimpleNamespace(run=run, CREATE_NO_WINDOW=1, PIPE=-1, DEVNULL=-3))
    monkeypatch.setattr(documents, "_system_directory", lambda: Path("system"))
    monkeypatch.setattr(documents, "local_path", lambda p: p)
    monkeypatch.setattr(documents, "sys", SimpleNamespace(executable=str(ROOT / "CompanionPractice.exe")))
    documents._verify_publisher(ROOT, ENVELOPE, body)
    args = run.call_args.kwargs
    assert args["env"]["COMPANION_DOCUMENT_HOST"] == str(ROOT / HOST)
    assert args["env"]["COMPANION_DOCUMENT_WORKER"] == str(ROOT / WORKER)
    assert args["input"] == b"QUJD" and args["check"] and 0 < args["timeout"] <= 20
    with pytest.raises(ValueError, match="manifest differs"):
        documents._verify_publisher(ROOT, ENVELOPE, body + b"\n")
    with pytest.raises(ValueError, match="envelope"):
        documents._verify_publisher(ROOT, b'{"signedRelease":"QUJD","override":true}', body)
    run.side_effect = RuntimeError("invalid signer")
    with pytest.raises(RuntimeError, match="invalid signer"):
        documents._verify_publisher(ROOT, ENVELOPE, body)


def test_complete_tree_rechecked_before_each_cold_launch(monkeypatch, database):
    members = documents._members(json.dumps(manifest(database)).encode(), database)
    children = {
        ROOT / "document-host": [ROOT / HOST, ROOT / (HOST + ".config")],
        ROOT / "document-worker": [ROOT / WORKER, ROOT / "document-worker/_internal"],
        ROOT / "document-worker/_internal": [ROOT / DEPENDENCY, ROOT / PYTHON, ROOT / RUNTIME],
    }
    locks = Mock(side_effect=lambda _, path, **kwargs: path)
    monkeypatch.setattr(documents, "_lock", locks)
    monkeypatch.setattr(documents, "_directory_descriptor", lambda handle: handle)
    check_access = Mock()
    monkeypatch.setattr(documents, "_check_access", check_access)
    monkeypatch.setattr(documents, "local_path", lambda path: path)
    launch = Mock()
    monkeypatch.setattr(documents.DocumentExecution, "launch_cold", launch)
    execution = documents._PreviewExecution.__new__(documents._PreviewExecution)
    execution.workspace = HOME / "DocumentJobs"
    execution._instance = database.instance_id
    execution._operator = OPERATOR
    attempt = execution.workspace / database.instance_id.hex / uuid4().hex
    with (
        patch.object(Path, "iterdir", lambda path: iter(children[path])),
        patch.object(Path, "stat", lambda _: SimpleNamespace(st_size=3)),
        patch.object(Path, "open", lambda *_: io.BytesIO(b"abc")),
    ):
        execution._directories = documents._payload(ROOT, members, None, OPERATOR)
        assert {call.args[1] for call in locks.call_args_list} == set(children) | {ROOT / path for path in members}
        assert {call.args[1] for call in locks.call_args_list if call.kwargs.get("read_security")} == set(children)
        assert {call.args for call in check_access.call_args_list} == {(path, OPERATOR) for path in children}
        check_access.reset_mock()
        execution.launch_cold(attempt, "a" * 64)
        assert {call.args for call in check_access.call_args_list} == {(path, OPERATOR) for path in children}
        check_access.side_effect = ValueError("writable")
        with pytest.raises(ValueError, match="writable"):
            execution.launch_cold(attempt, "a" * 64)
        check_access.side_effect = None
        with pytest.raises(ValueError, match="workspace"):
            execution.launch_cold(ROOT / "other", "a" * 64)
        children[ROOT / "document-worker"].append(ROOT / "document-worker/extra.dll")
        with pytest.raises(ValueError, match="Unexpected document file"):
            execution.launch_cold(attempt, "a" * 64)
        children[ROOT / "document-worker"].clear()
        with pytest.raises(ValueError, match="Missing document file"):
            execution.launch_cold(attempt, "a" * 64)
        launch.assert_called_once_with(attempt, "a" * 64)
        members[DEPENDENCY] = (3, digest(b"xyz"))
        with pytest.raises(ValueError, match="digest changed"):
            documents._payload(ROOT, members, None, OPERATOR)
        members[DEPENDENCY] = (4, digest(b"abcd"))
        with pytest.raises(ValueError, match="length changed"):
            documents._payload(ROOT, members, None, OPERATOR)


def test_preview_files_cannot_be_written_or_replaced_while_in_use(monkeypatch):
    api = SimpleNamespace(
        GENERIC_READ=0x80000000, OPEN_EXISTING=3, CreateFile=Mock(return_value=42), CloseHandle=Mock()
    )
    monkeypatch.setitem(sys.modules, "_winapi", api)
    monkeypatch.setattr(documents, "local_path", Mock())
    with ExitStack() as resources:
        documents._lock(resources, ROOT / WORKER)
        api.CreateFile.assert_called_once_with(str(ROOT / WORKER), api.GENERIC_READ, 1, 0, 3, 0x00200000, 0)
        api.CloseHandle.assert_not_called()
    api.CloseHandle.assert_called_once_with(42)
    # A redirect discovered after opening must release that handle too.
    documents.local_path.side_effect = [None, ValueError("redirected")]
    with pytest.raises(ValueError, match="redirected"), ExitStack() as resources:
        documents._lock(resources, ROOT / WORKER)
    assert api.CloseHandle.call_count == 2


def _synthetic_descriptor(sddl):
    # Ask Windows to encode the test SID and ACL entirely in memory.
    descriptor = ctypes.c_void_p()
    length = ctypes.c_uint32()
    if not ctypes.windll.advapi32.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        ctypes.c_wchar_p(sddl), 1, ctypes.byref(descriptor), ctypes.byref(length)
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(descriptor, length.value)
    finally:
        ctypes.windll.kernel32.LocalFree(descriptor)


@WINDOWS
@pytest.mark.parametrize("aces", [READER + SYSTEM + OWNER, SYSTEM + OWNER + READER, OWNER + READER + SYSTEM])
def test_exact_protected_payload_permissions_in_any_order(aces):
    documents._check_access(_synthetic_descriptor(f"O:{OPERATOR}D:P{aces}"), OPERATOR)


@WINDOWS
@pytest.mark.parametrize("extra", ["", "(A;OI;0x170000;;;S-1-3-4)", "(A;OI;0x130000;;;S-1-3-0)"])
def test_an_owner_cannot_restore_write_permissions_after_validation(extra):
    with pytest.raises(ValueError):
        documents._check_access(_synthetic_descriptor(f"O:{OPERATOR}D:P{READER}{SYSTEM}{extra}"), OPERATOR)


@WINDOWS
def test_defaulted_or_truncated_descriptor_is_not_an_explicit_grant():
    raw = bytearray(_synthetic_descriptor(f"O:{OPERATOR}D:P{READER}{SYSTEM}{OWNER}"))
    raw[2] |= 0x08
    with pytest.raises(ValueError, match="Unprotected"):
        documents._check_access(raw, OPERATOR)
    with pytest.raises(ValueError):
        documents._check_access(raw[:16], OPERATOR)


@WINDOWS
@pytest.mark.parametrize(
    "sddl",
    [
        f"O:SYD:P{READER}{SYSTEM}",
        f"O:{OPERATOR}D:{READER}{SYSTEM}",
        f"O:{OPERATOR}D:P{SYSTEM}",
        f"O:{OPERATOR}D:P{READER}",
        f"O:{OPERATOR}D:P{READER}{SYSTEM}(A;;FR;;;BU)",
        f"O:{OPERATOR}D:P{READER}(A;;0x1200a9;;;SY)",
        f"O:{OPERATOR}D:P{READER}(A;;FA;;;BA)",
        f"O:{OPERATOR}D:P(A;;0x1200ab;;;{OPERATOR}){SYSTEM}",  # add files
        f"O:{OPERATOR}D:P(A;;0x1200ad;;;{OPERATOR}){SYSTEM}",  # add folders
        f"O:{OPERATOR}D:P(A;CI;0x1200a9;;;{OPERATOR}){SYSTEM}",
        f"O:{OPERATOR}D:P(A;ID;0x1200a9;;;{OPERATOR}){SYSTEM}",
        f"O:{OPERATOR}D:P(D;;0x1200a9;;;{OPERATOR}){SYSTEM}",
        f"O:{OPERATOR}D:P{READER}{READER}",
        f"O:{OPERATOR}D:P(A;;0x1200a9;;;{OPERATOR}){SYSTEM}",  # files would be unreadable
    ],
)
def test_reject_other_owners_permissions_inheritance_and_add_rights(sddl):
    raw = _synthetic_descriptor(sddl + OWNER)
    with pytest.raises(ValueError):
        documents._check_access(raw, OPERATOR)


@WINDOWS
def test_descriptor_read_uses_the_held_directory_handle(tmp_path):
    # Only a new empty fixture directory. Never change existing permissions.
    directory = tmp_path / "payload"
    directory.mkdir()
    with ExitStack() as resources:
        handle = documents._lock(resources, directory, directory=True, read_security=True)
        descriptor = documents._directory_descriptor(handle)
        if not descriptor[3] & 0x80 or not any(descriptor[4:8]) or not any(descriptor[16:20]):
            pytest.fail("Expected both owner and DACL from the locked directory")
        with pytest.raises(ValueError):
            documents._check_access(descriptor, OPERATOR)


def fake_members(monkeypatch, module, *names):
    """Keep explicit references to the replacements alongside the session under test."""
    members = {name: Mock() for name in names}
    for name, replacement in members.items():
        monkeypatch.setattr(module, name, replacement)
    return SimpleNamespace(**members)


@pytest.fixture
def preview(monkeypatch, database):
    monkeypatch.setenv("LOCALAPPDATA", str(HOME))
    monkeypatch.setattr(documents, "sys", SimpleNamespace(frozen=True, executable=str(ROOT / "CompanionPractice.exe")))
    monkeypatch.setattr(documents, "local_path", lambda path, **_: path)
    present = {"practice-documents.json", "practice-documents.signed.json"}
    monkeypatch.setattr(documents, "_present", lambda path: path.name in present)
    files = {
        "practice-documents.json": json.dumps(manifest(database)).encode(),
        "practice-documents.signed.json": ENVELOPE,
    }
    monkeypatch.setattr(documents, "read_bytes", lambda path, _: files[path.name])
    calls = fake_members(
        monkeypatch,
        documents,
        "_lock",
        "_payload",
        "_verify_publisher",
        "ReportRuntimeConfig",
        "_PreviewExecution",
        "HostReports",
        "ReportService",
    )
    return SimpleNamespace(present=present, calls=calls)


def test_absent_and_non_preview_enrollment_never_open_payload(preview, monkeypatch, database):
    with ExitStack() as resources:
        monkeypatch.setenv("LOCALAPPDATA", "ordinary")
        assert documents.enrolled_execution(ROOT, database, 15442, resources, OPERATOR) is None
        monkeypatch.setenv("LOCALAPPDATA", str(HOME))
        preview.present.clear()
        assert documents.enrolled_execution(ROOT, database, 15443, resources, OPERATOR) is None
    preview.calls._lock.assert_not_called()
    preview.calls._verify_publisher.assert_not_called()


@pytest.mark.parametrize(
    "guard", ["manifest", "signature", "source", "image", "root", "port", "stop", "checklist", "host"]
)
def test_no_partial_or_alternate_preview_authority(preview, database, guard):
    if guard == "manifest":
        preview.present.remove("practice-documents.json")
    if guard == "signature":
        preview.present.remove("practice-documents.signed.json")
    if guard == "source":
        documents.sys.frozen = False
    if guard == "image":
        documents.sys.executable = str(HOME / "CompanionPractice.exe")
    if guard == "stop":
        preview.present.add("stop.request")
    if guard == "checklist":
        preview.present.add("book-checklist.json")
    if guard == "host":
        preview.present.add("document-worker.json")
    with ExitStack() as resources, pytest.raises(ValueError):
        documents.enrolled_execution(
            HOME if guard == "root" else ROOT, database, 15442 if guard == "port" else 15443, resources, OPERATOR
        )
    preview.calls._PreviewExecution.assert_not_called()


@pytest.fixture
def session(monkeypatch, database, preview):
    events = []
    sid = OPERATOR
    connection = Mock()
    connection.execute.return_value.fetchone.return_value = {"baseline_source_id": "synthetic-so1"}
    pools = []

    @contextmanager
    def pooled():
        pool = SimpleNamespace(instance_id=database.instance_id, connect=lambda: nullcontext(connection))
        pools.append(pool)
        index = len(pools)
        try:
            yield pool
        finally:
            events.append(f"closed pool {index}")

    database.pooled = pooled
    monkeypatch.setattr(practice, "current_sid", lambda: sid)
    monkeypatch.setattr(practice, "local_path", lambda path, **_: path)
    monkeypatch.setattr(practice, "read_text", lambda *_: sid)
    monkeypatch.setattr(practice, "read_database_configuration", lambda _: (database, 15443))
    operator = fake_members(
        monkeypatch,
        practice,
        "read_library_configuration",
        "ensure_practice_database",
        "rsa",
        "InventoryOperations",
        "InventoryBackend",
        "SourceRefresh",
        "PracticeWriter",
    )
    owner = preview.calls.HostReports.return_value
    owner.service = preview.calls.ReportService.return_value
    owner.close.side_effect = lambda: events.append("documents")
    operator.InventoryOperations.return_value.close.side_effect = lambda: events.append("inventory")
    return SimpleNamespace(
        events=events,
        pools=pools,
        connection=connection,
        owner=owner,
        present=preview.present,
        operator=operator,
        documents=preview.calls,
    )


def test_document_job_directory_fits_the_windows_host_before_accepting_jobs():
    # Two 32-character IDs and the longest file name used by the .NET
    # launcher have to fit even before the release of a worker is observed.
    def sample(name):
        return Path(name) / "DocumentJobs" / ("f" * 32) / ("a" * 32) / "process.pending"

    size = 259 - len(str(sample("A"))) + 1
    home = Path("A" * size)
    assert len(str(sample(home)).encode("utf-16-le")) == 2 * 259
    assert documents._workspace(home) == home / "DocumentJobs"
    for invalid in [Path("A" * (size + 1)), Path(("A" * (size - 1)) + "\U00010000")]:
        with pytest.raises(ValueError, match="too long"):
            documents._workspace(invalid)


def test_session_reuses_authority_but_separates_leases_and_checks_liveness(session, database):
    desktop = practice.PracticeSession()
    try:
        session.operator.ensure_practice_database.assert_called_once_with(ROOT, database, allow_start=False)
        session.documents.ReportRuntimeConfig.assert_called_once_with(
            database.instance_id, ROOT / HOST, ROOT / WORKER, HOME / "DocumentJobs"
        )
        assert any(
            call.args[1] == HOME / "DocumentJobs" and call.kwargs.get("directory")
            for call in session.documents._lock.call_args_list
        )
        assert session.documents._verify_publisher.call_args.args == (
            ROOT,
            ENVELOPE,
            json.dumps(manifest(database)).encode(),
        )
        assert (
            session.documents._payload.call_args.args[-1]
            == session.documents._PreviewExecution.call_args.args[-1]
            == OPERATOR
        )
        assert not any(call.kwargs.get("read_security") for call in session.documents._lock.call_args_list)
        assert len(session.pools) == 2
        assert session.operator.InventoryOperations.call_args.args[1] is session.pools[0]
        assert session.documents.ReportService.call_args.args[0] is session.pools[1]
        inventory = session.operator.InventoryOperations.call_args.kwargs
        reports = session.documents.ReportService.call_args.kwargs
        assert inventory["reports"] is session.owner.service
        assert inventory["practice_lots"].home == HOME
        assert inventory["practice_lots"].source_check == inventory["source_check_file"]
        assert inventory["practice_lots"].operator == OPERATOR
        assert inventory["source_instance"] == reports["source_instance"] == database.source_instance
        assert inventory["library_publications"] is reports["libraries"]
        assert inventory["generations"] == reports["generations"] == ROOT / "generations"
        reports["book_planner"]("query")
        session.operator.InventoryOperations.return_value.inventory.book_plan.assert_called_once_with("query")
        session.owner.start.assert_called_once_with()
        assert desktop.call("runtime.context", {})["instanceId"] == str(database.instance_id)
        session.owner.check_running.side_effect = RuntimeError("offline")
        with pytest.raises(RuntimeError, match="offline"):
            desktop.call("runtime.context", {})
    finally:
        desktop.close()
    assert session.events == ["documents", "closed pool 2", "inventory", "closed pool 1"]


@WINDOWS
@pytest.mark.parametrize("job", ["", "unrelated", "0" * 32])
def test_supervised_worker_must_belong_to_the_desktop_job(session, monkeypatch, job):
    monkeypatch.setenv("COMPANION_PRACTICE_JOB", job)
    with pytest.raises(ValueError, match="supervision"):
        practice.PracticeSession()
    session.operator.ensure_practice_database.assert_not_called()


def test_desktop_launch_cannot_gain_or_lose_document_enrollment(preview, monkeypatch, database):
    key = "COMPANION_PRACTICE_JOB"
    with ExitStack() as resources:
        monkeypatch.setenv(key, "without-documents")
        with pytest.raises(ValueError, match="supervision"):
            documents.enrolled_execution(ROOT, database, 15443, resources, OPERATOR)
        preview.present.clear()
        assert documents.enrolled_execution(ROOT, database, 15443, resources, OPERATOR) is None
        monkeypatch.setenv(key, "0" * 32)
        with pytest.raises(ValueError, match="Expected supervised"):
            documents.enrolled_execution(ROOT, database, 15443, resources, OPERATOR)
        monkeypatch.setenv("LOCALAPPDATA", "ordinary")
        with pytest.raises(ValueError, match="Expected supervised"):
            documents.enrolled_execution(ROOT, database, 15443, resources, OPERATOR)
    preview.calls._lock.assert_not_called()


def test_detached_preview_accepts_only_book_pdf_generation(session):
    desktop = practice.PracticeSession()
    try:
        params = dict(
            method="POST",
            path="/books/generate",
            body='{"delivery_mode":"pdf"}',
            contentType="application/json",
            contract="companion-v1",
            cursor="",
            commandId=str(uuid4()),
        )
        desktop._assertion = Mock(return_value="bound")
        for change in ({"path": "/books/print-claim"}, {"body": '{"delivery_mode":"print"}'}):
            with pytest.raises(ValueError, match="Printing"):
                desktop.call("service.http", params | change)
        desktop._assertion.assert_not_called()
        operations = session.operator.InventoryOperations.return_value
        assert desktop.operations is operations
        operations.execute.assert_not_called()
        operations.execute.return_value = (200, {})
        session.operator.InventoryBackend.return_value.encode.return_value = (b"{}", "application/json")
        assert desktop.call("service.http", params)["status"] == 200
        operations.execute.assert_called_once_with("bound", practice.service_request(params))
    finally:
        desktop.close()


def test_no_enrollment_preserves_source_fixture_injection(session):
    session.present.clear()
    desktop = practice.PracticeSession()
    try:
        assert "reports" not in session.operator.InventoryOperations.call_args.kwargs
        assert "practice_lots" not in session.operator.InventoryOperations.call_args.kwargs
        session.documents.HostReports.assert_not_called()
    finally:
        desktop.close()
    assert session.events == ["inventory", "closed pool 1"]


def test_invalid_signature_or_redirect_stops_before_database_start(session):
    session.documents._verify_publisher.side_effect = ValueError("publisher")
    with pytest.raises(ValueError, match="publisher"):
        practice.PracticeSession()
    session.documents._lock.side_effect = ValueError("redirect")
    with pytest.raises(ValueError, match="redirect"):
        practice.PracticeSession()
    session.operator.ensure_practice_database.assert_not_called()
    session.documents.HostReports.assert_not_called()


@pytest.mark.parametrize("changed", ["operator", "database"])
def test_authority_must_match_after_locking(session, monkeypatch, database, changed):
    if changed == "operator":
        monkeypatch.setattr(practice, "read_text", Mock(side_effect=[practice.current_sid(), "S-1-5-21-1-2-3-1002"]))
    else:
        selected = Mock(side_effect=[(database, 15443), (database, 15442)])
        monkeypatch.setattr(practice, "read_database_configuration", selected)
    with pytest.raises(ValueError, match="enrollment changed"):
        practice.PracticeSession()
    session.operator.ensure_practice_database.assert_not_called()
    session.owner.start.assert_not_called()


def test_wrong_baseline_and_partial_startup_release_ownership(session):
    session.connection.execute.return_value.fetchone.return_value = {"baseline_source_id": "unrelated"}
    with pytest.raises(ValueError, match="synthetic"):
        practice.PracticeSession()
    assert session.events == ["closed pool 2", "closed pool 1"]
    session.owner.start.assert_not_called()
    session.connection.execute.return_value.fetchone.return_value = {"baseline_source_id": "synthetic-so1"}
    session.owner.start.side_effect = RuntimeError("startup failed")
    with pytest.raises(RuntimeError, match="startup failed"):
        practice.PracticeSession()
    assert session.events[-4:] == ["documents", "closed pool 4", "inventory", "closed pool 3"]


CONTEXT = b'{"method":"runtime.context","params":{}}\n'
SHUTDOWN = ["documents", "closed pool 2", "inventory", "closed pool 1"]


@pytest.fixture
def pipe(monkeypatch):
    # Exercise main() using the same Windows anonymous-pipe type as the launcher.
    read, write = os.pipe()
    with os.fdopen(read, "rb") as reader, os.fdopen(write, "wb", buffering=0) as writer:
        output = io.BytesIO()
        streams = SimpleNamespace(
            argv=["worker"], stdin=SimpleNamespace(buffer=reader), stdout=SimpleNamespace(buffer=output)
        )
        monkeypatch.setattr(practice, "sys", streams)
        monkeypatch.setattr(practice, "time", SimpleNamespace(sleep=lambda _: pytest.fail("Unexpected idle wait")))
        yield writer, output


@WINDOWS
def test_stdio_ordinary_request_error_and_clean_eof(session, pipe, database):
    writer, output = pipe
    writer.write(b'{"invalid":true}\n' + CONTEXT + CONTEXT)
    writer.close()
    assert practice.main() == 0
    error, first, second = (json.loads(line) for line in output.getvalue().splitlines())
    assert error.keys() == {"error"}
    assert first == second and first["result"]["instanceId"] == str(database.instance_id)
    assert session.events == SHUTDOWN


@WINDOWS
def test_stdio_without_document_enrollment_keeps_the_source_session(session, pipe):
    session.present.clear()
    writer, output = pipe
    writer.write(CONTEXT)
    writer.close()
    assert practice.main() == 0
    assert json.loads(output.getvalue())["result"]["mode"] == "practice"
    session.owner.start.assert_not_called()
    assert session.events == ["inventory", "closed pool 1"]


@WINDOWS
@pytest.mark.parametrize("payload", [b"truncated", b"0123456789abcdef\n"])
def test_stdio_incomplete_or_oversized_message_closes_silently(session, pipe, monkeypatch, payload):
    monkeypatch.setattr(practice, "LIMIT", 16)
    writer, output = pipe
    writer.write(payload)
    writer.close()
    assert practice.main() == 2
    assert output.getvalue() == b""
    assert session.events == SHUTDOWN


@WINDOWS
@pytest.mark.parametrize("stage", ["before", "after"])
def test_stdio_coordinator_loss_is_terminal_during_dispatch(session, pipe, monkeypatch, stage):
    writer, output = pipe
    writer.write(CONTEXT * 2)
    writer.close()
    original = practice.PracticeSession.call
    calls = []

    def interrupt(desktop, method, params):
        calls.append(method)
        if stage == "before":
            session.owner.check_running.side_effect = RuntimeError("private failure")
        result = original(desktop, method, params)
        session.present.add("stop.request")
        return result

    monkeypatch.setattr(practice.PracticeSession, "call", interrupt)
    assert practice.main() == 1
    assert calls == ["runtime.context"] and output.getvalue() == b""
    assert session.events == SHUTDOWN


@WINDOWS
@pytest.mark.parametrize("partial", [b"", b'{"method":'])
@pytest.mark.parametrize("cause", ["stop", "failure"])
def test_stdio_idle_exit_without_waiting_for_new_request_or_eof(session, pipe, partial, cause):
    writer, output = pipe
    if partial:
        writer.write(partial)
    waits = []

    def interrupt(_delay):
        if waits:
            pytest.fail("Still waiting after stop")
        waits.append(True)
        if cause == "stop":
            session.present.add("stop.request")
        else:
            session.owner.check_running.side_effect = RuntimeError("private failure")

    practice.time.sleep = interrupt
    assert practice.main() == 1
    assert waits and not writer.closed and output.getvalue() == b""
    assert session.events == SHUTDOWN


@WINDOWS
def test_stdio_failed_coordinator_close_still_releases_all_pools(session, pipe):
    writer, output = pipe
    writer.close()

    def retain(resources, path, **kwargs):
        if path == ROOT / "CompanionPractice.exe":
            resources.callback(session.events.append, "unlock")

    def failed():
        session.events.append("documents")
        raise RuntimeError("private cleanup failure")

    session.documents._lock.side_effect = retain
    session.operator.SourceRefresh.return_value.close.side_effect = lambda: session.events.append("refresh")
    session.operator.InventoryBackend.return_value.close.side_effect = lambda: session.events.append("backend")
    session.owner.close.side_effect = failed
    assert practice.main() == 1
    assert output.getvalue() == b""
    assert session.events == ["refresh", "backend", *SHUTDOWN, "unlock"]

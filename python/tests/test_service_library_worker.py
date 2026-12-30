"""One attempt binds its configuration and never publishes or silently retries."""

import hashlib
import json
from contextlib import closing
from io import BytesIO
from uuid import UUID, uuid4

import pytest
from pypdf import PdfWriter

from book_builder.service import library_worker
from book_builder.service.library_completion import verify_library_completion
from book_builder.service.library_diagnostics import AcquisitionError, failure_diagnostic
from book_builder.service.library_generation import LibraryResource, PreparedLibraryGeneration
from book_builder.service.library_inventory import SELECT, LibraryError


@pytest.fixture
def attempt(tmp_path, monkeypatch):
    root = tmp_path / uuid4().hex
    root.mkdir()
    value = {
        "schema": "companion-library-request-1",
        "attempt_id": root.name,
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
    raw = json.dumps(value).encode()
    (root / "request.json").write_bytes(raw)
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(72, 144)
    writer.write(output)
    data = output.getvalue()
    calls = []

    class Reader:
        closed = 0

        def __init__(self, resource, host, token, *, deadline_seconds):
            self.resource = resource

        def close(self):
            type(self).closed += 1

        def capture(self):
            calls.append("capture")
            return json.dumps(
                {
                    "schema": "engineering-delta-capture-1",
                    "driveId": "test-drive",
                    "folderId": "pdfs",
                    "observedAtUtc": "2026-10-28T18:00:00Z",
                    "completedAtUtc": "2026-10-28T18:00:01Z",
                    "pages": [
                        {
                            "requestUrl": "https://graph.microsoft.com/v1.0/drives/test-drive/root/delta?$top=200&$select="
                            + SELECT,
                            "response": {
                                "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/test-drive/root/delta?token=complete",
                                "value": [
                                    {
                                        "id": "root",
                                        "name": "root",
                                        "root": {},
                                        "folder": {},
                                        "parentReference": {"driveId": "test-drive"},
                                    },
                                    {
                                        "id": "pdfs",
                                        "name": "PDFs",
                                        "folder": {},
                                        "parentReference": {"driveId": "test-drive", "id": "root"},
                                    },
                                    {
                                        "id": "one",
                                        "name": "Part.pdf",
                                        "size": len(data),
                                        "file": {},
                                        "eTag": "v1",
                                        "parentReference": {"driveId": "test-drive", "id": "pdfs"},
                                    },
                                ],
                            },
                        }
                    ],
                }
            ).encode()

        def download(self, selected):
            calls.append("download")
            return closing(BytesIO(data))

    monkeypatch.setattr(library_worker, "GraphLibraryReader", Reader)
    return root, hashlib.sha256(raw).hexdigest(), calls, Reader


def test_worker_retains_candidate_and_exact_completion_without_publication(attempt):
    root, digest, calls, reader = attempt
    assert library_worker.run(root, digest) == 0
    assert reader.closed == 1
    completed = json.loads((root / "completed.json").read_bytes())
    assert completed["attempt_id"] == root.name and completed["configuration_sha256"] == digest
    assert completed["pdf_count"] == 1 and completed["published"] is False
    _, resource, _ = library_worker.configuration(root, digest)
    generation = PreparedLibraryGeneration(root / "generation", completed["generation_id"], resource)
    assert (
        hashlib.sha256(generation.read_pdf("one")).hexdigest()
        == generation.metadata()["files"][0]["artifact"]["sha256"]
    )
    assert calls == ["capture", "download"] and not (root / "failed.json").exists()
    assert not (root / "active.json").exists()
    assert library_worker.run(root, digest) == 1
    assert calls == ["capture", "download"]


def test_changed_configuration_never_starts_attempt(attempt):
    root, digest, calls, _ = attempt
    path = root / "request.json"
    path.write_bytes(path.read_bytes() + b" ")
    assert library_worker.run(root, digest) == 1
    assert not calls and not (root / "started.json").exists()


@pytest.mark.parametrize(
    "field,value",
    [
        ("attempt_id", "0" * 32),
        ("instance_id", "bad"),
        ("tenant_id", "common"),
        ("deadline_seconds", 1801),
        ("unexpected", "field"),
    ],
)
def test_invalid_enrollment_never_starts_attempt(attempt, field, value):
    root, _, calls, _ = attempt
    path = root / "request.json"
    config = json.loads(path.read_bytes())
    config[field] = value
    raw = json.dumps(config).encode()
    path.write_bytes(raw)
    assert library_worker.run(root, hashlib.sha256(raw).hexdigest()) == 1
    assert not calls and not (root / "started.json").exists()


def test_failure_is_retained_without_exception_text_or_retry(attempt, monkeypatch):
    root, digest, calls, reader = attempt

    def failed(self):
        calls.append("failed")
        raise OSError("synthetic bearer URL and token")

    monkeypatch.setattr(reader, "capture", failed)
    assert library_worker.run(root, digest) == 1
    assert reader.closed == 1
    failure = (root / "failed.json").read_text()
    assert json.loads(failure)["stage"] == "inventory" and "bearer" not in failure
    assert not (root / "completed.json").exists()
    assert library_worker.run(root, digest) == 1
    assert calls == ["failed"]


@pytest.fixture
def completed_attempt(attempt):
    root, digest, _, _ = attempt
    assert library_worker.run(root, digest) == 0
    request = json.loads((root / "request.json").read_bytes())
    launch = {
        "schema": "companion-library-process-1",
        "attempt_id": root.name,
        "configuration_sha256": digest,
        "deadline_seconds": 30,
        "maximum_memory_bytes": 2147483648,
    }
    (root / "launch.json").write_text(json.dumps(launch))
    (root / "process.json").write_text(
        json.dumps(
            {
                **launch,
                "worker_started": True,
                "job_empty": True,
                "forced_stop": False,
                "exit_code": 0,
                "deadline_expired": False,
                "cancelled": False,
            }
        )
    )
    return root, digest, UUID(request["instance_id"]), LibraryResource(request["resource_id"], "test-drive", "pdfs")


def verify_completed(value):
    root, digest, instance, resource = value
    return verify_library_completion(root, digest, instance_id=instance, resource=resource)


def test_complete_attempt_is_verified_without_writes_or_publication(completed_attempt):
    root, _, _, _ = completed_attempt
    before = {path: path.read_bytes() for path in root.rglob("*") if path.is_file()}
    generation = verify_completed(completed_attempt)
    assert generation.read_pdf("one")
    assert {path: path.read_bytes() for path in root.rglob("*") if path.is_file()} == before


@pytest.mark.parametrize("name", ["launch.json", "started.json", "process.json", "completed.json"])
def test_completion_requires_every_receipt(completed_attempt, name):
    (completed_attempt[0] / name).unlink()
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


@pytest.mark.parametrize(
    "field,value",
    [
        ("job_empty", False),
        ("worker_started", False),
        ("forced_stop", True),
        ("deadline_expired", True),
        ("cancelled", True),
        ("exit_code", 1),
        ("exit_code", False),
        ("configuration_sha256", "0" * 64),
        ("attempt_id", "0" * 32),
    ],
)
def test_incomplete_or_foreign_native_receipt_is_refused(completed_attempt, field, value):
    path = completed_attempt[0] / "process.json"
    record = json.loads(path.read_bytes())
    path.write_text(json.dumps({**record, field: value}))
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


@pytest.mark.parametrize(
    "field,value",
    [
        ("published", True),
        ("pdf_count", 0),
        ("pdf_bytes", 0),
        ("pdf_bytes", 1073741825),
        ("instance_id", str(uuid4())),
        ("resource_id", str(uuid4())),
        ("completed_at", "2026-10-01T00:00:00Z"),
        ("completed_at", "2026-10-28T19:00:00"),
    ],
)
def test_completion_receipt_must_match_retained_candidate(completed_attempt, field, value):
    path = completed_attempt[0] / "completed.json"
    record = json.loads(path.read_bytes())
    path.write_text(json.dumps({**record, field: value}))
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


@pytest.mark.parametrize("name", ["failed.json", "process.pending"])
def test_failure_or_pending_evidence_prevents_admission(completed_attempt, name):
    (completed_attempt[0] / name).write_text("{}")
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


def test_changed_original_content_is_not_admitted(completed_attempt):
    path = next((completed_attempt[0] / "generation/files").iterdir())
    path.write_bytes(path.read_bytes() + b"changed")
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


def test_extra_candidate_member_is_not_silently_adopted(completed_attempt):
    (completed_attempt[0] / "generation/files/extra.pdf").write_bytes(b"extra")
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


def test_changed_request_or_enrollment_is_refused(completed_attempt):
    root, digest, _, resource = completed_attempt
    with pytest.raises(LibraryError):
        verify_library_completion(root, digest, instance_id=uuid4(), resource=resource)
    path = root / "request.json"
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        verify_completed(completed_attempt)


def test_content_failure_records_only_fixed_code_status_and_item_digest(attempt, monkeypatch):
    root, digest, _, reader = attempt

    def refused(self, selected):
        raise AcquisitionError("download_http", http_status=403)

    monkeypatch.setattr(reader, "download", refused)
    assert library_worker.run(root, digest) == 1
    failure = json.loads((root / "failed.json").read_bytes())
    assert failure["stage"] == "content"
    assert failure["diagnostic"] == {
        "kind": "download_http",
        "http_status": 403,
        "item_sha256": hashlib.sha256(b"one").hexdigest(),
    }
    assert not (root / "completed.json").exists()


def test_unexpected_exception_text_is_never_a_diagnostic():
    assert failure_diagnostic(OSError("private path and bearer URL")) == {"kind": "unclassified"}


@pytest.mark.parametrize(
    "kind,status,item",
    [
        ("private URL", None, None),
        ("transport", "secret", None),
        ("transport", True, None),
        ("transport", 999, None),
        ("transport", None, "private name"),
    ],
)
def test_diagnostic_values_are_bounded_and_allowlisted(kind, status, item):
    with pytest.raises(ValueError):
        AcquisitionError(kind, http_status=status, item_sha256=item)


def test_completion_manifest_reads_do_not_grow_with_pdf_count(completed_attempt, monkeypatch):
    from book_builder.service import library_resources

    root, _, _, _ = completed_attempt
    path = root / "generation/generation.json"
    metadata = json.loads(path.read_bytes())
    original = metadata["files"][0]
    copy_key = "files/" + uuid4().hex + ".pdf"
    (root / "generation" / copy_key).write_bytes((root / "generation" / original["storageKey"]).read_bytes())
    metadata["files"].append({**original, "itemId": "two", "relativePath": "Other.pdf", "storageKey": copy_key})
    encoded = json.dumps(metadata).encode()
    path.write_bytes(encoded)
    completed = json.loads((root / "completed.json").read_bytes())
    completed.update(
        generation_id=hashlib.sha256(encoded).hexdigest(), pdf_count=2, pdf_bytes=completed["pdf_bytes"] * 2
    )
    (root / "completed.json").write_text(json.dumps(completed))
    read = library_resources.read_bytes
    manifest_reads = []

    def counted(path, limit):
        if path.name == "generation.json":
            manifest_reads.append(path)
        return read(path, limit)

    monkeypatch.setattr(library_resources, "read_bytes", counted)
    assert verify_completed(completed_attempt)
    assert len(manifest_reads) <= 3

"""Native-selected publication uses only fixed enrolled host resources."""

import hashlib
import json
import shutil
from uuid import uuid4

import pytest

from book_builder.service.library_administration import publish_library
from book_builder.service.library_resources import LibraryError
from tests import test_service_library_worker as fixtures

attempt = fixtures.attempt
completed_attempt = fixtures.completed_attempt


@pytest.fixture
def selected(tmp_path, completed_attempt):
    source, digest, instance, resource = completed_attempt
    root = tmp_path / "installed"
    request = uuid4().hex
    operation = root / "admin/operations" / request
    operation.mkdir(parents=True)
    for name in ("backend", "library/generations", "library/publications", "admin/library/attempts"):
        (root / name).mkdir(parents=True)
    (root / "admin/service.id").write_text(str(instance))
    (root / "backend/instance.id").write_text(str(instance))
    (root / "backend/library.json").write_text(
        json.dumps(
            {
                "schema": "companion-library-enrollment-1",
                "instance_id": str(instance),
                "resource_id": resource.resource_id,
                "drive_id": resource.drive_id,
                "folder_id": resource.folder_id,
            }
        )
    )
    shutil.copytree(source, root / "admin/library/attempts" / source.name)
    (operation / "setup.launch").write_bytes(b"companion-setup-1")
    value = {
        "schema": "companion-library-publish-1",
        "instance_id": str(instance),
        "resource_id": resource.resource_id,
        "attempt_id": source.name,
        "attempt_origin": "imported",
        "request_sha256": digest,
        "generation_id": json.loads((source / "completed.json").read_bytes())["generation_id"],
        "expected_generation": None,
    }
    select(root, request, value)
    return root, request, value


def select(root, request, value):
    raw = json.dumps(value).encode()
    (root / "admin/library-publication.json").write_bytes(raw)
    (root / "admin/operations" / request / "selection.sha256").write_text(hashlib.sha256(raw).hexdigest())


def test_stopped_imported_publication_preserves_originals_and_exact_replay(selected):
    root, request, value = selected
    source = root / "admin/library/attempts" / value["attempt_id"]
    before = {p.relative_to(source): p.read_bytes() for p in source.rglob("*") if p.is_file()}
    result = publish_library(root, request)
    assert result["generationId"] == value["generation_id"] and result["pdfCount"] == 1
    assert result["pdfBytes"] > 0 and result["requestId"] == request
    assert publish_library(root, request) == result
    assert {p.relative_to(source): p.read_bytes() for p in source.rglob("*") if p.is_file()} == before


def test_service_attempt_uses_same_publication_contract(selected):
    root, request, value = selected
    (root / "runtime/library/attempts").mkdir(parents=True)
    shutil.copytree(
        root / "admin/library/attempts" / value["attempt_id"], root / "runtime/library/attempts" / value["attempt_id"]
    )
    select(root, request, {**value, "attempt_origin": "service"})
    assert publish_library(root, request)["generationId"] == value["generation_id"]


@pytest.mark.parametrize(
    "field,changed",
    [
        ("instance_id", str(uuid4())),
        ("resource_id", str(uuid4())),
        ("attempt_id", "../outside"),
        ("attempt_id", "0" * 32),
        ("attempt_origin", "C:\\outside"),
        ("request_sha256", "0" * 64),
        ("generation_id", "f" * 64),
        ("expected_generation", "e" * 64),
        ("path", "outside"),
    ],
)
def test_changed_selection_refuses_before_publication(selected, field, changed):
    root, request, value = selected
    select(root, request, {**value, field: changed})
    with pytest.raises((LibraryError, ValueError)):
        publish_library(root, request)
    assert not (root / "library/active.json").exists()
    assert not (root / "library/pending.json").exists()


def test_missing_claim_changed_input_and_missing_enrollment_are_refused(selected):
    root, request, value = selected
    path = root / "admin/library-publication.json"
    original = path.read_bytes()
    path.write_bytes(original + b" ")
    with pytest.raises(LibraryError, match="changed"):
        publish_library(root, request)
    path.write_bytes(original)
    (root / "backend/library.json").unlink()
    with pytest.raises(LibraryError):
        publish_library(root, request)
    (root / "admin/operations" / request / "setup.launch").write_bytes(b"wrong")
    with pytest.raises(LibraryError, match="ownership"):
        publish_library(root, request)

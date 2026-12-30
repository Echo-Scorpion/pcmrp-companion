"""Stopped library publication preserves old originals and uncertain outcomes."""

import hashlib
import json
from uuid import uuid4

import pytest

from book_builder.service import library_publication
from book_builder.service.library_publication import LibraryPublications
from book_builder.service.library_resources import LibraryError
from tests import test_service_library_worker as worker_fixtures

attempt = worker_fixtures.attempt
completed_attempt = worker_fixtures.completed_attempt


@pytest.fixture
def publications(tmp_path, completed_attempt):
    root = tmp_path / "library"
    root.mkdir()
    (root / "generations").mkdir()
    (root / "publications").mkdir()
    _, _, instance, resource = completed_attempt
    return LibraryPublications(root, instance_id=instance, resource=resource)


def publish(publications, completed_attempt, **options):
    root, digest, _, _ = completed_attempt
    return publications.publish(root, digest, **{"publication_id": uuid4(), "expected_generation": None, **options})


def next_candidate(completed_attempt):
    """Distinct verified fixture generation in the same stopped synthetic attempt."""
    root, _, _, _ = completed_attempt
    path = root / "generation/generation.json"
    value = json.loads(path.read_bytes())
    value["observedAtUtc"] = "2026-10-28T18:00:00.5Z"
    raw = json.dumps(value).encode()
    path.write_bytes(raw)
    complete = root / "completed.json"
    receipt = json.loads(complete.read_bytes())
    receipt["generation_id"] = hashlib.sha256(raw).hexdigest()
    complete.write_text(json.dumps(receipt))


def test_publication_copies_originals_and_old_selection_survives_refresh(publications, completed_attempt):
    assert publications.current() is None
    before = publish(publications, completed_attempt)
    original = before.read_pdf("one")
    assert publications.current() == before
    assert before.directory != completed_attempt[0] / "generation"
    next_candidate(completed_attempt)
    after = publish(publications, completed_attempt, expected_generation=before.generation_id)
    assert after.generation_id != before.generation_id
    assert publications.current() == after
    assert publications.retained(before.generation_id).read_pdf("one") == original
    assert not (publications.root / "pending.json").exists()


def test_compare_precondition_fails_before_writing(publications, completed_attempt):
    before = publish(publications, completed_attempt)
    next_candidate(completed_attempt)
    with pytest.raises(LibraryError, match="changed"):
        publish(publications, completed_attempt)
    assert publications.current() == before
    assert not (publications.root / "pending.json").exists()
    assert len(list((publications.root / "publications").iterdir())) == 1


def test_complete_replay_does_not_roll_back_newer_selection(publications, completed_attempt):
    identity = uuid4()
    source = completed_attempt[0]
    original_manifest = (source / "generation/generation.json").read_bytes()
    original_complete = (source / "completed.json").read_bytes()
    before = publish(publications, completed_attempt, publication_id=identity)
    next_candidate(completed_attempt)
    after = publish(publications, completed_attempt, expected_generation=before.generation_id)
    (source / "generation/generation.json").write_bytes(original_manifest)
    (source / "completed.json").write_bytes(original_complete)
    assert publish(publications, completed_attempt, publication_id=identity) == before
    assert publications.current() == after
    with pytest.raises(LibraryError, match="command changed"):
        publish(publications, completed_attempt, publication_id=identity, expected_generation=after.generation_id)


@pytest.mark.parametrize("failure", ["copy", "replace", "receipt"])
def test_interrupted_publication_blocks_retry_and_preserves_old_bytes(
    publications, completed_attempt, monkeypatch, failure
):
    before = publish(publications, completed_attempt)
    original = before.read_pdf("one")
    next_candidate(completed_attempt)
    identity = uuid4()

    def fail(*_args, **_kwargs):
        raise OSError("synthetic interruption")

    if failure == "copy":
        monkeypatch.setattr(library_publication.PreparedLibraryGeneration, "copy_to", fail)
    elif failure == "replace":
        monkeypatch.setattr(library_publication.os, "replace", fail)
    else:
        write = library_publication.write_new

        def fail_receipt(path, value):
            if path.name == "complete.json":
                fail()
            write(path, value)

        monkeypatch.setattr(library_publication, "write_new", fail_receipt)
    with pytest.raises(OSError):
        publish(publications, completed_attempt, publication_id=identity, expected_generation=before.generation_id)
    assert publications.retained(before.generation_id).read_pdf("one") == original
    assert (publications.root / "pending.json").exists()
    for retry_identity in (identity, uuid4()):
        with pytest.raises(LibraryError, match="inspection"):
            publish(
                publications, completed_attempt, publication_id=retry_identity, expected_generation=before.generation_id
            )
    if failure != "receipt":
        assert publications.current() == before
        candidate_id = json.loads((completed_attempt[0] / "completed.json").read_bytes())["generation_id"]
        with pytest.raises((LibraryError, OSError)):
            publications.retained(candidate_id)
    else:
        # Lost completion acknowledgement never claims selection was unchanged.
        assert publications.current().generation_id != before.generation_id


def test_unknown_unpublished_and_foreign_resources_are_not_adopted(publications, completed_attempt):
    for identity in ("../generation", "0" * 64):
        with pytest.raises((LibraryError, OSError)):
            publications.retained(identity)
    selected = publish(publications, completed_attempt)
    marker = selected.directory.parent / "published.json"
    receipt = json.loads(marker.read_bytes())
    receipt["instance_id"] = str(uuid4())
    marker.write_text(json.dumps(receipt))
    with pytest.raises(LibraryError):
        publications.current()


def test_changed_completion_cannot_create_publication(publications, completed_attempt):
    (completed_attempt[0] / "failed.json").write_text("{}")
    with pytest.raises(LibraryError):
        publish(publications, completed_attempt)
    assert publications.current() is None
    assert not (publications.root / "pending.json").exists()


def test_staging_refuses_existing_destination_and_keeps_source(publications, completed_attempt):
    selected = publish(publications, completed_attempt)
    original = selected.read_pdf("one")
    with pytest.raises(LibraryError, match="overlap"):
        selected.copy_to(selected.directory.parent / "generation")
    assert selected.read_pdf("one") == original


def test_distinct_command_cannot_readopt_retained_generation(publications, completed_attempt):
    selected = publish(publications, completed_attempt)
    with pytest.raises(LibraryError, match="already retained"):
        publish(publications, completed_attempt, expected_generation=selected.generation_id)
    assert publications.current() == selected
    assert not (publications.root / "pending.json").exists()


def test_historical_read_requires_matching_committed_journal(publications, completed_attempt):
    identity = uuid4()
    before = publish(publications, completed_attempt, publication_id=identity)
    next_candidate(completed_attempt)
    after = publish(publications, completed_attempt, expected_generation=before.generation_id)
    receipt = publications.root / "publications" / identity.hex / "complete.json"
    value = json.loads(receipt.read_bytes())
    value["request_sha256"] = "0" * 64
    receipt.write_text(json.dumps(value))
    with pytest.raises(LibraryError):
        publications.retained(before.generation_id)
    assert publications.current() == after

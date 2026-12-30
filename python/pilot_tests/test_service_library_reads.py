"""Real disposable PostgreSQL authorization around retained library reads."""

import base64
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from uuid import UUID, uuid4

import pytest
from pilot_tests import test_service_policy as policy_fixtures
from pilot_tests import test_source_publication as source_fixtures
from pydantic import ValidationError
from tests import test_service_library_publication as publication_fixtures
from tests import test_service_library_worker as worker_fixtures
from tests.test_source_generation import INSTANCE

from book_builder.service.library import LibraryCapacity, LibraryContentQuery, LibraryQuery, LibraryReadService
from book_builder.service.library_resources import LibraryError, PreparedLibraryGeneration
from book_builder.service.store import Actor, Forbidden

store = source_fixtures.store
policies = policy_fixtures.policies
completed_attempt = worker_fixtures.completed_attempt
publications = publication_fixtures.publications
OPERATOR = policy_fixtures.OPERATOR


@pytest.fixture
def attempt(tmp_path, monkeypatch, policy_instance):
    root, _, calls, reader = worker_fixtures.attempt.__wrapped__(tmp_path, monkeypatch)
    request = root / "request.json"
    value = json.loads(request.read_bytes())
    value["instance_id"] = str(policy_instance.instance_id)
    raw = json.dumps(value).encode()
    request.write_bytes(raw)
    return root, hashlib.sha256(raw).hexdigest(), calls, reader


@pytest.fixture
def library(policy_instance, policies, publications, completed_attempt):
    service = LibraryReadService(policy_instance, source_instance=UUID(INSTANCE), publications=publications)
    generation = publication_fixtures.publish(publications, completed_attempt)
    selection = {"resource_id": publications.resource.resource_id, "generation_id": generation.generation_id}
    return service, generation, selection, policies[-1]


def test_authorized_browse_and_content_keep_exact_originals(library):
    service, generation, selection, _ = library
    status = service.status(OPERATOR)
    assert status == {"configured": True, **selection, "observed_at": generation.metadata()["observedAtUtc"]}
    page = service.query(OPERATOR, LibraryQuery(**selection))
    assert page["total"] == 1 and page["next_offset"] is None
    item = page["items"][0]
    chunk = service.content(OPERATOR, LibraryContentQuery(**selection, item_id=item["item_id"], sha256=item["sha256"]))
    original = base64.b64decode(chunk["data_base64"], validate=True)
    assert original == generation.read_pdf(item["item_id"])
    assert hashlib.sha256(original).hexdigest() == chunk["sha256"]
    assert len(original) == chunk["byte_length"] and chunk["next_offset"] is None


def test_cached_pages_recheck_original_manifest_bytes_without_reparsing_the_catalog(library, monkeypatch):
    service, generation, selection, _ = library
    query = LibraryQuery(**selection)
    first = service.query(OPERATOR, query)
    initial = service.status(OPERATOR)

    def redundant_parse(*args):
        pytest.fail("Same enrollment and verified manifest should not require another JSON decode")

    monkeypatch.setattr(PreparedLibraryGeneration, "metadata", redundant_parse)
    assert service.query(OPERATOR, query) == first
    assert service.status(OPERATOR) == initial
    path = generation.directory / "generation.json"
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(LibraryError):
        service.query(OPERATOR, query)
    with pytest.raises(LibraryError):
        service.status(OPERATOR)


def test_cached_and_historical_reads_still_require_current_grant(library):
    service, _, selection, owner = library
    query = LibraryQuery(**selection)
    page = service.query(OPERATOR, query)
    assert service.query(OPERATOR, query) == page
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    for read in (lambda: service.status(OPERATOR), lambda: service.query(OPERATOR, query)):
        with pytest.raises(Forbidden):
            read()
    with pytest.raises(Forbidden):
        service.status(Actor("S-1-5-21-1-2-3-9999", uuid4()))


def test_revocation_during_content_verification_prevents_return(library, monkeypatch):
    service, generation, selection, owner = library
    original = PreparedLibraryGeneration.read_chunk
    digest = hashlib.sha256(generation.read_pdf("one")).hexdigest()

    def revoke(selected, *args, **kwargs):
        value = original(selected, *args, **kwargs)
        owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
        return value

    monkeypatch.setattr(PreparedLibraryGeneration, "read_chunk", revoke)
    with pytest.raises(Forbidden):
        service.content(OPERATOR, LibraryContentQuery(**selection, item_id="one", sha256=digest))


def test_foreign_resource_and_unpublished_generation_do_not_fall_back(library):
    service, _, selection, _ = library
    for changed in ({"resource_id": str(uuid4())}, {"generation_id": "0" * 64}):
        with pytest.raises((LibraryError, OSError)):
            service.query(OPERATOR, LibraryQuery(**{**selection, **changed}))
    with pytest.raises(ValidationError):
        service.query(OPERATOR, LibraryQuery.model_construct(**selection, limit=0, query="", offset=0))


def test_read_capacity_has_no_queue_and_releases_after_completion(library, monkeypatch):
    service, generation, selection, _ = library
    original = PreparedLibraryGeneration.read_chunk
    digest = hashlib.sha256(generation.read_pdf("one")).hexdigest()
    entered, release = Barrier(3), Event()

    def held(selected, *args, **kwargs):
        entered.wait(timeout=5)
        assert release.wait(timeout=5)
        return original(selected, *args, **kwargs)

    monkeypatch.setattr(PreparedLibraryGeneration, "read_chunk", held)
    query = LibraryContentQuery(**selection, item_id="one", sha256=digest)
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(service.content, OPERATOR, query) for _ in range(2)]
        try:
            entered.wait(timeout=5)
            with pytest.raises(LibraryCapacity):
                service.status(OPERATOR)
        finally:
            release.set()
        assert futures[0].result(timeout=5) == futures[1].result(timeout=5)
    assert service.status(OPERATOR)["generation_id"] == generation.generation_id


def test_authorization_and_resource_enrollment_cannot_use_different_instances(policy_instance, publications):
    other = type(publications)(publications.root, instance_id=uuid4(), resource=publications.resource)
    with pytest.raises(LibraryError):
        LibraryReadService(policy_instance, source_instance=UUID(INSTANCE), publications=other)

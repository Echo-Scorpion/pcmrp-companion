"""Prepared refresh keeps the old view available until canonical work completes."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event
from uuid import UUID, uuid4

import pytest

from book_builder.service.inventory import InventoryCapacity, InventoryQuery, InventoryService
from book_builder.service.policy import SetPartLead
from book_builder.service.store import StoreConflict
from pcmrp import production_planning as engine
from pcmrp.source_capture import CaptureError
from pcmrp.source_generation import PreparedSourceGeneration
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE


@pytest.fixture
def refresh_service(service_database, tmp_path):  # noqa: F811
    root = tmp_path / "generations"
    root.mkdir()
    with service_database.pooled() as database:
        service = InventoryService(database, generations=root, source_instance=UUID(INSTANCE))
        try:
            first = generation(root, stock=-2)
            service.publish_refresh(first, expected_generation=None)
            yield service, root, first
        finally:
            service.close()


def query(service):
    return service.query(ADMIN, InventoryQuery(search="COMP"))


def test_refresh_builds_once_and_preserves_last_good_reads_until_publication(refresh_service, monkeypatch):
    service, root, first = refresh_service
    before = query(service)
    next_source = generation(root, stock=4)
    entered, release = Event(), Event()
    calls = []
    original = engine.capture_planning_snapshot

    def held_build(*args, **kwargs):
        calls.append(1)
        entered.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", held_build)
    with ThreadPoolExecutor(1) as executor:
        pending = executor.submit(service.publish_refresh, next_source, expected_generation=first.generation_id)
        assert entered.wait(10)
        try:
            current = query(service)
            assert current == before
            with pytest.raises(InventoryCapacity, match="refresh"):
                service.publish_refresh(next_source, expected_generation=first.generation_id)
        finally:
            release.set()
        receipt = pending.result()
    after = query(service)
    assert receipt.generation == next_source and after["generation_id"] == next_source.generation_id
    assert after["result"]["items"][0]["to_make"] == 1 and before["result"]["items"][0]["to_make"] == 7
    assert len(calls) == 1


@pytest.mark.parametrize("failure", ["artifact", "calculation"])
def test_failed_preparation_preserves_active_source_and_warm_view(refresh_service, monkeypatch, failure):
    service, root, first = refresh_service
    before = query(service)
    candidate = generation(root, stock=4)
    if failure == "artifact":
        with (candidate.directory / "snapshot.db").open("ab") as output:
            output.write(b"changed")
        expected = CaptureError
    else:

        def reject(*args, **kwargs):
            raise RuntimeError("Synthetic calculation failure")

        monkeypatch.setattr(engine, "capture_planning_snapshot", reject)
        expected = RuntimeError
    with pytest.raises(expected):
        service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert query(service) == before
    assert service._sources.current().generation == first


def test_competing_policy_change_refuses_stale_preparation_without_rebase(refresh_service, monkeypatch):
    service, root, first = refresh_service
    candidate = generation(root, stock=4)
    original = engine.capture_planning_snapshot

    def edit_then_build(*args, **kwargs):
        service.policy.set_lead(
            ADMIN, SetPartLead(command_id=uuid4(), expected_revision=1, part_number="COMP", days=2.5)
        )
        monkeypatch.setattr(engine, "capture_planning_snapshot", original)
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", edit_then_build)
    with pytest.raises(StoreConflict, match="policy"):
        service.publish_refresh(candidate, expected_generation=first.generation_id)
    current = query(service)
    assert current["generation_id"] == first.generation_id and current["policy_revision"] == "2"
    assert current["result"]["items"][0]["lead_days"] == 2.5
    service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert query(service)["generation_id"] == candidate.generation_id


def test_close_during_build_prevents_later_publication_and_closes_reader(refresh_service, monkeypatch):
    service, root, first = refresh_service
    candidate = generation(root, stock=4)
    entered, release, closed = Event(), Event(), Event()
    original = PreparedSourceGeneration.open_reader

    @contextmanager
    def held_open(generation):
        with original(generation) as reader:
            if generation == candidate:
                entered.set()
                assert release.wait(10)
            try:
                yield reader
            finally:
                if generation == candidate:
                    closed.set()

    monkeypatch.setattr(PreparedSourceGeneration, "open_reader", held_open)
    with ThreadPoolExecutor(1) as executor:
        pending = executor.submit(service.publish_refresh, candidate, expected_generation=first.generation_id)
        assert entered.wait(10)
        try:
            service.close()
        finally:
            release.set()
        with pytest.raises(InventoryCapacity, match="draining"):
            pending.result()
    assert closed.is_set() and service._sources.current().generation == first


def test_lost_publication_ack_is_explicitly_replayed_without_duplicate_history(refresh_service, monkeypatch):
    service, root, first = refresh_service
    candidate = generation(root, stock=4)
    original = service._sources.publish

    def lost_ack(*args, **kwargs):
        original(*args, **kwargs)
        raise OSError("Synthetic lost acknowledgment")

    monkeypatch.setattr(service._sources, "publish", lost_ack)
    with pytest.raises(OSError, match="lost acknowledgment"):
        service.publish_refresh(candidate, expected_generation=first.generation_id)
    monkeypatch.setattr(service._sources, "publish", original)
    receipt = service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert receipt.cursor == 2 and query(service)["generation_id"] == candidate.generation_id
    third = generation(root, stock=5)
    service.publish_refresh(third, expected_generation=candidate.generation_id)
    assert service.publish_refresh(candidate, expected_generation=first.generation_id) == receipt
    assert query(service)["generation_id"] == third.generation_id


def test_refresh_releases_old_readers_and_bounds_cache(refresh_service, monkeypatch):
    import sqlite3

    service, root, first = refresh_service
    readers = []
    original = PreparedSourceGeneration.open_reader

    @contextmanager
    def track(generation):
        with original(generation) as pair:
            readers.append(pair[0].snapshot.conn)
            yield pair

    monkeypatch.setattr(PreparedSourceGeneration, "open_reader", track)
    previous = first
    for stock in (4, 5, 6):
        candidate = generation(root, stock=stock)
        service.publish_refresh(candidate, expected_generation=previous.generation_id)
        assert query(service)["generation_id"] == candidate.generation_id
        assert len(service._entries) <= 2
        previous = candidate
    service.close()
    for reader in readers:
        with pytest.raises(sqlite3.ProgrammingError, match="closed"):
            reader.execute("SELECT 1")


def test_competing_source_publication_never_moves_the_pointer_back(refresh_service, monkeypatch):
    service, root, first = refresh_service
    candidate = generation(root, stock=4)
    competitor = generation(root, stock=5)
    original = engine.capture_planning_snapshot

    def publish_then_build(*args, **kwargs):
        service._sources.publish(competitor, expected_generation=first.generation_id)
        monkeypatch.setattr(engine, "capture_planning_snapshot", original)
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", publish_then_build)
    with pytest.raises(StoreConflict, match="Active generation changed"):
        service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert query(service)["generation_id"] == competitor.generation_id


def test_date_rollover_during_calculation_requires_a_fresh_attempt(refresh_service, monkeypatch):
    service, root, first = refresh_service
    candidate = generation(root, stock=4)
    monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-08")
    original = engine.capture_planning_snapshot

    def rollover(*args, **kwargs):
        monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-10-09")
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", rollover)
    with pytest.raises(StoreConflict, match="Planning date changed"):
        service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert service._sources.current().generation == first
    service.publish_refresh(candidate, expected_generation=first.generation_id)
    assert query(service)["result"]["planning"]["as_of_date"] == "2026-10-09"


def test_delayed_old_reads_cannot_evict_the_just_published_preparation(refresh_service, monkeypatch):
    from datetime import date

    from book_builder.service.inventory import planning_as_of_date

    service, root, first = refresh_service
    old_selection = service.policy.read(ADMIN)
    second = generation(root, stock=4)
    service.publish_refresh(second, expected_generation=first.generation_id)
    later_selection = service.policy.read(ADMIN)
    candidate = generation(root, stock=5)
    entered, release = Event(), Event()
    original = engine.capture_planning_snapshot
    calls = []

    def held_build(*args, **kwargs):
        calls.append(1)
        entered.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(engine, "capture_planning_snapshot", held_build)
    with ThreadPoolExecutor(1) as executor:
        pending = executor.submit(service.publish_refresh, candidate, expected_generation=second.generation_id)
        assert entered.wait(10)
        try:
            # These are already-authorized requests delayed after policy.read;
            # each legitimately retains its earlier coherent source selection.
            for selection in (old_selection, later_selection):
                with service._cached_view(selection, date.fromisoformat(planning_as_of_date())):
                    pass
        finally:
            release.set()
        pending.result()
    assert query(service)["generation_id"] == candidate.generation_id
    assert len(calls) == 1

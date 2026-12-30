"""Prepared-source handoff after transient failures. All artifacts and views live in memory."""

import json
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import date
from itertools import product
from pathlib import PurePosixPath
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service import host_refresh, inventory

DAY = date(2026, 3, 15)
GOOD = "a" * 64
IDENTITY = {"instance_id": UUID(int=1), "source_instance_id": UUID(int=2), "boot_id": UUID(int=3)}
FAILURES = ("validation", "opening", "publication")


@dataclass(frozen=True)
class Selection:
    generation_id: str = GOOD
    revision: int = 7
    cursor: int = 8
    values: tuple = ()


class MemoryPath(PurePosixPath):
    """A name in the test mailbox, with no filesystem methods for reading or writing."""

    def is_dir(self):
        return True


def request(attempt, generation):
    return json.dumps(
        {
            "schema": "companion-source-refresh-1",
            **{key: str(value) for key, value in IDENTITY.items()},
            "request_id": str(UUID(int=attempt + 10)),
            "expected_generation": GOOD,
            "generation": {
                "storage_key": generation[:32],
                "generation_id": generation,
                "snapshot_sha256": "d" * 64,
                "receipt_sha256": "e" * 64,
                "captured_at": "2026-03-15T12:00:00+00:00",
            },
        }
    ).encode()


@pytest.fixture
def refresh(monkeypatch):
    files = {}
    state = SimpleNamespace(failure=None, validated=[], opened=[], publications=[], observed=[])

    def replace(source, destination):
        files[destination] = files.pop(source)

    def write(path, data):
        if path in files:
            raise FileExistsError
        files[path] = data

    # Substitute only the host module's file operations, never process-wide os functions.
    mailbox = SimpleNamespace(path=SimpleNamespace(lexists=files.__contains__), replace=replace)
    monkeypatch.setattr(host_refresh, "os", mailbox)
    monkeypatch.setattr(host_refresh, "ordinary", lambda _: None)
    monkeypatch.setattr(host_refresh, "read_bytes", lambda path, limit: files[path][:limit])
    monkeypatch.setattr(host_refresh, "write_new", write)

    def validate(generation):
        state.validated.append(generation.generation_id)
        if state.failure == "validation":
            raise FileNotFoundError("synthetic transient preparation failure")
        return generation

    def open_view(generation, _values, _day):
        state.opened.append(generation.generation_id)
        if state.failure == "opening":
            raise FileNotFoundError("synthetic transient preparation failure")
        return nullcontext(SimpleNamespace(read=lambda *_: {"result": generation.generation_id}))

    def publish(generation, *, expected_generation, expected_policy_revision):
        state.publications.append((generation.generation_id, expected_generation, expected_policy_revision))
        if state.failure == "publication":
            raise OSError("synthetic transient publication failure")
        return SimpleNamespace(cursor=9)

    sources = SimpleNamespace(
        validate_prepared=validate,
        retained=lambda key: SimpleNamespace(generation=SimpleNamespace(generation_id=key)),
        publish=publish,
    )
    monkeypatch.setattr(inventory, "SourcePublications", lambda *args, **kwargs: sources)
    monkeypatch.setattr(inventory, "PolicyService", lambda *args, **kwargs: SimpleNamespace(for_refresh=Selection))
    monkeypatch.setattr(inventory, "planning_as_of_date", DAY.isoformat)
    generations = MemoryPath("prepared")
    service = inventory.InventoryService(
        None,
        generations=generations,
        source_instance=IDENTITY["source_instance_id"],
        views=SimpleNamespace(open=open_view),
    )
    try:
        assert service.prepare_current()["generation_id"] == GOOD
        service.plan_observer = lambda selected, day: state.observed.append((selected, day))
        state.read = lambda key: service._ready_projection((key, 7, DAY), "inventory", {})
        state.host = host_refresh.HostRefresh(
            service,
            enrollment=MemoryPath("input"),
            runtime=MemoryPath("output"),
            generations=generations,
            **IDENTITY,
        )
        state.files = files
        state.input = MemoryPath("input/source-refresh.json")
        yield state
    finally:
        service.close()


@pytest.mark.parametrize(("first", "second"), list(product(FAILURES, repeat=2)))
def test_failed_host_polls_keep_last_good_reads_and_only_a_fresh_request_retries(refresh, first, second):
    """Two distinct failed preparations, then an explicit retry of the second candidate."""
    state = refresh
    assert state.host.poll() is None
    assert state.read(GOOD) == GOOD
    expected_attempts = []
    expected_publications = []
    candidates = ("b" * 64, "c" * 64, "c" * 64)
    for attempt, (failure, candidate) in enumerate(zip((first, second, None), candidates, strict=True), 1):
        state.failure = failure
        state.files[state.input] = request(attempt, candidate)
        expected_attempts.append(candidate)
        if failure in ("publication", None):
            expected_publications.append((candidate, GOOD, 7))

        receipt = state.host.poll()
        assert receipt["request_id"] == str(UUID(int=attempt + 10))
        assert receipt["generation_id"] == candidate
        assert receipt["outcome"] == ("not_confirmed" if failure else "published")
        assert receipt["cursor"] == (None if failure else "9")
        assert "synthetic transient" not in str(receipt)
        assert state.read(GOOD) == GOOD
        if failure == "validation":
            assert candidate not in state.opened
        elif failure == "opening":
            assert state.opened[-1] == candidate
            assert state.read(candidate) is None

        # Recovery of the underlying resource alone must not replay an ambiguous operation.
        state.failure = None
        warmed = state.opened.copy()
        for _ in range(2):
            assert state.host.poll() == receipt
        del state.files[state.input]
        assert state.host.poll() is None
        assert state.validated == expected_attempts
        assert state.publications == expected_publications
        assert state.opened == warmed
        assert state.opened.count(GOOD) == 1
        assert state.read(GOOD) == GOOD
        if failure:
            assert not state.observed
        else:
            assert state.observed == [(Selection(generation_id=candidate, cursor=9), DAY)]
            assert state.read(candidate) == candidate

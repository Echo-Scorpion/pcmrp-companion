"""Host requests publish prepared sources without giving clients file authority."""

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import asdict
from hashlib import sha256
from threading import Event
from uuid import uuid4

import pytest

from book_builder.service.host_refresh import HostRefresh
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_refresh import query, refresh_service  # noqa: F401
from pilot_tests.test_source_publication import generation


@pytest.fixture
def host_refresh(refresh_service, service_database, tmp_path):  # noqa: F811
    service, sources, first = refresh_service
    enrollment, runtime = tmp_path / "backend", tmp_path / "runtime"
    enrollment.mkdir()
    runtime.mkdir()
    boot = uuid4()
    owner = HostRefresh(
        service,
        enrollment=enrollment,
        runtime=runtime,
        generations=sources,
        instance_id=service_database.instance_id,
        source_instance_id=service_database.source_instance,
        boot_id=boot,
    )
    candidate = generation(sources, stock=4)
    descriptor = asdict(candidate)
    descriptor["storage_key"] = candidate.directory.name
    del descriptor["directory"]
    request = {
        "schema": "companion-source-refresh-1",
        "instance_id": str(service_database.instance_id),
        "source_instance_id": str(service_database.source_instance),
        "boot_id": str(boot),
        "request_id": str(uuid4()),
        "expected_generation": first.generation_id,
        "generation": descriptor,
    }
    path = enrollment / "source-refresh.json"
    path.write_text(json.dumps(request))
    return owner, service, path, request, candidate, runtime


def test_host_refresh_publishes_exact_request_and_reuses_durable_result(host_refresh, monkeypatch):
    owner, service, path, request, candidate, runtime = host_refresh
    before = query(service)
    result = owner.poll()
    assert result["outcome"] == "published"
    assert result["request_sha256"] == sha256(path.read_bytes()).hexdigest()
    assert result["request_id"] == request["request_id"]
    assert result["generation_id"] == candidate.generation_id
    assert result["cursor"] == "2"
    assert query(service)["result"]["items"][0]["to_make"] == 1
    assert before["result"]["items"][0]["to_make"] == 7
    assert json.loads((runtime / "source-refresh.json").read_bytes()) == result

    def unexpected(*args, **kwargs):
        pytest.fail("A completed request must not prepare or publish again")

    monkeypatch.setattr(service, "publish_refresh", unexpected)
    assert owner.poll() == result


@pytest.mark.parametrize(
    "fault",
    ["instance", "source", "boot", "request", "extra", "storage", "digest", "time", "predecessor", "duplicate"],
)
def test_invalid_host_request_cannot_change_last_good_inventory(host_refresh, fault):
    owner, service, path, original, _candidate, _runtime = host_refresh
    before = query(service)
    request = deepcopy(original)
    if fault in ("instance", "source", "boot"):
        key = {"instance": "instance_id", "source": "source_instance_id", "boot": "boot_id"}[fault]
        request[key] = str(uuid4())
    elif fault == "request":
        request["request_id"] = "0" * 32
    elif fault == "extra":
        request["path"] = "arbitrary"
    elif fault == "storage":
        request["generation"]["storage_key"] = "../outside"
    elif fault == "digest":
        request["generation"]["snapshot_sha256"] = "F" * 64
    elif fault == "time":
        request["generation"]["captured_at"] = "2026-10-20T10:00:00"
    elif fault == "predecessor":
        request["expected_generation"] = None
    encoded = json.dumps(request)
    if fault == "duplicate":
        encoded = encoded[:-1] + ', "schema": "companion-source-refresh-1"}'
    path.write_text(encoded)
    result = owner.poll()
    assert result["outcome"] == "rejected"
    assert result["request_id"] is None
    assert query(service) == before
    assert owner.poll() == result


@pytest.mark.parametrize("fault", ["predecessor", "artifact", "calculation"])
def test_failed_publication_preserves_reads_and_does_not_retry(host_refresh, monkeypatch, fault):
    owner, service, path, request, candidate, _runtime = host_refresh
    before = query(service)
    if fault == "predecessor":
        request["expected_generation"] = "a" * 64
        path.write_text(json.dumps(request))
    elif fault == "artifact":
        with (candidate.directory / "snapshot.db").open("ab") as output:
            output.write(b"damaged fixture")
    else:

        def fail(*args, **kwargs):
            raise RuntimeError("Private synthetic exception must not enter receipt")

        monkeypatch.setattr(service, "publish_refresh", fail)
    result = owner.poll()
    assert result["outcome"] == "not_confirmed"
    assert "Private" not in json.dumps(result)
    assert query(service) == before
    assert owner.poll() == result


def test_lost_commit_ack_requires_new_host_request_and_never_repeats_history(host_refresh, monkeypatch):
    owner, service, path, request, candidate, _runtime = host_refresh
    original = service.publish_refresh
    calls = []

    def lose_ack(*args, **kwargs):
        result = original(*args, **kwargs)
        calls.append(result)
        raise RuntimeError("Synthetic acknowledgement loss")

    monkeypatch.setattr(service, "publish_refresh", lose_ack)
    first = owner.poll()
    assert first["outcome"] == "not_confirmed"
    assert query(service)["generation_id"] == candidate.generation_id
    assert owner.poll() == first and len(calls) == 1
    monkeypatch.setattr(service, "publish_refresh", original)
    request["request_id"] = str(uuid4())
    path.write_text(json.dumps(request))
    recovered = owner.poll()
    assert recovered["outcome"] == "published" and recovered["cursor"] == "2"
    assert service._sources.current().cursor == 2


def test_retained_incomplete_result_prevents_any_new_publication(host_refresh, monkeypatch):
    owner, service, _path, _request, _candidate, runtime = host_refresh
    pending = runtime / "source-refresh.json.next"
    pending.write_text("retained interrupted receipt")

    def unexpected(*args, **kwargs):
        pytest.fail("Pending result must be checked before publication")

    monkeypatch.setattr(service, "publish_refresh", unexpected)
    with pytest.raises(ValueError, match="incomplete"):
        owner.poll()
    assert pending.read_text() == "retained interrupted receipt"


def test_corrupt_result_cannot_be_overwritten_or_authorize_publication(host_refresh, monkeypatch):
    owner, service, _path, _request, _candidate, runtime = host_refresh
    result = runtime / "source-refresh.json"
    result.write_text('{"unexpected":true}')
    before = query(service)
    with pytest.raises(ValueError, match="Retained"):
        owner.poll()
    assert query(service) == before and result.read_text() == '{"unexpected":true}'


@pytest.mark.parametrize(
    "change",
    [
        {"observed_at_utc": "2026-10-20T10:00:00"},
        {"outcome": "not_confirmed"},
        {"outcome": "not_confirmed", "cursor": None, "request_id": None},
        {"outcome": "rejected", "cursor": None},
    ],
)
def test_malformed_result_is_retained_without_repeating_publication(host_refresh, monkeypatch, change):
    owner, service, _path, _request, _candidate, runtime = host_refresh
    retained = owner.poll() | change
    path = runtime / "source-refresh.json"
    path.write_text(json.dumps(retained))
    encoded = path.read_bytes()

    def unexpected(*args, **kwargs):
        pytest.fail("Malformed result must not permit new publication")

    monkeypatch.setattr(service, "publish_refresh", unexpected)
    with pytest.raises(ValueError):
        owner.poll()
    assert path.read_bytes() == encoded


def test_halt_marker_permission_or_path_failure_does_not_escape_read_lifetime(tmp_path, monkeypatch, caplog):
    from book_builder.service import host_refresh

    owner = HostRefresh(
        None,
        enrollment=tmp_path,
        runtime=tmp_path,
        generations=tmp_path,
        instance_id=uuid4(),
        source_instance_id=uuid4(),
        boot_id=uuid4(),
    )

    def fail(*args):
        raise ValueError("Synthetic private path diagnostic")

    monkeypatch.setattr(owner, "poll", fail)
    monkeypatch.setattr(host_refresh, "write_new", fail)
    asyncio.run(owner.run(asyncio.Event()))
    assert "halt marker could not be saved" in caplog.text
    assert "Synthetic private" not in caplog.text


def test_one_host_refresh_keeps_reads_available_and_ignores_overlapping_poll(host_refresh, monkeypatch):
    owner, service, _path, _request, candidate, _runtime = host_refresh
    original = service.publish_refresh
    entered, release = Event(), Event()
    before = query(service)

    def held(*args, **kwargs):
        entered.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(service, "publish_refresh", held)
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(owner.poll)
        assert entered.wait(10)
        try:
            assert query(service) == before and owner.poll() is None
        finally:
            release.set()
        assert pending.result()["outcome"] == "published"
    assert query(service)["generation_id"] == candidate.generation_id


def test_absent_request_is_idle_and_linked_request_is_not_admitted(host_refresh):
    owner, service, path, _request, _candidate, _runtime = host_refresh
    before = query(service)
    retained = path.with_name("retained.json")
    path.rename(retained)
    assert owner.poll() is None
    path.hardlink_to(retained)
    with pytest.raises(ValueError, match="ordinary"):
        owner.poll()
    assert query(service) == before

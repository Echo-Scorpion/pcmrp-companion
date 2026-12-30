"""A scheduler observation may verify the active generation without republishing it."""

import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from book_builder.service.source_check import UNVERIFIED, read_source_check

APP = UUID("dd17ee69-0139-490e-9e6e-a7514d57d9ca")
SOURCE = UUID("6e06b042-09c7-4e3c-ac83-ee0dc626b348")
GENERATION = "6" * 64
VERIFIED = "2026-11-20T12:00:00.1234567Z"
FAILED = "2026-11-20T12:30:00Z"
NOW = datetime(2026, 11, 20, 12, 40, tzinfo=UTC)


def observation(outcome="unchanged"):
    return {
        "schema": "companion-source-check-status-1",
        "instanceId": str(APP),
        "sourceInstanceId": str(SOURCE),
        "lastSuccess": {"generationId": GENERATION, "cursor": "7", "checkedAtUtc": VERIFIED, "outcome": outcome},
        "failedAtUtc": None,
    }


@pytest.mark.parametrize("outcome", ["published", "unchanged"])
def test_success_checks_age_independently_of_source_capture(tmp_path, outcome):
    path = tmp_path / "source-check-status.json"
    path.write_text(json.dumps(observation(outcome)), encoding="utf-8-sig")
    assert read_source_check(path, APP, SOURCE, GENERATION, "8", NOW).model_dump() == {
        "outcome": outcome,
        "checked_at": VERIFIED,
        "last_success_at": VERIFIED,
        "overdue": False,
    }
    assert read_source_check(path, APP, SOURCE, GENERATION, "9", NOW.replace(hour=14)).overdue
    assert read_source_check(path, APP, SOURCE, GENERATION, "6", NOW) == UNVERIFIED
    assert read_source_check(path, APP, SOURCE, "7" * 64, "8", NOW) == UNVERIFIED
    assert read_source_check(path, SOURCE, SOURCE, GENERATION, "8", NOW) == UNVERIFIED
    assert read_source_check(path, APP, APP, GENERATION, "8", NOW) == UNVERIFIED


@pytest.mark.parametrize("outcome", ["published", "unchanged"])
def test_success_is_overdue_only_after_one_hour(tmp_path, outcome):
    path = tmp_path / "source-check-status.json"
    path.write_text(json.dumps(observation(outcome)), encoding="utf-8")
    deadline = datetime.fromisoformat(VERIFIED) + timedelta(hours=1)
    assert not read_source_check(path, APP, SOURCE, GENERATION, "7", deadline).overdue
    assert read_source_check(path, APP, SOURCE, GENERATION, "7", deadline + timedelta(microseconds=1)).overdue


def test_new_failure_retains_previous_verified_time_and_recovery_supersedes_failure(tmp_path):
    path = tmp_path / "source-check-status.json"
    obs = observation() | {"failedAtUtc": FAILED}
    path.write_text(json.dumps(obs))
    failed = read_source_check(path, APP, SOURCE, GENERATION, "7", NOW)
    assert (failed.outcome, failed.checked_at, failed.last_success_at) == ("failed", FAILED, VERIFIED)
    assert read_source_check(path, APP, SOURCE, "7" * 64, "8", NOW).last_success_at is None
    obs["lastSuccess"]["checkedAtUtc"] = "2026-11-20T12:35:00Z"
    path.write_text(json.dumps(obs))
    assert read_source_check(path, APP, SOURCE, GENERATION, "7", NOW).outcome == "unchanged"
    path.write_text(json.dumps(obs | {"lastSuccess": None}))
    assert read_source_check(path, APP, SOURCE, GENERATION, "7", NOW).outcome == "failed"


def test_missing_malformed_or_future_observation_never_claims_success(tmp_path):
    path = tmp_path / "source-check-status.json"

    def read():
        return read_source_check(path, APP, SOURCE, GENERATION, "7", NOW)

    assert read() == UNVERIFIED
    for data in (
        b"not json",
        json.dumps(observation() | {"failedAtUtc": "2026-11-31T12:00:00Z"}).encode(),
        json.dumps(observation() | {"failedAtUtc": "2026-11-21T12:00:00Z"}).encode(),
        json.dumps(observation() | {"extra": "private diagnostic"}).encode(),
        b" " * 4097,
    ):
        path.write_bytes(data)
        assert read() == UNVERIFIED

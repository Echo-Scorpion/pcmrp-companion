"""Read the scheduler's operator-visible observation for the selected source generation."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field

from book_builder.pilot.enrollment_files import read_bytes

from .api_contract import Cursor, Digest
from .policy_values import Model


def _utc_timestamp(value: str) -> str:
    datetime.fromisoformat(value)
    return value


UtcTimestamp = Annotated[
    str, Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$"), AfterValidator(_utc_timestamp)
]
CHECK_OVERDUE = timedelta(hours=1)


class _Success(Model):
    generationId: Digest
    cursor: Cursor
    checkedAtUtc: UtcTimestamp
    outcome: Literal["published", "unchanged"]


class SourceObservation(Model):
    schema_name: Literal["companion-source-check-status-1"] = Field(alias="schema")
    instanceId: UUID
    sourceInstanceId: UUID
    lastSuccess: _Success | None
    failedAtUtc: UtcTimestamp | None


class SourceCheck(Model):
    outcome: Literal["published", "unchanged", "failed", "unverified"]
    checked_at: UtcTimestamp | None
    last_success_at: UtcTimestamp | None
    overdue: bool


UNVERIFIED = SourceCheck(outcome="unverified", checked_at=None, last_success_at=None, overdue=False)


def read_source_check(
    path: Path | None, instance: UUID, source: UUID, generation: str, cursor: str, now: datetime | None = None
) -> SourceCheck:
    if path is None:
        return UNVERIFIED
    try:
        observation = SourceObservation.model_validate_json(read_bytes(path, 4096).decode("utf-8-sig"))
    except (OSError, ValueError):
        return UNVERIFIED
    if observation.instanceId != instance or observation.sourceInstanceId != source:
        return UNVERIFIED
    now = now or datetime.now(UTC)
    success = observation.lastSuccess
    verified = datetime.fromisoformat(success.checkedAtUtc) if success else None
    failed = datetime.fromisoformat(observation.failedAtUtc) if observation.failedAtUtc else None
    if (verified and verified > now) or (failed and failed > now):
        return UNVERIFIED
    matches = success is not None and success.generationId == generation and int(success.cursor) <= int(cursor)
    last_success_at = success.checkedAtUtc if matches else None
    overdue = bool(matches and verified and now - verified > CHECK_OVERDUE)
    if failed and (verified is None or failed >= verified):
        return SourceCheck(
            outcome="failed", checked_at=observation.failedAtUtc, last_success_at=last_success_at, overdue=overdue
        )
    if not matches:
        return UNVERIFIED
    return SourceCheck(
        outcome=success.outcome, checked_at=last_success_at, last_success_at=last_success_at, overdue=overdue
    )

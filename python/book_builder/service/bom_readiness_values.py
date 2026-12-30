"""Read-only dated structure and saved component dependency projections."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Digest
from .bom_values import ComponentRequest, EngineeringBomLine
from .policy_values import Model, PartNumber


class ReadBomBuildDate(Model):
    action: Literal["build_date"]
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    as_of: date


class DatedBomLine(EngineeringBomLine):
    description: str
    unit: str
    effect: Literal["included", "upcoming", "expired", "unknown"]


class DatedBomVersion(Model):
    revision: int
    revision_label: str
    status: Literal["source", "preliminary", "submitted", "approved", "verified", "retired"]
    effective_date: date | None
    serial_scope: str
    source_changed: bool
    lines: tuple[DatedBomLine, ...]


class BomBuildDate(ReadBomBuildDate):
    effective: Literal["captured", "approval", "unresolved", "none"]
    captured: DatedBomVersion | None
    approval: DatedBomVersion | None
    pending: DatedBomVersion | None
    warnings: tuple[
        Literal[
            "pending_due",
            "source_changed",
            "serial_scope",
            "approval_overlap",
            "unknown_dates",
            "retired",
            "prior_approval",
        ],
        ...,
    ]


class TraceBomComponents(Model):
    action: Literal["component_blockers"]
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    source_fingerprint: Digest
    expected_revision: Annotated[int, Field(ge=1, le=2147483646)]


class BomBlockerPath(Model):
    line_ids: tuple[str, ...]
    positions: tuple[int, ...]
    numbers: tuple[PartNumber, ...]


class BomComponentBlocker(Model):
    part_number: PartNumber
    request: ComponentRequest
    stage: Literal["preliminary", "submitted", "approved", "capture", "changed"]
    next_step: Literal["finish", "submit", "review", "release", "capture", "check", "dependencies"]
    paths: tuple[BomBlockerPath, ...]


class BomComponentTrace(TraceBomComponents):
    complete: bool
    rows: tuple[BomComponentBlocker, ...]

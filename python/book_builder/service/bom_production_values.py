"""Public review facts. Raw document paths, PDFs and unrelated private content never leave the service."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest
from .bom_occurrence_values import ScopedInstruction
from .policy_values import Model, PartNumber


class ReadProductionReview(Model):
    action: Literal["production_review"]
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256, pattern=r"^[^\x00]*$")]
    source_fingerprint: Digest
    revision: Annotated[int, Field(ge=0, le=2147483646)]
    effective_date: date
    serial_scope: Annotated[str, Field(max_length=256, pattern=r"^[^\x00]*$")] = ""
    offset: Annotated[int, Field(ge=0, le=1000000)] = 0
    preparation_id: Annotated[str, Field(pattern=r"^[a-fA-F0-9]{32}$")] | None = None
    release_id: Annotated[str, Field(pattern=r"^WO-[0-9A-F]{16}$")] | None = None

    @model_validator(mode="after")
    def single_lookup(self):
        if self.preparation_id and self.release_id:
            raise ValueError("Choose a preparation or a released job")
        return self


class PacketLine(Model):
    part_number: str
    item_number: str
    reference: str
    quantity: float
    unit: str


class PacketDifference(Model):
    change: Literal["added", "removed", "changed", "review"]
    fields: tuple[str, ...]
    reason: str
    before: PacketLine | None
    after: PacketLine | None


class ProductionMatch(Model):
    kind: Literal["book", "individual", "dispatch"]
    stage: Literal["prepared", "generated", "released"]
    preparation_id: str | None
    generated_ids: tuple[str, ...]
    release_id: str | None
    release_reference: str | None
    released_on: str | None
    closed_on: str | None
    generation_id: str
    prepared_for: str
    recorded_at: str
    packet: int | None
    roots: tuple[str, ...]
    path: tuple[str, ...]
    positions: tuple[int, ...]
    sales_order: str
    need_by: str | None
    captured_revision: str | None
    overlap: Literal["possible", "uncertain", "earlier"]
    evidence: tuple[str, ...]
    changes: tuple[PacketDifference, ...]
    operation_links: tuple[ScopedInstruction, ...] = ()


class ProductionReview(Model):
    action: Literal["production_review"]
    correction: str
    effective_date: str
    release_records_available: bool
    scanned: int
    dispatch_scanned: int = 0
    unreadable: int
    next_offset: int | None
    rows: tuple[ProductionMatch, ...]

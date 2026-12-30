"""A bounded, read-only export of independently identified receipt and issue records."""

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Identity, Model, PartNumber


def _positive(value):
    if Decimal(value) <= 0:
        raise ValueError("A posted quantity must be positive")
    return value


def _exact(value):
    if value.strip() != value:
        raise ValueError("Trace keys must not contain leading or trailing whitespace")
    return value


TraceKey = Annotated[Identity, AfterValidator(_exact)]
TraceQuantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$"), AfterValidator(_positive)]


class TracedReceipt(Model):
    receipt_id: TraceKey
    receiver: TraceKey
    po_number: TraceKey
    item_number: TraceKey
    part_number: PartNumber
    lot: TraceKey
    quantity: TraceQuantity
    unit: TraceKey
    state: Literal["accepted", "held", "reversed", "rejected"]


class TracedIssue(Model):
    issue_id: TraceKey
    receipt_id: TraceKey | None
    job: TraceKey
    parent: PartNumber
    part_number: PartNumber
    lot: TraceKey | None
    quantity: TraceQuantity
    unit: TraceKey
    state: Literal["issued", "reversed"]


class LotExport(Model):
    generation_id: Digest
    part_number: PartNumber
    source_reference: TraceKey
    receipts: Annotated[tuple[TracedReceipt, ...], Field(max_length=250)]
    issues: Annotated[tuple[TracedIssue, ...], Field(max_length=500)]

    @model_validator(mode="after")
    def one_part(self):
        if any(row.part_number != self.part_number for row in (*self.receipts, *self.issues)):
            raise ValueError("Trace export mixed different parts")
        return self


class LotTraceQuery(Model):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    part_number: PartNumber
    lot: TraceKey


class UnconfirmedIssue(Model):
    issue_id: TraceKey
    reason: Literal[
        "duplicate_identity",
        "receipt_missing",
        "receipt_not_accepted",
        "lot_mismatch",
        "unit_mismatch",
        "issue_reversed",
        "excess_quantity",
    ]


class LotTrace(Model):
    source_reference: TraceKey
    receipts: Annotated[tuple[TracedReceipt, ...], Field(max_length=250)]
    confirmed: Annotated[tuple[TracedIssue, ...], Field(max_length=500)]
    gaps: Annotated[tuple[UnconfirmedIssue, ...], Field(max_length=500)]


class LotTraceResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    part_number: PartNumber
    lot: TraceKey
    trace: LotTrace | None

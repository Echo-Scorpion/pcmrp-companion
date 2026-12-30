"""Signed, capture-bound count observations. No inventory posting command exists here."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Model, PartNumber

Area = Annotated[str, Field(pattern=r"^(STORES|AREA([2-9]|1[0-9]|20))$")]
Reason = Literal["unexpected_balance", "possible_transfer", "possible_receipt", "possible_issue"]
CountQuantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$")]


class CountReviewQuery(Model):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    part_number: PartNumber


class RecountCommand(CountReviewQuery):
    operation: Literal["request", "observe"]
    area: Area
    reason: Reason | None = None
    case_id: Revision | None = None
    quantity: CountQuantity | None = None
    expected_balance: Annotated[str, Field(max_length=64)] | None = None

    @model_validator(mode="after")
    def only_relevant_fields(self):
        opening = self.operation == "request"
        if (self.reason is not None) != opening or any(
            (item is None) != opening for item in (self.case_id, self.quantity, self.expected_balance)
        ):
            raise ValueError("A count must identify either a concern or a specific observation")
        return self


class RecountResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    case_id: Revision
    command_id: str
    status: Literal["requested", "observed"]


class CaptureMovement(Model):
    generation_id: Digest
    captured_at: str
    field: Literal["onhand", "area2qty", "onorder"]
    change: str


class ReceiptComparison(Model):
    po_number: str
    item_number: str
    unit: str
    change: str


class CountObservation(Model):
    recorded_at: datetime
    generation_id: Digest
    policy_revision: Revision
    balance: str
    quantity: CountQuantity
    variance: str


class CountCase(Model):
    case_id: Revision
    requested_at: datetime
    mine: bool
    area: Area
    reason: Reason
    generation_id: Digest
    policy_revision: Revision
    opening_balance: str
    current_balance: str | None
    changed: bool
    movements: Annotated[tuple[CaptureMovement, ...], Field(max_length=20)]
    more_movements: bool
    receipts: Annotated[tuple[ReceiptComparison, ...], Field(max_length=20)]
    receipts_complete: bool | None
    observation: CountObservation | None


class CountReviews(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    part_number: PartNumber
    areas: dict[str, str]
    cases: Annotated[tuple[CountCase, ...], Field(max_length=20)]
    more_cases: bool


RECOUNT_ROUTES = (
    ("/inventory/count-reviews", "readCountReviews", CountReviewQuery, CountReviews),
    ("/inventory/recount", "recordRecount", RecountCommand, RecountResult),
)

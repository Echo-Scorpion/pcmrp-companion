"""Evidence kept with a signed Receiver. No review is a stock or accounting command."""

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import Field

from .api_contract import Revision
from .policy_values import Model
from .quote_values import Price, Quantity, QuoteText, Unit

INSPECTION_AREAS = {"accept_receipt": "Stores", "reject_receipt": "Return", "correct_receipt": "Hold"}
COUNT_HISTORY_LIMIT = 25


class _ReceiverReference(Model):
    receiver_number: Annotated[str, Field(pattern=r"^[0-9]{6}$")]
    posted_revision: Revision


class LotDecision(_ReceiverReference):
    kind: Literal["inspection"]
    lot: QuoteText
    plan: QuoteText
    authorized: Literal[True]
    lot_quantity: Quantity
    sample_quantity: Quantity
    result: QuoteText
    release_quantity: Price
    return_quantity: Price
    undecided_quantity: Price


class LotBalance(Model):
    revision: Revision
    lot: QuoteText
    release_quantity: Price
    return_quantity: Price
    undecided_quantity: Price


class CountReview(_ReceiverReference):
    kind: Literal["count_review"]
    counted_quantity: Price
    reason: QuoteText


class OtherPurchaseMovement(_ReceiverReference):
    order_id: Revision
    po_number: Annotated[str, Field(pattern=r"^[0-9]{6}$")]
    operation: Literal["receive_po", "accept_receipt", "reject_receipt", "correct_receipt"]
    area: Literal["Stores", "Hold", "Return"]
    received_date: date
    stock_quantity: Quantity
    stock_unit: Unit
    debit_number: Annotated[str, Field(pattern=r"^[0-9]{6}$")] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    confidence: Literal["later_posting", "check_sequence", "check_unit"]


class CountHistory(Model):
    movements: Annotated[tuple[OtherPurchaseMovement, ...], Field(max_length=COUNT_HISTORY_LIMIT)]
    limited: bool


class ReturnPickup(_ReceiverReference):
    kind: Literal["pickup"]
    carrier: QuoteText
    reference: QuoteText
    stock_quantity: Quantity
    picked_up_on: date


class DebitOwner(_ReceiverReference):
    kind: Literal["assignment"]
    owner: QuoteText
    due_date: date


class LabelBox(Model):
    area: Literal["Stores", "Hold"]
    quantity: Quantity


class ReceiptLabelSet(_ReceiverReference):
    kind: Literal["labels"]
    recounted: bool
    boxes: Annotated[tuple[LabelBox, ...], Field(min_length=1, max_length=250)]


ReceiptReview = Annotated[
    LotDecision | CountReview | ReturnPickup | DebitOwner | ReceiptLabelSet, Field(discriminator="kind")
]


class ReceiptReviewRecord(Model):
    review: ReceiptReview
    revision: Revision
    actor: str
    recorded_at: datetime
    recorded_quantity: Price | None = Field(default=None, exclude_if=lambda value: value is None)
    related_revisions: tuple[Revision, ...] = Field(default=(), exclude_if=lambda value: not value)
    other_orders: CountHistory | None = Field(default=None, exclude_if=lambda value: value is None)

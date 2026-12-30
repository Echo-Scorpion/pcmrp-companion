"""Typed boundaries for quote awards, approvals and buyer records."""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Model, PartNumber
from .purchase_catalog import CatalogReference
from .purchase_operations import RECEIVING, TRANSFER_NUMBER, Operation, ReceiptOperation
from .purchase_review_values import PurchasePlanningReview, ReviewKind
from .quote_values import Charge, Price, Quantity, QuoteRecommendation, QuoteReply, QuoteText, Unit, _printable
from .receipt_review_values import LotBalance, ReceiptReview, ReceiptReviewRecord
from .source_check import SourceCheck, UtcTimestamp

PurchaseErrorCode = Literal[
    "approval_route_changed",
    "approval_route_expired",
    "approval_separation",
    "above_approval_limit",
    "approval_currency",
    "approval_total_unknown",
    "below_supplier_minimum",
    "blanket_closed",
    "blanket_expired",
    "blanket_limit",
    "change_reason_required",
    "changed_command",
    "changed_supplier",
    "credit_resolved",
    "duplicate_response",
    "invalid_response_quantity",
    "changed_allocation",
    "delivery_unavailable",
    "duplicate_blanket",
    "duplicate_receipt",
    "excess_replacement",
    "expired_quote",
    "incomplete_blanket",
    "incomplete_order",
    "invalid_amendment",
    "invalid_confirmation",
    "unchanged_confirmation",
    "invalid_split_quantity",
    "split_promise_required",
    "invalid_correction",
    "invalid_inspection",
    "inspection_decision",
    "invalid_receipt_review",
    "label_recount",
    "invalid_label_set",
    "invalid_pickup",
    "invoice_receivers",
    "invalid_native_reason",
    "invalid_native_unit",
    "invalid_order_description",
    "invalid_order_part",
    "invalid_order_quantity",
    "invalid_order_reference",
    "invalid_order_supplier",
    "invalid_order_transition",
    "invalid_order_unit",
    "invalid_packing_slip",
    "invalid_payment_terms",
    "invalid_receipt",
    "invalid_receipt_unit",
    "invalid_related_document",
    "invalid_replacement_delivery",
    "invalid_return",
    "invalid_ship_to",
    "invalid_supplier_instructions",
    "manual_supplier",
    "mixed_currency",
    "not_found",
    "outside_blanket",
    "over_receipt",
    "pending_inspection",
    "pending_releases",
    "planning_changed",
    "planning_unmatched",
    "schedule_review",
    "quote_already_ordered",
    "received_freight",
    "replacement_active",
    "replacement_agreed",
    "replacement_already_linked",
    "replacement_on_hold",
    "review_freight",
    "shipment_freight_changed",
    "unverified_freight",
    "source_unverified",
    "stale_order",
    "stale_quote",
    "supplier_unavailable",
    "supplier_units",
    "unsupported_lot_charge",
    "unsupported_order_currency",
    "unsupported_payment_terms",
    "use_blanket_release",
    "whole_packs_required",
]


class PurchaseConflict(Exception):
    """A short, client-recognized reason to refresh, correct or re-review a proposal."""

    def __init__(self, code: PurchaseErrorCode):
        super().__init__(code)


Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=256), AfterValidator(_printable)]
OrderStatus = Literal[
    "draft",
    "submitted",
    "approved",
    "cancelled",
    "open",
    "partial",
    "received",
    "sending",
    "uncertain",
    "blanket",
    "closed_blanket",
]
PurchaseAction = Literal[
    "route_approval",
    "withdraw_approval_route",
    "submit",
    "return",
    "approve",
    "revise",
    "cancel",
    "request_cancel",
    "close_blanket",
    "reopen_blanket",
    "replace",
    "redraft_replacement",
    "resolve_credit",
    "link_replacement",
    "acknowledge",
    "accept_schedule",
    "withdraw_schedule",
    "compare_freight",
    "reconcile_freight",
    "review_receipt",
    "approve_issue",
    "issue",
    "verify",
    ReceiptOperation,
]


class OrderLineSelection(Model):
    request_id: Revision
    part_number: PartNumber
    reply_revision: Revision
    purchase_quantity: Quantity | None = None
    expected_date: date | None = None
    purchase_unit: Unit | None = None


class OrderHeader(Model):
    supplier_id: QuoteText
    blanket: bool = Field(default=False, exclude_if=lambda value: not value)
    terms: Text = ""
    ship_to: Text = ""
    reference: Text = ""
    related_document: Annotated[QuoteText, Field(max_length=21)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    freight_override: Charge | None = Field(default=None, exclude_if=lambda value: value is None)
    notes: Text = ""
    delivery_date: date | None = None


class QuoteSplitAward(Model):
    """Two stock allocations for one part. Purchase quantities come from the supplier terms."""

    first_quantity: Quantity
    second_quantity: Quantity
    second_supplier_id: QuoteText
    second_request_id: Revision
    second_reply_revision: Revision
    second_freight: Charge


class QuoteAllocation(Model):
    allocation_id: UUID
    stock_share: Quantity


class SavePurchaseDraft(OrderHeader):
    expected_context: ServiceContext
    order_id: Revision | None = None
    expected_revision: Revision | None = None
    copy_of: Revision | None = None
    release_of: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    expected_blanket_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    lines: Annotated[tuple[OrderLineSelection, ...], Field(min_length=1, max_length=25)]
    split_award: QuoteSplitAward | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def identity(self):
        if (self.order_id is None) != (self.expected_revision is None):
            raise ValueError("Existing orders require their last visible revision")
        if (self.release_of is None) != (self.expected_blanket_revision is None):
            raise ValueError("Select an approved agreement revision")
        if self.release_of and (self.order_id or self.copy_of or self.blanket):
            raise ValueError("Only a new purchase order may select its agreement")
        if self.copy_of is not None and self.order_id is not None:
            raise ValueError("Only a new order can copy a previous one")
        if len({item.part_number for item in self.lines}) != len(self.lines):
            raise ValueError("A component must have a single selected reply on this order")
        if self.split_award and (
            self.order_id
            or self.copy_of
            or self.release_of
            or self.blanket
            or self.supplier_id.casefold() == self.split_award.second_supplier_id.casefold()
            or self.freight_override is None
            or len(self.lines) != 1
            or self.lines[0].purchase_quantity
            or self.lines[0].purchase_unit
        ):
            raise ValueError("Split one new draft between distinct suppliers and review both freight charges")
        return self


class ReceiptInput(Model):
    line_id: UUID
    stock_quantity: Quantity
    packing_slip: QuoteText
    received_date: date
    receiver_number: QuoteText | None = None
    area: Literal["Stores", "Hold", "Return"] = "Stores"


class CreditResolution(Model):
    resolution: Literal["credit_received", "replacement_agreement"]
    reference: QuoteText


class SupplierResponse(CreditResolution):
    stock_quantity: Quantity
    revision: Revision
    actor: str
    recorded_at: datetime


class ReplacementAllocation(Model):
    reference: QuoteText
    stock_quantity: Quantity
    expected_unassigned: Quantity


class AllocatedPortion(Model):
    allocation_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    order_id: Revision
    po_number: QuoteText
    debit_number: QuoteText
    reference: QuoteText
    stock_quantity: Quantity


class ReplacementDelivery(Model):
    po_number: Annotated[str, Field(pattern=r"^[0-9]{6}$")]
    receiver_number: Annotated[str, Field(pattern=r"^[0-9]{6}$")]
    packing_slip: QuoteText


class LinePromise(Model):
    line_id: UUID
    promised_date: date


class SplitPromise(LinePromise):
    """One dated portion of a supplier commitment, in the issued line's stock unit."""

    stock_quantity: Quantity


class SupplierConfirmation(Model):
    """Evidence against a single issue. Does not change the requested schedule or add supply."""

    reference: QuoteText
    acknowledged_on: date
    promised_date: date | None = None
    tracking: Text = ""
    lines: Annotated[tuple[LinePromise, ...], Field(max_length=25)] = ()
    # An omitted key preserves existing command digests. Only a client that
    # understands split promises can explicitly send [] to clear the last one.
    split_promises: Annotated[tuple[SplitPromise, ...], Field(max_length=250)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    def check(self, order):
        if order.status not in {"open", "partial"} or not order.issued_revision:
            raise PurchaseConflict("invalid_order_transition")
        if order.confirmation and order.confirmation.split_promises and self.split_promises is None:
            raise PurchaseConflict("split_promise_required")
        order_lines = {line.line_id for line in order.document.lines}
        overrides = {line.line_id for line in self.lines}
        splits = self.split_promises or ()
        if (
            self.acknowledged_on > date.today()
            or (self.promised_date and self.promised_date < self.acknowledged_on)
            or len(overrides) != len(self.lines)
            or any(
                line.line_id not in order_lines or line.promised_date < self.acknowledged_on
                for line in (*self.lines, *splits)
            )
        ):
            raise PurchaseConflict("invalid_confirmation")
        if splits:
            self._check_splits(order.balances, overrides)
        if order.confirmation and not order.split_review_lines and self._evidence() == order.confirmation._evidence():
            raise PurchaseConflict("unchanged_confirmation")

    def _evidence(self):
        # Preserve the submitted values in the journal. Compare meaning only
        # after checking the uniqueness of line overrides and delivery dates.
        return (
            self.reference,
            self.acknowledged_on,
            self.promised_date,
            self.tracking,
            {(line.line_id, line.promised_date) for line in self.lines},
            {(p.line_id, p.promised_date, Decimal(p.stock_quantity)) for p in self.split_promises or ()},
        )

    def _check_splits(self, balances, overrides):
        # These balances belong to the expected revision under the write lock.
        # A receipt reduces open stock without identifying a specific promise.
        available = {balance.line_id: Decimal(balance.open_quantity) for balance in balances}
        schedules: dict[UUID, dict[date, Decimal]] = {}
        for portion in self.split_promises or ():
            schedule = schedules.setdefault(portion.line_id, {})
            if portion.line_id in overrides or portion.promised_date in schedule:
                raise PurchaseConflict("invalid_confirmation")
            schedule[portion.promised_date] = Decimal(portion.stock_quantity)
        for line_id, schedule in schedules.items():
            if len(schedule) < 2:
                raise PurchaseConflict("invalid_confirmation")
            if sum(schedule.values()) != available.get(line_id):
                raise PurchaseConflict("invalid_split_quantity")


class FreightInvoice(Model):
    """One supplier reference on this PO. No accounting or stock operation."""

    reference: Annotated[QuoteText, Field(max_length=80)]
    amount: Charge
    receivers: Annotated[tuple[Annotated[str, Field(pattern=r"^[0-9]{6}$")], ...], Field(min_length=1, max_length=250)]
    supersedes: Revision | None = Field(default=None, exclude_if=lambda value: value is None)


class FreightComparison(FreightInvoice):
    assigned: Charge
    difference: str
    revision: Revision


class AdditionalFreight(Model):
    amount: Charge
    reviewed_shipment_total: Charge


class ApprovalSelection(Model):
    key: Digest
    through: date


class ApprovalPerson(Model):
    key: Digest
    name: str


class ApprovalChoices(Model):
    today: date
    unavailable: Literal["segregation", "authority", "none"] | None
    people: tuple[ApprovalPerson, ...]


class ApprovalAssignment(Model):
    revision: Revision
    requested_by: str
    substitute: str
    through: date


class ApprovalRoute(ApprovalAssignment):
    expired: bool
    assigned_to_me: bool


class PurchaseCommand(Model):
    substitute: ApprovalSelection | None = Field(default=None, exclude_if=lambda value: value is None)
    acting_for: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    planning_token: Digest | None = Field(default=None, exclude_if=lambda value: value is None)
    expected_context: ServiceContext
    order_id: Revision
    expected_revision: Revision
    action: PurchaseAction
    reason: Text = ""
    receipt: ReceiptInput | None = None
    slip_quantity: Price | None = Field(default=None, exclude_if=lambda value: value is None)
    inspection_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    receipt_review: ReceiptReview | None = Field(default=None, exclude_if=lambda value: value is None)
    extra_freight: Annotated[AdditionalFreight | None, Field(exclude_if=lambda value: value is None)] = None
    invoice: Annotated[FreightInvoice | None, Field(exclude_if=lambda value: value is None)] = None
    debit_number: QuoteText | None = None
    credit: CreditResolution | None = None
    response_quantity: Quantity | None = Field(default=None, exclude_if=lambda value: value is None)
    allocation: ReplacementAllocation | None = Field(default=None, exclude_if=lambda value: value is None)
    replacement_delivery: ReplacementDelivery | None = Field(default=None, exclude_if=lambda value: value is None)
    confirmation: SupplierConfirmation | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_action(self):
        if (self.action == "review_receipt") != (self.receipt_review is not None):
            raise ValueError("Select one Receiver record to review")
        if self.inspection_revision and self.action not in {"accept_receipt", "reject_receipt"}:
            raise ValueError("Only a release or return may draw on an inspection decision")
        if self.slip_quantity is not None and self.action != "receive_po":
            raise ValueError("Only the arrival records the supplier's stated count")
        if (self.action == "route_approval") != (self.substitute is not None):
            raise ValueError("Choose one qualified substitute for this decision")
        if self.action in {"route_approval", "withdraw_approval_route"} and not self.reason:
            raise ValueError("Record the reason for the route change")
        if self.acting_for and self.action not in {"approve", "approve_issue", "return"}:
            raise ValueError("Temporary approval applies only to a pending decision")
        if self.action == "accept_schedule" and not self.planning_token:
            raise ValueError("Check the supplier schedule before accepting it")
        if self.planning_token and self.action not in {
            "accept_schedule",
            "approve",
            "approve_issue",
            "issue",
            "request_cancel",
        }:
            raise ValueError("A planning review must match the order decision")
        if self.action == "withdraw_schedule" and not self.reason:
            raise ValueError("Explain why the accepted dates are withdrawn")
        if (self.action == "compare_freight") != (self.invoice is not None):
            raise ValueError("Select the supplier invoice and its receivers")
        if self.invoice and self.invoice.supersedes and not self.reason:
            raise ValueError("Explain this corrected invoice comparison")
        if self.extra_freight and (
            self.action != "receive_po" or not self.reason or Decimal(self.extra_freight.amount) <= 0
        ):
            raise ValueError("An additional delivery fee requires a positive charge, a receipt and a reason")
        if (self.action == "acknowledge") != (self.confirmation is not None):
            raise ValueError("A supplier confirmation must have an acknowledgment and reference")
        follow_up = self.action in {"resolve_credit", "replace", "redraft_replacement", "link_replacement"}
        if follow_up != (self.debit_number is not None):
            raise ValueError("Select a returned shipment")
        if (self.action == "link_replacement") != (self.replacement_delivery is not None):
            raise ValueError("Link an existing receiver for a no-charge replacement")
        if (self.action == "resolve_credit") != (self.credit is not None):
            raise ValueError("Resolving a supplier credit requires a reference")
        if self.response_quantity and not self.credit:
            raise ValueError("Specify the supplier response for this portion")
        if self.allocation and not self.replacement_delivery:
            raise ValueError("Allocate only from a verified replacement delivery")
        receipt_action = self.action in RECEIVING
        if receipt_action != (self.receipt is not None):
            raise ValueError("Receipt fields only apply to a receiving operation")
        if (
            self.action
            in {
                "return",
                "cancel",
                "request_cancel",
                "reject_receipt",
                "correct_receipt",
                "close_blanket",
                "reopen_blanket",
            }
            and not self.reason
        ):
            raise ValueError("Explain this return, rejection or correction")
        return self


class PurchaseOrderLine(Model):
    split_award: QuoteAllocation | None = Field(default=None, exclude_if=lambda value: value is None)
    catalog: CatalogReference | None = Field(default=None, exclude_if=lambda value: value is None)
    recommendation: QuoteRecommendation | None = None
    line_id: UUID
    request_id: Revision
    part_number: PartNumber
    description: str
    stock_unit: Unit
    requested_quantity: Quantity
    purchase_unit: Unit
    purchase_quantity: Quantity
    units_per_purchase: Quantity
    stock_quantity: Quantity
    expected_date: date | None
    offer: QuoteReply
    amount: str


class ReturnedLine(Model):
    # Server-only provenance. A paid replacement is never itself a share of the original demand.
    source_allocation_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    po_number: QuoteText
    receiver_number: QuoteText
    debit_number: QuoteText
    line_id: UUID
    part_number: PartNumber
    stock_quantity: Quantity
    stock_unit: Unit


class PurchaseDocument(OrderHeader):
    release_of: Revision | None = None
    release_revision: Revision | None = None
    freight: Charge | None = None
    freight_review: bool = False
    lot_charge: Charge | None = None
    tax: str | None = None
    delivered_total: str | None = None
    replacement_for: ReturnedLine | None = None
    change: Literal["issue_po", "amend_po", "cancel_po"] = "issue_po"
    change_reason: Text = ""
    copy_of: Revision | None
    supplier_name: QuoteText
    currency: str
    total: str
    lines: Annotated[tuple[PurchaseOrderLine, ...], Field(min_length=1, max_length=25)]


class PurchaseHistoryEntry(Model):
    assignment: ApprovalAssignment | None = Field(default=None, exclude_if=lambda value: value is None)
    invoice: FreightComparison | None = Field(default=None, exclude_if=lambda value: value is None)
    confirmation: SupplierConfirmation | None = None
    revision: Revision
    action: str
    status: OrderStatus
    reason: str
    actor: str
    recorded_at: datetime


class ReceiptOrderAmounts(Model):
    """Whole PO values at receipt, never spread across partial deliveries."""

    total: str
    related_document: str | None = None
    freight: str | None = None
    freight_override: str | None = None
    freight_review: bool | None = None
    lot_charge: str | None = None
    tax: str | None = None
    delivered_total: str | None = None


class ReceiptTerms(Model):
    """The quoted price and pack basis recorded at the original physical receipt."""

    issued_revision: Revision
    supplier_id: QuoteText
    supplier_name: QuoteText
    part_number: PartNumber
    description: str
    stock_unit: Unit
    purchase_unit: Unit
    units_per_purchase: Quantity
    price: Price
    currency: str
    price_basis: Literal["unit", "pack"]
    reference: QuoteText | None
    expected_date: date | None
    discount_percent: str | None = None
    tax_percent: str | None = None
    order_at_receipt: ReceiptOrderAmounts | None = None


class LinkedReplacement(ReplacementDelivery):
    allocation_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    agreement_reference: QuoteText | None = Field(default=None, exclude_if=lambda value: value is None)
    accepted_quantity: Quantity | None = Field(default=None, exclude_if=lambda value: value is None)
    allocations: tuple[AllocatedPortion, ...] = Field(default=(), exclude_if=lambda value: not value)
    order_id: Revision
    posted_revision: Revision
    stock_quantity: Quantity
    received_date: date
    linked_by: str
    linked_at: datetime


def _unanswered(values):
    if values["operation"] != "reject_receipt" or not values["debit_number"]:
        return None
    if values["credit"]:
        return "0"
    replied = sum(Decimal(item.stock_quantity) for item in values["responses"])
    return format((Decimal(values["stock_quantity"]) - replied).normalize(), "f")


def _replacement_open(values):
    # Older whole-debit agreements have no explicit response quantity.
    agreed = sum(
        Decimal(item.stock_quantity) for item in values["responses"] if item.resolution == "replacement_agreement"
    )
    if values["credit"] and values["credit"].resolution == "replacement_agreement":
        agreed = Decimal(values["stock_quantity"])
    if not agreed:
        return None
    delivered = sum(Decimal(link.stock_quantity) for link in values["replacement_deliveries"])
    return format((agreed - delivered).normalize(), "f")


class ReceiptEntry(ReceiptInput):
    inspection_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    slip_quantity: Price | None = Field(default=None, exclude_if=lambda value: value is None)
    transfer_number: str | None = Field(default=None, pattern=TRANSFER_NUMBER, exclude_if=lambda value: value is None)
    extra_freight: Charge | None = Field(default=None, exclude_if=lambda value: value is None)
    freight_charged: Charge | None = Field(default=None, exclude_if=lambda value: value is None)
    command_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    posted_revision: Revision | None = None
    terms: ReceiptTerms | None = None
    replacement_order_id: Revision | None = None
    replacement_draft_cancelled: bool = Field(default=False, exclude_if=lambda value: not value)
    prior_replacement_order_ids: tuple[Revision, ...] = Field(default=(), exclude_if=lambda value: not value)
    credit: CreditResolution | None = None
    debit_number: QuoteText | None = None
    receiver_number: QuoteText
    operation: Operation
    recorded_at: datetime
    actor: str
    reason: str
    replacement_deliveries: tuple[LinkedReplacement, ...] = Field(default=(), exclude_if=lambda value: not value)
    responses: tuple[SupplierResponse, ...] = Field(default=(), exclude_if=lambda value: not value)
    unanswered_quantity: Price | None = Field(
        default_factory=_unanswered, validate_default=True, exclude_if=lambda value: value is None
    )
    replacement_open_quantity: Price | None = Field(
        default_factory=_replacement_open, validate_default=True, exclude_if=lambda value: value is None
    )


class HeldReceipt(Model):
    inspection_required: bool = Field(default=False, exclude_if=lambda value: not value)
    lots: tuple[LotBalance, ...] = Field(default=(), exclude_if=lambda value: not value)
    correction_block: Literal["hold_processed", "later_receipt", "minimum_quantity"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    receiver_number: str
    packing_slip: str
    received_date: date
    quantity: str


class ReceiptBalance(Model):
    line_id: UUID
    usable_quantity: str
    held_quantity: str
    rejected_quantity: str
    open_quantity: str
    holds: tuple[HeldReceipt, ...]


class AgreementBalance(Model):
    part_number: PartNumber
    committed: str
    reserved: str
    remaining: str


class AgreementOverview(Model):
    balances: tuple[AgreementBalance, ...]
    release_count: int
    pending_count: int


class ReceiptFreight(Model):
    invoices: tuple[FreightComparison, ...] = ()
    approved: Charge | None
    extra: Charge
    assigned: Charge | None
    remaining: Charge | None


class AcceptedSchedule(Model):
    proposal_revision: Revision
    decision_revision: Revision
    confirmation: SupplierConfirmation
    actor: str
    recorded_at: datetime
    review_lines: tuple[UUID, ...] = ()


ReceiptRefusal = Literal[
    "conflict", "unavailable", "above_approval_limit", "approval_currency", "approval_total_unknown"
]


class ReceiptRejection(Model):
    command_id: UUID
    operation: ReceiptOperation
    revision: Revision
    outcome: ReceiptRefusal


class PurchaseOrder(Model):
    receipt_reviews: tuple[ReceiptReviewRecord, ...] = Field(default=(), exclude_if=lambda value: not value)
    approval_route: ApprovalRoute | None = Field(default=None, exclude_if=lambda value: value is None)
    proposal_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    accepted_schedule: AcceptedSchedule | None = Field(default=None, exclude_if=lambda value: value is None)
    split_review_lines: tuple[UUID, ...] = Field(default=(), exclude_if=lambda value: not value)
    freight_summary: ReceiptFreight | None = Field(default=None, exclude_if=lambda value: value is None)
    receipt_command_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    receipt_rejection: ReceiptRejection | None = Field(default=None, exclude_if=lambda value: value is None)
    issued_document: PurchaseDocument | None = None
    confirmation: SupplierConfirmation | None = None
    agreement: AgreementOverview | None = None
    order_id: Revision
    revision: Revision
    status: OrderStatus
    document: PurchaseDocument
    po_number: str | None
    issued_revision: Revision | None
    history: tuple[PurchaseHistoryEntry, ...]
    receipts: tuple[ReceiptEntry, ...]
    pending_operation: Operation | None
    balances: tuple[ReceiptBalance, ...]


class PurchaseListQuery(Model):
    include_posting_readiness: bool = False
    freight_variance_only: bool = False
    awaiting_confirmation: bool = False
    release_of: Revision | None = None
    part_number: PartNumber | None = None
    supplier_id: QuoteText | None = None
    request_id: Revision | None = None
    queue: Literal[
        "all", "approval", "receiving", "drafts", "approved", "follow_up", "credit", "replacements", "blankets"
    ] = "all"
    search: Text = ""
    before_id: Revision | None = None
    limit: Annotated[int, Field(ge=1, le=50)] = 25


class OpenReplacement(Model):
    debit_number: QuoteText
    receiver_number: QuoteText
    reference: QuoteText
    part_number: PartNumber
    stock_unit: Unit
    open_quantity: Quantity


class OpenDebit(Model):
    debit_number: QuoteText
    receiver_number: QuoteText
    part_number: PartNumber
    stock_unit: Unit
    open_quantity: Quantity
    owner: QuoteText | None
    due_date: date | None


class PurchaseSummary(Model):
    split_award: QuoteAllocation | None = Field(default=None, exclude_if=lambda value: value is None)
    open_debits: tuple[OpenDebit, ...] = Field(default=(), exclude_if=lambda value: not value)
    approval_route: ApprovalRoute | None = Field(default=None, exclude_if=lambda value: value is None)
    open_replacements: tuple[OpenReplacement, ...] = Field(default=(), exclude_if=lambda value: not value)
    confirmation: SupplierConfirmation | None = None
    delivered_total: str | None = None
    blanket: bool = False
    related_document: str | None = None
    release_of: Revision | None = None
    order_id: Revision
    revision: Revision
    status: OrderStatus
    po_number: str | None
    supplier_id: str
    supplier_name: str
    reference: str
    currency: str
    total: str
    delivery_date: date | None
    parts: tuple[PartNumber, ...]
    updated_by: str
    updated_at: datetime


class ReplacementLookup(Model):
    expected_context: ServiceContext
    expected_revision: Revision
    debit_number: QuoteText
    allocation_reference: QuoteText | None = Field(default=None, exclude_if=lambda value: value is None)
    delivery: ReplacementDelivery | None = Field(default=None, exclude_if=lambda value: value is None)


REPLACEMENT_MATCH_LIMIT = 5


class ReplacementMatch(ReplacementDelivery):
    stock_quantity: Quantity
    received_date: date
    accepted_quantity: Quantity | None = Field(default=None, exclude_if=lambda value: value is None)
    allocations: tuple[AllocatedPortion, ...] = Field(default=(), exclude_if=lambda value: not value)


class ReplacementMatches(Model):
    debit_number: QuoteText
    allocation_reference: QuoteText | None = Field(default=None, exclude_if=lambda value: value is None)
    deliveries: Annotated[tuple[ReplacementMatch, ...], Field(max_length=REPLACEMENT_MATCH_LIMIT)]
    limited: bool


class PurchaseTraceQuery(Model):
    through: Revision
    after: Revision | None = None
    limit: Annotated[int, Field(ge=1, le=25)] = 25


class TraceQuote(Model):
    request_id: Revision
    reply_revision: Revision
    part_number: PartNumber
    supplier_id: QuoteText
    reference: str
    stock_quantity: Quantity
    stock_unit: Unit


class PurchaseTraceEvent(Model):
    revision: Revision
    action: str
    actor: str
    recorded_at: datetime
    status: OrderStatus
    reason: str
    po_number: str | None
    issued_revision: Revision | None
    verified: bool
    quotes: Annotated[tuple[TraceQuote, ...], Field(max_length=25)]
    receiver_number: str | None = Field(default=None, exclude_if=lambda value: value is None)
    debit_number: str | None = Field(default=None, exclude_if=lambda value: value is None)
    credit: CreditResolution | None = Field(default=None, exclude_if=lambda value: value is None)
    replacement_order_id: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    replacement_delivery: ReplacementDelivery | None = Field(default=None, exclude_if=lambda value: value is None)
    assignment: ApprovalAssignment | None = Field(default=None, exclude_if=lambda value: value is None)


class PurchaseTrace(Model):
    through: Revision
    events: Annotated[tuple[PurchaseTraceEvent, ...], Field(max_length=25)]
    next_after: Revision | None


class PurchaseDetailQuery(Model):
    trace: PurchaseTraceQuery | None = Field(default=None, exclude_if=lambda value: value is None)
    approvers_for: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    review: ReviewKind | None = Field(default=None, exclude_if=lambda value: value is None)
    review_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    order_id: Revision
    revision: Revision | None = None
    receipt_command_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    replacement_lookup: ReplacementLookup | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def current_lookups(self):
        if self.trace and (
            self.approvers_for or self.review or self.revision or self.receipt_command_id or self.replacement_lookup
        ):
            raise ValueError("Read order history separately from the selected revision")
        if self.approvers_for and (self.review or self.revision or self.receipt_command_id or self.replacement_lookup):
            raise ValueError("Review substitutes separately for the current proposal")
        if bool(self.review) != bool(self.review_revision) or (
            self.review and (self.revision or self.receipt_command_id or self.replacement_lookup)
        ):
            raise ValueError("Review only the selected current order")
        if self.receipt_command_id and (self.revision or self.replacement_lookup):
            raise ValueError("Check a receipt separately on the current order")
        if self.replacement_lookup and self.revision:
            raise ValueError("Replacement matches apply only to the current order")
        return self


class DeliverySupport(Model):
    available: bool
    operations: tuple[Operation, ...]


class PurchaseDetailResponse(Model):
    split_order_id: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    supports_receipt_reviews: bool = True
    supports_trace: bool = True
    trace: PurchaseTrace | None = Field(default=None, exclude_if=lambda value: value is None)
    supports_approval_routes: bool = True
    approval_choices: ApprovalChoices | None = Field(default=None, exclude_if=lambda value: value is None)
    supports_planning_review: bool = True
    planning_review: PurchasePlanningReview | None = Field(default=None, exclude_if=lambda value: value is None)
    supports_split_promises: bool = True
    contract: Literal["companion-v1"]
    context: ServiceContext
    order: PurchaseOrder
    delivery: DeliverySupport
    replacement_matches: ReplacementMatches | None = Field(default=None, exclude_if=lambda value: value is None)


class PurchasePostingReadiness(Model):
    """A point-in-time disclosure, never permission to post a command."""

    destination: Literal["approval_only", "practice", "unverified"]
    checked_at: UtcTimestamp
    source_check: SourceCheck
    approve: bool
    receive: bool


class PurchaseListResponse(Model):
    posting_readiness: PurchasePostingReadiness | None = Field(default=None, exclude_if=lambda value: value is None)
    supports_freight_review: bool = True
    contract: Literal["companion-v1"]
    context: ServiceContext
    orders: tuple[PurchaseSummary, ...]
    next_before_id: Revision | None
    delivery: DeliverySupport


PURCHASE_ROUTES = (
    ("/purchase-orders/list", "listPurchaseOrders", PurchaseListQuery, PurchaseListResponse),
    ("/purchase-orders/detail", "getPurchaseOrder", PurchaseDetailQuery, PurchaseDetailResponse),
    ("/purchase-orders/save", "savePurchaseDraft", SavePurchaseDraft, PurchaseDetailResponse),
    ("/purchase-orders/command", "updatePurchaseOrder", PurchaseCommand, PurchaseDetailResponse),
)

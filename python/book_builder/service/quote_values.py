"""Shared RFQ wire values. Supplier catalog prices are never treated as an actual reply."""

from collections import defaultdict
from datetime import date, datetime
from decimal import ROUND_CEILING, Decimal, localcontext
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from .api_contract import Revision, ServiceContext
from .policy_values import Model, PartNumber


def _printable(value):
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError("Unsupported control character")
    return value


def _positive(value):
    if Decimal(value) <= 0:
        raise ValueError("Expected a positive quantity")
    return value


QuoteText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256), AfterValidator(_printable)
]
Price = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$")]
Quantity = Annotated[Price, AfterValidator(_positive)]
Unit = Annotated[QuoteText, Field(max_length=32)]
Charge = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,10})(\.[0-9]{1,2})?$")]
Discount = Annotated[str, Field(pattern=r"^((0|[1-9][0-9]?)(\.[0-9]{1,2})?|100(\.0{1,2})?)$")]
Tax = Annotated[str, Field(pattern=r"^((0|[1-9][0-9]?)(\.[0-9]{1,4})?|100(\.0{1,4})?)$")]


class QuoteFollowUp(Model):
    response_due: date
    owner: Annotated[QuoteText, Field(max_length=80)]


class QuoteSpecification(Model):
    """A buyer-reviewed reference only. Never carry files, paths or internal notes."""

    document: Annotated[QuoteText, Field(max_length=80, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9 _().-]*$")]
    revision: Annotated[QuoteText, Field(max_length=32, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")]


class QuoteNeed(Model):
    need_by: date
    quantity: Quantity


class QuoteLine(Model):
    from_mrp: bool = Field(default=False, exclude_if=lambda value: not value)
    part_number: PartNumber
    description: Annotated[str, Field(max_length=512), AfterValidator(_printable)]
    quantity: Quantity
    stock_unit: Unit
    specification: QuoteSpecification | None = Field(default=None, exclude_if=lambda value: value is None)
    reviewed_for: tuple[QuoteText, ...] = Field(default=(), max_length=10, exclude_if=lambda value: not value)
    needs: tuple[QuoteNeed, ...] = Field(default=(), max_length=20, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def dated_quantity(self):
        if len({item.need_by for item in self.needs}) != len(self.needs):
            raise ValueError("Combine stock needed on the same date")
        if sum(Decimal(item.quantity) for item in self.needs) > Decimal(self.quantity):
            raise ValueError("Dated stock cannot exceed the request")
        return self


class QuoteRecommendation(Model):
    generation_id: str
    policy_revision: str
    stock_unit: str | None
    shortage: float
    on_hand: float | None
    order_demand: float | None
    shelf_demand: float | None
    open_purchase_supply: float
    purchase_quantity: float | None
    purchase_unit: str | None
    sizing_status: str | None


class RequestedQuoteLine(QuoteLine):
    recommendation: QuoteRecommendation | None = Field(default=None, exclude_if=lambda value: value is None)


class QuoteSupplier(Model):
    supplier_id: QuoteText
    name: QuoteText


class QuoteContents(Model):
    lines: Annotated[tuple[QuoteLine, ...], Field(min_length=1, max_length=25)]
    suppliers: Annotated[tuple[QuoteSupplier, ...], Field(min_length=1, max_length=10)]
    follow_up: QuoteFollowUp | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct(self):
        if len({line.part_number for line in self.lines}) != len(self.lines):
            raise ValueError("A part can appear only once on a request")
        if len({vendor.supplier_id.casefold() for vendor in self.suppliers}) != len(self.suppliers):
            raise ValueError("A supplier can appear only once on a request")
        recipients = sorted(vendor.supplier_id for vendor in self.suppliers)
        for line in self.lines:
            if sorted(line.reviewed_for) != (recipients if line.specification else []):
                raise ValueError("Review each specification for the exact recipients")
        return self


class CreateQuoteRequest(QuoteContents):
    expected_context: ServiceContext


MAX_QUOTE_GROUPS = 25


class CreateQuoteBatch(Model):
    expected_context: ServiceContext
    requests: Annotated[tuple[QuoteContents, ...], Field(min_length=2, max_length=MAX_QUOTE_GROUPS)]

    @model_validator(mode="after")
    def distinct_recipients(self):
        requested = set()
        for group in self.requests:
            if group.follow_up != self.requests[0].follow_up:
                raise ValueError("Use a common deadline and owner for all supplier copies")
            for line in group.lines:
                for supplier in group.suppliers:
                    pair = (line.part_number, supplier.supplier_id.casefold())
                    if pair in requested:
                        raise ValueError("Each supplier can receive a part only once")
                    requested.add(pair)
        return self


class QuoteTerms(Model):
    price: Price
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    price_basis: Literal["unit", "pack"]
    units_per_pack: Quantity
    reference: QuoteText | None = None
    lead_days: Annotated[int, Field(ge=0, le=3650)] | None = None
    valid_until: date | None = None
    # Exclude absent fields so replay hashes for existing desktop commands stay valid.
    payment_terms: QuoteText | None = Field(default=None, exclude_if=lambda value: value is None)
    minimum_units: Quantity | None = Field(default=None, exclude_if=lambda value: value is None)
    freight: Charge | None = Field(default=None, exclude_if=lambda value: value is None)
    lot_charge: Charge | None = Field(default=None, exclude_if=lambda value: value is None)
    discount_percent: Discount | None = Field(default=None, exclude_if=lambda value: value is None)
    tax_percent: Tax | None = Field(default=None, exclude_if=lambda value: value is None)
    specification: QuoteSpecification | None = Field(default=None, exclude_if=lambda value: value is None)
    arrival_date: date | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def unit_price_basis(self):
        if self.price_basis == "unit" and Decimal(self.units_per_pack) != 1:
            raise ValueError("A unit price must be for one stock unit")
        if self.price_basis == "pack" and self.minimum_units and Decimal(self.minimum_units) % 1:
            raise ValueError("Pack minimums must be whole packs")
        return self


class QuoteReplyBody(QuoteTerms):
    expected_context: ServiceContext
    request_id: Revision
    part_number: PartNumber
    supplier_id: QuoteText
    expected_revision: Revision | None
    expected_activity: Revision | None = Field(default=None, exclude_if=lambda value: value is None)


class ReplyLine(QuoteTerms):
    part_number: PartNumber
    expected_revision: Revision | None
    expected_activity: Revision | None = Field(default=None, exclude_if=lambda value: value is None)


class QuoteActionLine(Model):
    part_number: PartNumber
    expected_revision: Revision | None
    expected_activity: Revision | None
    kind: Literal["decline", "counter"]
    evidence: Annotated[QuoteText, Field(max_length=240)]
    counter_price: Price | None = None

    @model_validator(mode="after")
    def price_for_counter(self):
        if (self.kind == "counter") != (self.counter_price is not None):
            raise ValueError("Only a buyer counteroffer needs a proposed price")
        return self


class QuoteReplyBatch(Model):
    expected_context: ServiceContext
    request_id: Revision
    supplier_id: QuoteText
    lines: Annotated[tuple[ReplyLine | QuoteActionLine, ...], Field(min_length=1, max_length=25)]

    @model_validator(mode="after")
    def distinct_lines(self):
        if len({line.part_number for line in self.lines}) != len(self.lines):
            raise ValueError("Only one action per request line")
        return self


class QuoteReply(QuoteTerms):
    part_number: PartNumber
    supplier_id: QuoteText
    revision: Revision
    recorded_at: datetime
    order_units: str
    quoted_total: str
    award_block: Literal["specification"] | None = Field(default=None, exclude_if=lambda value: value is None)


def line_amount(terms, count):
    gross = count * Decimal(terms.price)
    if not terms.discount_percent or not Decimal(terms.discount_percent):
        return gross
    return gross * (Decimal(100) - Decimal(terms.discount_percent)) / 100


def purchase_amounts(terms, quantity):
    """Quote and supplier-return quantities use identical pack rounding."""
    with localcontext() as ctx:
        ctx.prec = 60
        count = Decimal(quantity)
        if terms.price_basis == "pack":
            count = (count / Decimal(terms.units_per_pack)).to_integral_value(rounding=ROUND_CEILING)
        if terms.minimum_units:
            count = max(count, Decimal(terms.minimum_units))
        return count, line_amount(terms, count)


def priced_reply(row, line):
    terms = QuoteTerms.model_validate_json(row["terms"])
    count, total = purchase_amounts(terms, line.quantity)
    return QuoteReply(
        **terms.model_dump(),
        part_number=row["part_number"],
        supplier_id=row["supplier_id"],
        recorded_at=row["recorded_at"],
        revision=str(row["revision"]),
        order_units=format(count, "f"),
        quoted_total=format(total, "f"),
        award_block="specification" if line.specification and line.specification != terms.specification else None,
    )


class QuoteSupplierTotal(Model):
    supplier_id: QuoteText
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    quoted_lines: Annotated[int, Field(ge=1, le=25)]
    total_lines: Annotated[int, Field(ge=1, le=25)]
    quoted_total: str
    freight: str | None = Field(default=None, exclude_if=lambda x: x is None)
    lot_charge: str | None = Field(default=None, exclude_if=lambda x: x is None)
    tax: str | None = Field(default=None, exclude_if=lambda x: x is None)
    delivered_total: str | None = Field(default=None, exclude_if=lambda x: x is None)


def shipment_charge(lines, field):
    """One charge per complete supplier offer. A missing or conflicting value stays unknown."""
    values = [getattr(line, field) for line in lines]
    if not values or None in values or len({Decimal(value) for value in values}) != 1:
        return None
    return values[0]


def quote_basket(lines, line_count):
    with localcontext() as ctx:
        ctx.prec = 60
        total = sum(Decimal(line.quoted_total) for line in lines)
        freight = shipment_charge(lines, "freight")
        lot = shipment_charge(lines, "lot_charge")
        tax = None
        if all(line.tax_percent is not None for line in lines):
            tax = sum(Decimal(line.quoted_total) * Decimal(line.tax_percent) / 100 for line in lines)
        delivered = None
        if (
            len(lines) == line_count
            and tax is not None
            and freight is not None
            and lot is not None
            and all(line.discount_percent is not None for line in lines)
        ):
            delivered = format(total + tax + Decimal(freight) + Decimal(lot), "f")
        return QuoteSupplierTotal(
            supplier_id=lines[0].supplier_id,
            currency=lines[0].currency,
            quoted_lines=len(lines),
            total_lines=line_count,
            quoted_total=format(total, "f"),
            freight=freight,
            lot_charge=lot,
            tax=format(tax, "f") if tax is not None else None,
            delivered_total=delivered,
        )


def supplier_totals(replies, line_count):
    by_supplier_currency = defaultdict(list)
    for reply in replies:
        if reply.award_block:
            continue
        by_supplier_currency[reply.supplier_id, reply.currency].append(reply)
    return tuple(quote_basket(group, line_count) for _, group in sorted(by_supplier_currency.items()))


class QuoteActivity(Model):
    part_number: PartNumber
    supplier_id: QuoteText
    event_id: Revision
    reply_revision: Revision | None
    kind: Literal["decline", "counter"]
    counter_price: Price | None


class QuoteHistoryQuery(Model):
    part_number: PartNumber
    supplier_id: QuoteText
    offset: Annotated[int, Field(ge=0)] = 0


class QuoteHistoryEntry(Model):
    kind: Literal["reply", "decline", "counter"]
    recorded_by: str
    recorded_at: datetime
    reply_revision: Revision | None
    terms: QuoteTerms | None
    evidence: str | None
    counter_price: Price | None


class QuoteHistory(Model):
    entries: Annotated[tuple[QuoteHistoryEntry, ...], Field(max_length=20)]
    next_offset: int | None


class QuoteComparison(QuoteContents):
    """Only overlapping parts are included. Freight still belongs to the whole RFQ."""

    request_id: Revision
    line_count: Annotated[int, Field(ge=1, le=25)]
    replies: Annotated[tuple[QuoteReply, ...], Field(max_length=250)]
    activities: tuple[QuoteActivity, ...] = Field(default=(), max_length=250, exclude_if=lambda value: not value)


class QuoteDetail(QuoteContents):
    lines: Annotated[tuple[RequestedQuoteLine, ...], Field(min_length=1, max_length=25)]
    request_id: Revision
    created_at: datetime
    replies: Annotated[tuple[QuoteReply, ...], Field(max_length=250)]
    supplier_totals: Annotated[tuple[QuoteSupplierTotal, ...], Field(max_length=250)]
    activities: tuple[QuoteActivity, ...] = Field(default=(), max_length=250, exclude_if=lambda value: not value)
    history: QuoteHistory | None = Field(default=None, exclude_if=lambda value: value is None)
    comparisons: tuple[QuoteComparison, ...] = Field(
        default=(), max_length=MAX_QUOTE_GROUPS - 1, exclude_if=lambda value: not value
    )


class QuoteSummary(Model):
    request_id: Revision
    created_at: datetime
    part_numbers: Annotated[tuple[PartNumber, ...], Field(max_length=25)]
    supplier_names: Annotated[tuple[QuoteText, ...], Field(max_length=10)]
    reply_count: Annotated[int, Field(ge=0, le=250)]
    follow_up_count: Annotated[int, Field(ge=0, le=10)]
    follow_up: QuoteFollowUp | None = Field(default=None, exclude_if=lambda value: value is None)


class QuoteListQuery(Model):
    part_number: PartNumber | None = None
    search: Annotated[str, StringConstraints(strip_whitespace=True, max_length=256), AfterValidator(_printable)] = ""
    before_id: Revision | None = None
    limit: Annotated[int, Field(ge=1, le=50)] = 25


class QuoteDetailQuery(Model):
    request_id: Revision
    include_comparisons: bool = False
    history: QuoteHistoryQuery | None = None


class QuoteDetailResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    request: QuoteDetail


class QuoteBatchResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    request_ids: Annotated[tuple[Revision, ...], Field(min_length=2, max_length=25)]


class QuoteListResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    requests: Annotated[tuple[QuoteSummary, ...], Field(max_length=50)]
    next_before_id: Revision | None


QUOTE_ROUTES = (
    ("/quotes/create-batch", "createSupplierQuoteBatch", CreateQuoteBatch, QuoteBatchResponse),
    ("/quotes/create", "createSupplierQuoteRequest", CreateQuoteRequest, QuoteDetailResponse),
    ("/quotes/reply", "recordSupplierQuoteReply", QuoteReplyBody, QuoteDetailResponse),
    ("/quotes/reply-batch", "recordSupplierQuoteReplies", QuoteReplyBatch, QuoteDetailResponse),
    ("/quotes/detail", "getSupplierQuoteRequest", QuoteDetailQuery, QuoteDetailResponse),
    ("/quotes/list", "listSupplierQuoteRequests", QuoteListQuery, QuoteListResponse),
)

"""Closed Sales wire contract. Monetary and quantity inputs always travel as decimal text."""

from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, StringConstraints, field_validator, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Model, PartNumber
from .quote_values import Discount, Price, Quantity, Tax

SalesStatus = Literal["draft", "open", "held", "fulfilled", "cancelled"]
SalesAction = Literal["save", "duplicate", "confirm", "hold", "resume", "amend", "fulfill", "cancel"]
SalesBlock = Literal["native_order", "native_serial", "part_missing", "stock_unit", "aerial_backlog", "review_source"]
SalesErrorCode = Literal[
    "changed_command",
    "sales_stale",
    "sales_source_changed",
    "sales_incomplete",
    "sales_dates",
    "sales_prices",
    "sales_duplicate",
    "sales_identity",
    "sales_transition",
    "sales_reason",
    "sales_releases",
    "sales_fulfilled",
    "sales_quantity",
    "sales_part",
    "sales_copy",
    "sales_limit",
    "sales_no_change",
    "sales_report_changed",
    "customer_duplicate",
    "customer_stale",
    "customer_invalid",
    "customer_unavailable",
]


class SalesConflict(ValueError):
    def __init__(self, code: SalesErrorCode):
        super().__init__(code)
        self.code = code


def _text(value):
    if any((ord(c) < 32 and c not in "\r\n\t") or ord(c) == 127 for c in value):
        raise ValueError("Unsupported character")
    return value


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=256), AfterValidator(_text)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1024), AfterValidator(_text)]
LineId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
Limit = Annotated[int, Field(ge=1, le=100)]
Offset = Annotated[int, Field(ge=0, le=1000000)]


class SalesDelivery(Model):
    line_id: LineId | None
    quantity: Quantity
    requested_on: date | None
    promised_on: date | None
    required_on: date | None


class SalesItem(SalesDelivery):
    part_number: PartNumber
    description: ShortText
    unit: Annotated[ShortText, Field(max_length=32)]
    serial: ShortText
    unit_price: Price | None
    discount_pct: Discount
    tax_pct: Tax | None
    comments: Notes
    blanket: bool
    releases: Annotated[tuple[SalesDelivery, ...], Field(max_length=100)]

    @field_validator("part_number")
    @classmethod
    def canonical_part_fits(cls, value):
        # PartNumber uppercases after its length check. Stored snapshots must pass the same check on reload.
        if len(value) > 256:
            raise ValueError("Uppercase part number exceeds 256 characters")
        return value


class SalesDocument(Model):
    ordered_on: date
    account_number: ShortText
    customer: ShortText
    customer_po: ShortText
    contact: ShortText
    bill_to: Notes
    ship_to: Notes
    ship_via: ShortText
    terms: ShortText
    currency: Currency | None
    comments: Notes
    lines: Annotated[tuple[SalesItem, ...], Field(min_length=1, max_length=100)]


class SalesCopy(Model):
    # Never trust a client-supplied snapshot or delivery total when duplicating.
    source: Literal["pcmrp", "companion"]
    order_number: Annotated[ShortText, Field(min_length=1)]
    revision: Revision | None
    selected: Annotated[tuple[ShortText, ...], Field(max_length=100)] = ()


class SalesFulfillment(Model):
    line_id: LineId
    quantity: Quantity
    fulfilled_on: date


class SalesChange(Model):
    expected_context: ServiceContext
    expected_generation: Digest | None
    order_id: Revision | None
    expected_revision: Revision | None
    action: SalesAction
    reason: Notes
    document: SalesDocument | None = None
    template: SalesCopy | None = None
    fulfillment: SalesFulfillment | None = None

    @model_validator(mode="after")
    def same_target(self):
        if (
            (self.order_id is None) != (self.expected_revision is None)
            or (self.order_id is None and self.action not in ("save", "duplicate"))
            or (self.action == "duplicate" and self.order_id is not None)
            or (self.action in ("save", "amend")) != (self.document is not None)
            or (self.action == "duplicate") != (self.template is not None)
            or (self.action == "fulfill") != (self.fulfillment is not None)
        ):
            raise ValueError("Sales action and inputs differ")
        return self


class SalesOrigin(Model):
    source: Literal["pcmrp", "companion"]
    order_number: str
    revision: Revision | None
    generation_id: Digest | None
    customer_po: str
    line_sources: dict[str, str]


class SalesSnapshot(Model):
    """Server-owned copy lineage, first promises and cumulative fulfillment by delivery identity."""

    document: SalesDocument
    origin: SalesOrigin | None
    fulfilled: dict[LineId, Price]
    first_promises: dict[LineId, date]
    fulfillment: SalesFulfillment | None
    generation_id: Digest | None


class SalesSearch(Model):
    query: ShortText = ""
    offset: Offset = 0
    limit: Limit = 40


class SalesListQuery(SalesSearch):
    status: SalesStatus | None = None


class SalesSourceQuery(SalesSearch):
    order_number: ShortText | None = None


class SalesDetailQuery(Model):
    order_id: Revision
    revision: Revision | None = None
    history_offset: Offset = 0


class SalesReportQuery(SalesSearch):
    mode: Literal["open", "remaining", "overdue", "monthly", "customer"]
    as_of: date | None = None
    from_on: date | None = None
    through_on: date | None = None
    basis: Digest | None = None

    @model_validator(mode="after")
    def date_range(self):
        if self.from_on and self.through_on and self.from_on > self.through_on:
            raise ValueError("Check required date range")
        return self


class SalesEnvelope(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext


class SalesSourcePart(Model):
    part_number: str
    description: str
    unit: str
    part_assy: str
    backlog: bool


class SalesNativeLine(SalesSourcePart):
    source_line_id: str
    order_number: str
    customer: str
    account_number: str
    customer_po: str
    serial: str
    ordered_on: date | None
    required_on: date | None
    ship_date: date | None
    quantity: str
    fulfilled: str
    remaining: str


class SalesSourcePage(SalesEnvelope):
    generation_id: Digest
    captured_at: str
    total: int
    items: tuple[SalesNativeLine, ...]


class SalesPartPage(SalesEnvelope):
    generation_id: Digest
    captured_at: str
    total: int
    items: tuple[SalesSourcePart, ...]


class SalesSummary(Model):
    order_id: Revision
    order_number: str
    revision: Revision
    status: SalesStatus
    ordered_on: date
    customer: str
    customer_po: str
    line_count: int
    due_on: date | None


class SalesListPage(SalesEnvelope):
    total: int
    items: tuple[SalesSummary, ...]


class SalesEvent(Model):
    revision: Revision
    status: SalesStatus
    action: SalesAction
    actor_sid: str
    actor_name: str
    recorded_at: str
    reason: str
    fulfillment: SalesFulfillment | None


class SalesAmounts(Model):
    gross: str
    discount: str
    net: str
    tax: str
    total: str


class SalesBalance(Model):
    fulfilled: str
    remaining: str
    unreleased: str
    firm: str
    projected: str
    blocked: SalesBlock | None
    first_promised_on: date | None
    amounts: SalesAmounts | None


class SalesDetail(SalesEnvelope):
    order: SalesSummary
    latest_revision: Revision
    document: SalesDocument
    origin: SalesOrigin | None
    balances: dict[str, SalesBalance]
    totals: SalesAmounts | None
    generation_id: Digest | None
    history: tuple[SalesEvent, ...]


class SalesReceipt(SalesEnvelope):
    order_id: Revision
    revision: Revision
    status: SalesStatus


class SalesReportLine(Model):
    order_id: Revision
    order_number: str
    revision: Revision
    status: SalesStatus
    customer: str
    account_number: str
    customer_po: str
    currency: Currency
    line_id: LineId
    kind: Literal["line", "release", "unreleased"]
    part_number: str
    unit: str
    quantity: str
    requested_on: date | None
    promised_on: date | None
    required_on: date | None
    balance: SalesBalance
    open_amounts: SalesAmounts


class SalesReportGroup(Model):
    group: str
    currency: Currency
    unit: str
    lines: int
    remaining: str
    firm: str
    projected: str
    open_amounts: SalesAmounts


class SalesReportPage(SalesEnvelope):
    basis: Digest
    as_of: date
    generation_id: Digest | None
    total: int
    items: tuple[SalesReportLine, ...]
    groups: tuple[SalesReportGroup, ...]


SALES_ROUTES = (
    ("/sales/source", "searchSalesSource", SalesSourceQuery, SalesSourcePage),
    ("/sales/parts", "searchSalesParts", SalesSearch, SalesPartPage),
    ("/sales/list", "listCompanionSales", SalesListQuery, SalesListPage),
    ("/sales/detail", "getCompanionSale", SalesDetailQuery, SalesDetail),
    ("/sales/report", "readSalesReport", SalesReportQuery, SalesReportPage),
    ("/sales/change", "changeCompanionSale", SalesChange, SalesReceipt),
)

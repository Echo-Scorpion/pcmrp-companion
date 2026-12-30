"""Visible bin signals only. There is no order, inventory or planning write here."""

from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from .api_contract import Cursor, Revision
from .kanban_values import (
    KanbanAccess,
    KanbanCardKeys,
    KanbanCatalog,
    KanbanDecision,
    KanbanDesign,
    KanbanLayout,
    KanbanLineKey,
    KanbanOrigin,
    KanbanPrintAction,
    KanbanPrintStatus,
    KanbanSize,
    KanbanSupplier,
    KanbanSupply,
    KanbanTag,
)
from .lean_values import (
    LeanBody,
    LeanConflict,
    LeanDate,
    LeanGrid,
    LeanId,
    LeanLabel,
    LeanOffset,
    LeanPhoto,
    LeanQuantity,
    LeanQuery,
    LeanResponse,
    LeanUnit,
)
from .policy_values import Model, PartNumber


class KanbanCard(Model):
    card_id: LeanId
    part_number: Annotated[PartNumber, Field(max_length=48)]
    description: LeanLabel | None = None
    used_for: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    photo: LeanPhoto | None = None
    source_kind: Literal["buy", "make", "move"]
    source: LeanLabel
    area: LeanLabel
    bin: LeanLabel
    second_bin: LeanLabel | None = None
    stock_unit: LeanUnit
    trigger: LeanQuantity
    refill: LeanQuantity
    order_unit: LeanUnit | None = None
    order_quantity: LeanQuantity | None = None
    lead_days: Annotated[int, Field(ge=0, le=3650)] | None = None
    procedure_id: LeanId | None = None
    second_procedure_id: LeanId | None = Field(default=None, exclude_if=lambda value: value is None)
    retired: bool = False
    # Preserve the original normalized command bytes when retrying a pre-upgrade save.
    design: KanbanDesign | None = Field(default=None, exclude_if=lambda value: value is None)
    supplier: KanbanSupplier | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_card(self):
        if self.second_bin and self.second_bin.casefold() == self.bin.casefold():
            raise ValueError("Separate the two bin locations")
        if Decimal(self.refill) <= 0 or (self.order_quantity and Decimal(self.order_quantity) <= 0):
            raise ValueError("Use a positive refill or purchase quantity")
        if bool(self.order_unit) != bool(self.order_quantity) or (self.order_unit and self.source_kind != "buy"):
            raise ValueError("Specify both purchase quantity and unit on a Buy card")
        if self.supplier and self.source_kind != "buy":
            raise ValueError("Supplier terms belong to a Buy card")
        if self.design and self.design.qr_target == "procedure" and not self.procedure_id:
            raise ValueError("Link a procedure before choosing its code")
        if self.second_procedure_id and (
            not self.procedure_id or self.second_procedure_id.casefold() == self.procedure_id.casefold()
        ):
            raise ValueError("Choose two different approved procedures")
        if self.design and self.design.qr_target == "procedure2" and not self.second_procedure_id:
            raise ValueError("Link a second procedure before choosing its code")
        return self


class CardChange(Model):
    expected_version: Cursor
    card: KanbanCard

    @model_validator(mode="after")
    def validate_target(self):
        # A public read may legitimately omit protected supplier terms.
        if self.card.design and self.card.design.qr_target == "supplier":
            supplier = self.card.supplier
            if not supplier or not (supplier.email or supplier.links):
                raise ValueError("Add a buyer contact or supplier link first")
        if (
            self.card.design
            and self.card.design.qr_target == "supplier2"
            and not (self.card.supplier and self.card.supplier.second_email)
        ):
            raise ValueError("Add a second email first")
        return self


class SaveCards(LeanBody):
    rows: Annotated[tuple[CardChange, ...], Field(min_length=1, max_length=100)]
    note: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    expected_policy: Cursor | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct_cards(self):
        if len({row.card.card_id for row in self.rows}) != len(self.rows):
            raise ValueError("A batch contains a duplicate card")
        return self


class ConfirmLabels(LeanBody):
    cards: KanbanCardKeys
    action: KanbanPrintAction = Field(default="place", exclude_if=lambda value: value == "place")
    size: KanbanSize | None = Field(default=None, exclude_if=lambda value: value is None)
    layout: KanbanLayout | None = Field(default=None, exclude_if=lambda value: value is None)
    expected_prints: tuple[Cursor, ...] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct_labels(self):
        if len({item.key for item in self.cards}) != len(self.cards):
            raise ValueError("Select each card once")
        if self.expected_prints is not None and len(self.expected_prints) != len(self.cards):
            raise ValueError("Check every selected print status")
        if self.action == "place" and self.layout:
            if self.size or self.layout not in ("first", "second", "bin", "both") or not self.expected_prints:
                raise ValueError("Confirm a bin layout against the current print records")
        elif bool(self.size) != bool(self.layout) or (self.size and self.action != "printed"):
            raise ValueError("Record size and layout together after printing")
        return self


class CardsQuery(LeanQuery):
    card_ids: Annotated[tuple[LeanId, ...], Field(max_length=50)] = ()
    part_number: PartNumber | None = None
    show: Literal["active", "open", "reprint", "retired", "all"] = "active"
    source_kind: Literal["buy", "make", "move"] | None = None
    tag: KanbanTag | None = None
    label_status: KanbanPrintStatus | None = None
    signal: Literal["ready", "requested", "reordered", "refilled", "cancelled", "late", "partial"] | None = None
    group_by: Literal["area", "source", "tag", "state"] | None = None
    history_offset: LeanOffset = 0
    summary_only: bool = False
    catalog: KanbanCatalog | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def bounded_catalog(self):
        if self.catalog and (self.group_by or (not self.summary_only and len(self.card_ids) != 1)):
            raise ValueError("Use catalog order and request photos only on a single card")
        return self


class RefillCommand(LeanBody):
    card_id: LeanId
    version: Revision
    expected_event: Cursor
    action: Literal["request", "reorder", "update_supply", "refill", "cancel"]
    reference: LeanLabel | None = None
    expected_date: LeanDate | None = None
    reason: LeanLabel | None = None
    line: KanbanLineKey | None = Field(default=None, exclude_if=lambda value: value is None)
    # Omit both fields from legacy command digests. An explicitly invalid input
    # must never be interpreted as a confirmation of the entire open balance.
    placed_quantity: LeanQuantity | None = Field(default=None, exclude_if=lambda value: value is None)
    stock_unit: LeanUnit | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def fields_match(self):
        if self.model_fields_set.intersection(("placed_quantity", "stock_unit")) and (
            self.action != "refill"
            or not self.stock_unit
            or not self.placed_quantity
            or Decimal(self.placed_quantity) <= 0
        ):
            raise ValueError("Only a refill can place a positive amount in stock units")
        if self.action not in ("reorder", "update_supply") and (self.reference or self.expected_date):
            raise ValueError("Supply references belong to a reorder")
        if self.line and (self.action not in ("reorder", "update_supply") or self.reference or self.expected_date):
            raise ValueError("A selected order supplies its own reference and date")
        if self.action == "update_supply" and not (self.reference or self.expected_date or self.line):
            raise ValueError("Supply updates need a reference or an expected date")
        if (self.action == "cancel") != bool(self.reason):
            raise ValueError("A cancellation needs its reason")
        return self


class RefillEvent(Model):
    event: Revision
    request: Revision
    state: Literal["requested", "reordered", "refilled", "cancelled"]
    reference: LeanLabel | None
    expected_date: LeanDate | None
    reason: LeanLabel | None
    supply_updated: bool = False
    line: KanbanSupply | None = None
    requested_quantity: LeanQuantity | None = Field(default=None, exclude_if=lambda value: value is None)
    placed_quantity: LeanQuantity | None = Field(default=None, exclude_if=lambda value: value is None)
    placed_total: LeanQuantity | None = Field(default=None, exclude_if=lambda value: value is None)
    remaining_quantity: LeanQuantity | None = Field(default=None, exclude_if=lambda value: value is None)
    stock_unit: LeanUnit | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def balanced(self):
        progress = (self.requested_quantity, self.placed_total, self.remaining_quantity, self.stock_unit)
        if not any(progress) and self.placed_quantity is None:
            return self  # Original event, before individual amounts were recorded.
        if not all(progress):
            raise ValueError("Incomplete refill quantities")
        target, total, remaining = (Decimal(value) for value in progress[:3])
        if target <= 0 or total + remaining != target or (self.state == "refilled") != (remaining == 0):
            raise ValueError("Invalid refill balance")
        if self.placed_quantity is not None and (
            not 0 < Decimal(self.placed_quantity) <= total or self.state == "cancelled" or self.supply_updated
        ):
            raise ValueError("Invalid bin placement")
        if self.state == "refilled" and self.placed_quantity is None:
            raise ValueError("A completed refill must record the final placement")
        return self


class KanbanReorderRecord(Model):
    operation_id: UUID
    status: Literal["accepted", "refused", "blocked", "uncertain"]


class RefillHistory(Model):
    reorder: KanbanReorderRecord | None = Field(default=None, exclude_if=lambda value: value is None)
    version: Revision
    refill: RefillEvent
    recorded_at: str
    recorded_by: str | None = None
    recorded_by_name: str | None = Field(default=None, exclude_if=lambda value: value is None)


class CardView(Model):
    card: KanbanCard
    origin: KanbanOrigin | None = Field(default=None, exclude_if=lambda value: value is None)
    version: Revision
    grid: LeanGrid
    refill: RefillEvent | None
    needs_label: bool
    changed_at: str
    event_at: str | None
    procedure_grid: LeanGrid | None = None
    second_procedure_grid: LeanGrid | None = Field(default=None, exclude_if=lambda value: value is None)
    supplier_grid: LeanGrid | None = None
    second_supplier_grid: LeanGrid | None = Field(default=None, exclude_if=lambda value: value is None)
    barcode_pattern: Annotated[str, Field(pattern=r"^(?:[bBsSi]{29,199}|(?:[A-D][a-d]){12,96}[A-D])$")] | None = None
    has_supplier: bool = False
    print_status: KanbanPrintStatus | None = None
    print_id: Cursor = "0"
    first_bin_status: Literal["due", "printed", "placed"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    second_bin_status: Literal["due", "printed", "placed"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    pending: bool = False
    late: bool = False
    requested_at: str | None = None


class CardsResponse(LeanResponse):
    items: tuple[CardView, ...]
    next_offset: LeanOffset | None
    history: tuple[RefillHistory, ...]
    next_history: LeanOffset | None = None
    access: KanbanAccess | None = None
    total: int = 0


class KanbanDeskQuery(LeanQuery):
    view: Literal["pending", "reviewed", "history", "supply", "phone"]
    card_id: LeanId | None = None
    version: Revision | None = None

    @model_validator(mode="after")
    def selected_card(self):
        if self.view == "phone" and (self.card_id or self.version or self.search or self.offset):
            raise ValueError("The staff code contains no card or search details")
        if self.view in ("history", "supply") and not self.card_id:
            raise ValueError("Select a card")
        if (self.view == "supply") != bool(self.version):
            raise ValueError("Check supply for the selected version")
        return self


class KanbanPublication(Model):
    version: Revision
    card: KanbanCard
    note: LeanLabel | None
    changed_at: str
    author: str
    author_name: str | None
    reviewer: str | None
    reviewer_name: str | None
    review_note: LeanLabel | None
    has_supplier: bool


class KanbanSubmission(Model):
    submission: Revision
    base_version: Cursor
    card: KanbanCard
    previous: KanbanCard | None
    note: LeanLabel
    submitted_at: str
    author: str
    author_name: str | None
    decision: KanbanDecision | None
    decision_at: str | None
    reviewer: str | None
    reviewer_name: str | None
    review_note: LeanLabel | None
    has_supplier: bool


class KanbanPrint(Model):
    version: Revision
    action: KanbanPrintAction
    size: KanbanSize | None
    layout: KanbanLayout | None
    actor: str
    actor_name: str | None
    recorded_at: str


class KanbanDesk(LeanResponse):
    access: KanbanAccess
    phone_url: str | None = Field(default=None, exclude_if=lambda value: value is None)
    phone_grid: LeanGrid | None = Field(default=None, exclude_if=lambda value: value is None)
    submissions: tuple[KanbanSubmission, ...] = ()
    versions: tuple[KanbanPublication, ...] = ()
    # Last page row's predecessor only. Avoid sending each version's photo twice.
    prior_card: KanbanCard | None = Field(default=None, exclude_if=lambda value: value is None)
    prints: tuple[KanbanPrint, ...] = ()
    supply: tuple[KanbanSupply, ...] = ()
    next_offset: LeanOffset | None = None


def _quantity(value: Decimal):
    return format(value.normalize(), "f")


def _progress(card: KanbanCard | None, previous: RefillEvent | None, command: RefillCommand):
    """The card's stock target and prior placements are the only inputs to the bin balance."""
    if not card:
        if command.placed_quantity is not None or (previous and previous.placed_total is not None):
            raise LeanConflict("kanban_quantity")
        return {}  # Existing whole-bin transitions without quantity information.
    target = Decimal(card.refill)
    total = Decimal(0)
    if previous and previous.placed_total is not None:
        if previous.stock_unit != card.stock_unit or Decimal(previous.requested_quantity) != target:
            raise LeanConflict("stale_lean")
        total = Decimal(previous.placed_total)
    amount = None
    if command.action == "refill":
        if command.stock_unit is not None and command.stock_unit != card.stock_unit:
            raise LeanConflict("kanban_quantity")
        amount = Decimal(command.placed_quantity) if command.placed_quantity is not None else target - total
        if not 0 < amount <= target - total:
            raise LeanConflict("kanban_quantity")
        total += amount
    return dict(
        requested_quantity=card.refill,
        stock_unit=card.stock_unit,
        placed_quantity=_quantity(amount) if amount is not None else None,
        placed_total=_quantity(total),
        remaining_quantity=_quantity(target - total),
    )


def next_refill(
    command: RefillCommand,
    previous: RefillEvent | None,
    line: KanbanSupply | None = None,
    *,
    card: KanbanCard | None = None,
):
    """One open signal per card, including a paired bin. A closed cycle fences delayed requests."""
    current = previous.event if previous else "0"
    active = previous and previous.state in ("requested", "reordered")
    if active and command.action == "request":
        return previous
    if current != command.expected_event:
        raise LeanConflict("stale_lean")
    event = str(int(current) + 1)
    if command.action == "request":
        return RefillEvent(
            event=event,
            request=event,
            state="requested",
            reference=None,
            expected_date=None,
            reason=None,
            **_progress(card, None, command),
        )
    if not active or (command.action == "reorder" and previous.state != "requested"):
        raise LeanConflict("lean_transition")
    if command.line and not line:
        raise LeanConflict("kanban_supply")
    if previous.line and command.action == "update_supply" and not line:
        # A typed date or note cannot detach a verified line and free it for a second live pull.
        raise LeanConflict("kanban_supply")
    if line:
        reference = f"PO {line.po_number} · line {line.line_number}"
        expected_date = line.expected_date
    else:
        reference = command.reference or previous.reference
        expected_date = command.expected_date or previous.expected_date
    if command.action == "update_supply":
        if previous.state != "reordered":
            raise LeanConflict("lean_transition")
        if (reference, expected_date) == (previous.reference, previous.expected_date) and (
            not line or previous.line == line
        ):
            return previous
    progress = _progress(card, previous, command)
    state = {"reorder": "reordered", "update_supply": "reordered", "refill": "refilled", "cancel": "cancelled"}[
        command.action
    ]
    if command.action == "refill" and progress and progress["remaining_quantity"] != "0":
        state = previous.state
    return RefillEvent(
        event=event,
        request=previous.request,
        state=state,
        supply_updated=command.action == "update_supply",
        reference=reference,
        expected_date=expected_date,
        line=line or previous.line,
        reason=command.reason,
        **progress,
    )

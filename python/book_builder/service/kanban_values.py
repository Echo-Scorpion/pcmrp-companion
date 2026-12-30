"""Kanban-only values. Scan codes are lookup keys, never contact details or credentials."""

import re
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from .api_contract import Cursor, Revision
from .lean_values import LeanBody, LeanDate, LeanId, LeanLabel, LeanQuantity, LeanVersion
from .personal_language import AdditionalLanguage, LanguageChoice
from .policy_values import Model

KanbanSize = Literal["credit", "a6", "a5", "a4", "compact", "standard", "large"]
KanbanLayout = Literal["pull", "bin", "both", "first", "second", "back"]
KanbanTemplate = Literal["standard", "write_on"]
KanbanColor = Literal["auto", "blue", "amber", "green", "red", "violet", "black"]
KanbanTarget = Literal["refill", "procedure", "procedure2", "supplier", "supplier2"]
KanbanPrintStatus = Literal["due", "queued", "printed", "placed"]
KanbanPrintAction = Literal["queue", "unqueue", "printed", "place"]
KanbanDecision = Literal["approve", "return", "withdraw"]
KanbanCardKeys = Annotated[tuple[LeanVersion, ...], Field(min_length=1, max_length=50)]
KanbanHeading = Annotated[LeanLabel, Field(max_length=24)]
# Absent additions must not change old serialized approvals, policy values or command receipts.
OptionalHeading = Annotated[KanbanHeading | None, Field(exclude_if=lambda value: value is None)]
OptionalCustom = Annotated[LeanLabel, Field(max_length=25)]
KanbanTag = Annotated[LeanLabel, Field(max_length=28, pattern=r"^[^,]+$")]


def _unique(values):
    if len({value.casefold() for value in values}) != len(values):
        raise ValueError("Use each tag, link or address once")
    return values


KanbanTags = Annotated[tuple[KanbanTag, ...], Field(max_length=8), AfterValidator(_unique)]


class KanbanHeadings(Model):
    trigger: KanbanHeading = "When this many remain"
    refill: KanbanHeading = "Replenish this many"
    source: KanbanHeading = "From"
    purchase: KanbanHeading = "Purchase"
    part: OptionalHeading = None
    description: OptionalHeading = None
    location: OptionalHeading = None
    lead: OptionalHeading = None
    item: OptionalHeading = None
    price: OptionalHeading = None
    freight: OptionalHeading = None
    ordered: OptionalHeading = None
    order_number: OptionalHeading = None
    delivery: OptionalHeading = None
    requested: OptionalHeading = None
    job: OptionalHeading = None
    refilled: OptionalHeading = None
    custom_1: OptionalHeading = None
    custom_2: OptionalHeading = None

    @model_validator(mode="after")
    def distinguish_counts(self):
        if self.trigger.casefold() == self.refill.casefold():
            raise ValueError("Use different labels for the trigger and refill")
        return self


def _contrast(color, text):
    # Relative luminance in sRGB, also used by the local print proof.
    def channel(offset):
        value = int(color[offset : offset + 2], 16) / 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
    return (luminance + 0.05) / 0.05 if text == "black" else 1.05 / (luminance + 0.05)


class KanbanDesign(Model):
    template: KanbanTemplate = "standard"
    color: KanbanColor = "auto"
    qr_target: KanbanTarget = "refill"
    tags: KanbanTags = ()
    headings: KanbanHeadings | None = None
    item_code: Annotated[LeanLabel, Field(max_length=36)] | None = None
    barcode: Annotated[str, Field(pattern=r"^[A-Z0-9][A-Z0-9 .$/+%-]{0,17}$")] | None = None
    # The legacy field always means Code 39. A separate, optional value avoids
    # changing its casing or asking an older renderer to draw Code 128 as 39.
    code128: Annotated[str, Field(pattern=r"^[ -~]{1,20}$")] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    barcode_on_bins: bool = Field(default=False, exclude_if=lambda value: not value)
    custom_field_1: OptionalCustom | None = Field(default=None, exclude_if=lambda v: v is None)
    custom_field_2: OptionalCustom | None = Field(default=None, exclude_if=lambda v: v is None)
    print_language: LanguageChoice | AdditionalLanguage | None = Field(default=None, exclude_if=lambda v: v is None)
    header_color: Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    header_text_color: Literal["black", "white"] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def readable_header(self):
        if self.header_text_color and (
            not self.header_color or _contrast(self.header_color, self.header_text_color) < 4.5
        ):
            raise ValueError("Choose a legible text color or let the card choose automatically")
        return self

    @model_validator(mode="after")
    def barcode_choice(self):
        if self.code128 is not None and (self.barcode or not self.code128.strip()):
            raise ValueError("Use one printable barcode per design")
        if self.barcode_on_bins and not (self.barcode or self.code128):
            raise ValueError("Enter a barcode before showing it on bin labels")
        return self


def _https(value):
    parts = urlsplit(value)
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or "\\" in value
        or not value.isascii()
        or not value.isprintable()
        or " " in value
        or (parts.port is not None and parts.port <= 0)
        or not re.fullmatch(r"[a-zA-Z0-9.-]+", parts.hostname)
    ):
        raise ValueError("Use a complete HTTPS link without credentials")
    return value


KanbanURL = Annotated[str, Field(max_length=512), AfterValidator(_https)]
KanbanEmail = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=160),
    Field(pattern=r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}$"),
]
KanbanEmails = Annotated[tuple[KanbanEmail, ...], Field(max_length=8)]
KanbanMore = Annotated[tuple[KanbanEmail, ...], Field(max_length=7, exclude_if=lambda v: not v)]


def _plain_mail(text):
    if (
        not text.strip()
        or "@" in text
        or not text.replace("\n", "").isprintable()
        or re.search(r"(?im)^\s*(?:to|cc|bcc|from|reply-to|subject)\s*:", text)
    ):
        raise ValueError("Use plain text without addresses or email headers")
    return text


KanbanSubject = Annotated[str, Field(max_length=255, pattern=r"^[^\n\r]+$"), AfterValidator(_plain_mail)]
KanbanMessage = Annotated[str, Field(max_length=1000), AfterValidator(_plain_mail)]


class KanbanSecondEmail(Model):
    email: KanbanEmail
    to_more: KanbanMore = ()
    cc: KanbanEmails = ()
    bcc: KanbanEmails = ()
    subject: KanbanSubject | None = Field(default=None, exclude_if=lambda value: value is None)
    message: KanbanMessage | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct(self):
        _unique((self.email, *self.to_more, *self.cc, *self.bcc))
        return self


class KanbanSupplier(Model):
    links: Annotated[tuple[KanbanURL, ...], Field(max_length=2), AfterValidator(_unique)] = ()
    email: KanbanEmail | None = None
    cc: KanbanEmails = ()
    bcc: KanbanEmails = ()
    price: LeanQuantity | None = None
    carriage: LeanQuantity | None = None
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] | None = None
    to_more: KanbanMore = ()
    subject: KanbanSubject | None = Field(default=None, exclude_if=lambda value: value is None)
    message: KanbanMessage | None = Field(default=None, exclude_if=lambda value: value is None)
    second_email: KanbanSecondEmail | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def terms(self):
        if self.email:
            _unique((self.email, *self.to_more, *self.cc, *self.bcc))
        elif self.cc or self.bcc or self.to_more or self.subject or self.message or self.second_email:
            raise ValueError("Add a primary address before copies")
        if bool(self.price or self.carriage) != bool(self.currency):
            raise ValueError("Specify the currency of the quoted price or carriage")
        if not (self.links or self.email or self.currency):
            raise ValueError("Add a link, an address or a price")
        return self


class KanbanPolicy(Model):
    approval_required: bool = False
    operator_actions: Literal["view", "request", "confirm"] = "confirm"
    private_tags: KanbanTags = ()
    headings: KanbanHeadings = KanbanHeadings()


class KanbanCatalog(Model):
    """Bounded supervisor lookup. Card history and buyer access keep their own checks."""

    part_description: Annotated[LeanLabel, Field(max_length=50)] | None = None
    created_by: LeanLabel | None = None
    created_from: LeanDate | None = None
    created_to: LeanDate | None = None
    updated_from: LeanDate | None = None
    updated_to: LeanDate | None = None
    sort: (
        Literal[
            "card_id", "name", "company_part_number", "supplier_part_number", "created_at", "updated_at", "created_by"
        ]
        | None
    ) = None
    direction: Literal["asc", "desc"] | None = None
    per_page: Annotated[int, Field(ge=1, le=100)] = 20

    @model_validator(mode="after")
    def dates(self):
        for start, end in ((self.created_from, self.created_to), (self.updated_from, self.updated_to)):
            if start and end and start > end:
                raise ValueError("Choose an ending day on or after the starting day")
        return self


class KanbanOrigin(Model):
    created_at: str
    created_by: str | None


class KanbanSettingsChange(LeanBody):
    expected_revision: Cursor
    policy: KanbanPolicy


class KanbanAccess(Model):
    revision: Cursor
    can_request: bool
    can_confirm: bool
    can_configure: bool
    policy: KanbanPolicy | None = None
    restricted_tags: tuple[KanbanTag, ...] = Field(default=(), exclude_if=lambda value: not value)


class KanbanReview(LeanBody):
    submission: Revision
    decision: KanbanDecision
    note: LeanLabel


class KanbanPatch(Model):
    """Omitted values and null leave fields alone. An empty list clears tags."""

    area: LeanLabel | None = None
    bin: LeanLabel | None = None
    source: LeanLabel | None = None
    trigger: LeanQuantity | None = None
    refill: LeanQuantity | None = None
    order_quantity: LeanQuantity | None = None
    order_unit: Annotated[LeanLabel, Field(max_length=12)] | None = None
    lead_days: Annotated[int, Field(ge=0, le=3650)] | None = None
    tags: KanbanTags | None = None
    color: KanbanColor | None = None
    headings: KanbanHeadings | None = None
    template: KanbanTemplate | None = None
    qr_target: KanbanTarget | None = None
    supplier: KanbanSupplier | None = None
    clear_supplier: Literal[True] | None = None
    # Omit absent additions from receipts for commands saved before batch type changes.
    description: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    clear_description: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    source_kind: Literal["buy", "make", "move"] | None = Field(default=None, exclude_if=lambda value: value is None)
    second_bin: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    clear_second_bin: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_change(self):
        if not self.model_dump(exclude_none=True):
            raise ValueError("Choose at least one change")
        if self.clear_supplier and self.supplier:
            raise ValueError("Choose to clear or replace the supplier terms")
        if self.clear_second_bin and self.second_bin:
            raise ValueError("Choose to clear or replace the second bin")
        if self.clear_description and self.description:
            raise ValueError("Choose to clear or replace the description")
        if self.source_kind in ("make", "move") and (
            self.order_quantity or self.order_unit or self.supplier or self.qr_target in ("supplier", "supplier2")
        ):
            raise ValueError("Purchase quantities and supplier details require a Buy card")
        return self


class KanbanBulk(LeanBody):
    cards: Annotated[tuple[LeanVersion, ...], Field(min_length=1, max_length=100)]
    patch: KanbanPatch
    note: LeanLabel
    expected_policy: Cursor | None = None
    # A reviewed mode opts into exact per-card results. Omit for old command digests.
    expected_review: bool | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct(self):
        if len({item.key for item in self.cards}) != len(self.cards):
            raise ValueError("Select each card once")
        if self.expected_review is not None and self.expected_policy is None:
            raise ValueError("Include the reviewed policy revision")
        return self


class KanbanLineKey(Model):
    order_id: Revision
    revision: Revision
    line_id: UUID


class KanbanSupply(KanbanLineKey):
    po_number: str
    line_number: int
    supplier: str
    open_quantity: str
    stock_unit: str
    expected_date: LeanDate | None
    promised_date: LeanDate | None = None
    split: bool
    linked_card: LeanId | None = None

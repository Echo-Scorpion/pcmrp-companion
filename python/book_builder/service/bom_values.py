"""Engineering edits to individual BOM occurrences, independently of Production Planning."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Digest, ServiceContext
from .part_ecn_values import EcnId
from .policy_values import Model, PartNumber


class EngineeringBomLine(Model):
    line_id: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")]
    part_number: PartNumber
    item_number: str
    quantity: float
    reference: str
    effective_from: str | None
    effective_to: str | None

    @model_validator(mode="after")
    def database_text(self):
        if any(
            "\0" in value
            for value in (self.item_number, self.reference, self.effective_from or "", self.effective_to or "")
        ):
            raise ValueError("A BOM field contains a null character")
        return self


class ComponentRequest(Model):
    """An unreleased component, scoped to an Engineering preliminary only."""

    kind: Literal["part", "bom"]
    proposal_id: EcnId | None = None

    @model_validator(mode="after")
    def matches_request(self):
        if (self.kind == "part") != (self.proposal_id is not None):
            raise ValueError("A part needs its saved proposal identifier")
        return self


class EngineeringBomDisplayLine(EngineeringBomLine):
    description: str
    unit: str
    has_children: bool
    part_category: str = ""
    part_kind: str = ""
    component_request: ComponentRequest | None = None
    component_requirement: Literal["approval", "capture", "changed"] | None = None


def native_note(value):
    if any(ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in value):
        raise ValueError("Native routing comments use printable Windows-1252 text")
    try:
        value.encode("cp1252")
    except UnicodeEncodeError as exc:
        raise ValueError("Native routing comments use Windows-1252") from exc
    return value.rstrip(" ")


RoutingSlots = Annotated[
    tuple[Annotated[str, Field(max_length=78), AfterValidator(native_note)], ...], Field(min_length=20, max_length=20)
]


class RoutingEdit(Model):
    expected_fingerprint: Digest
    slots: RoutingSlots


class RoutingSource(Model):
    state: Literal["available", "unavailable", "ambiguous"]
    fingerprint: Digest | None
    records: tuple[tuple[str, ...], ...]


class OpenEngineeringBom(Model):
    parent_part_number: PartNumber


class UnitConfirmation(Model):
    from_unit: Annotated[str, Field(min_length=1, max_length=128)]
    to_unit: Annotated[str, Field(min_length=1, max_length=128)]
    quantity: float
    ratio: Annotated[float, Field(gt=0)] | None = None


class BomCopyOrigin(Model):
    source_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    source_fingerprint: Digest
    preliminary_revision: Annotated[int, Field(ge=0)]
    selected_line_ids: Annotated[tuple[str, ...], Field(min_length=1)]
    target_line_ids: tuple[str, ...] | None = None
    mode: Literal["append", "replace"]

    @model_validator(mode="after")
    def selection(self):
        selected = self.selected_line_ids
        if (
            len(set(selected)) != len(selected)
            or self.target_line_ids is not None
            and (len(self.target_line_ids) != len(selected) or len(set(self.target_line_ids)) != len(selected))
        ):
            raise ValueError("A copied occurrence must be individually identifiable")
        return self


class SaveEngineeringBom(OpenEngineeringBom):
    declined_through: Annotated[int, Field(ge=1, le=2147483646)] | None = None
    save_description: Annotated[str, Field(max_length=2000, pattern=r"^[^\x00]*$")] = ""
    routing_edit: RoutingEdit | None = None
    copy_origins: tuple[BomCopyOrigin, ...] = ()
    unit_confirmations: dict[str, UnitConfirmation] = Field(default_factory=dict)
    component_requests: dict[PartNumber, ComponentRequest] = Field(default_factory=dict)
    expected_context: ServiceContext
    header_comment: Annotated[str, Field(max_length=16384, pattern=r"^[^\x00]*$")] | None = None
    source_fingerprint: Digest
    expected_revision: Annotated[int, Field(ge=0, le=2147483646)]
    lines: tuple[EngineeringBomLine, ...]

    @model_validator(mode="after")
    def unique_occurrences(self):
        if len({row.line_id for row in self.lines}) != len(self.lines):
            raise ValueError("Each BOM occurrence needs a distinct line identifier")
        return self


class PreliminaryBom(Model):
    revision_label: str = ""
    routing_edit: RoutingEdit | None = None
    header_comment: str = ""
    revision: int
    source_fingerprint: Digest
    saved_at: datetime
    actor_sid: str
    lines: tuple[EngineeringBomDisplayLine, ...]


class NativeBomRelease(Model):
    revision_label: str = ""
    revision: int
    operation_id: str
    state: Literal["awaiting_capture", "captured", "changed_after_release"]


class EngineeringBom(Model):
    declined_through: int | None = Field(default=None, exclude_if=lambda value: value is None)
    review_queue_available: bool = False
    new_design: bool = False
    native_release: NativeBomRelease | None = None
    source_routing: RoutingSource | None = None
    unit: str = ""
    source_comment: str = ""
    part_category: str = ""
    part_kind: str = ""
    parent_part_number: PartNumber
    description: str
    source_revision: str
    source_fingerprint: Digest
    source_lines: tuple[EngineeringBomDisplayLine, ...]
    draft: PreliminaryBom | None


class EngineeringBomResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    bom: EngineeringBom


BOM_ROUTES = (
    ("/engineering/bom/open", "openEngineeringBom", OpenEngineeringBom, EngineeringBomResponse),
    ("/engineering/bom/save", "saveEngineeringBomDraft", SaveEngineeringBom, EngineeringBomResponse),
)

"""The dated engineering projection and optional company-wide planning comparison."""

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest, ServiceContext
from .bom_values import EngineeringBomLine
from .policy_values import Model, PartNumber

StructureLevels = Annotated[int, Field(ge=1, le=128)] | Literal["all"]
ExactUsage = Annotated[str, Field(max_length=80, pattern=r"^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d{1,3})?$")]


class BomBranchChoice(Model):
    occurrence_path: Annotated[tuple[str, ...], Field(min_length=1, max_length=128)]
    part_number: PartNumber
    revision: Annotated[int, Field(ge=0, le=2147483646)]


class MaterialScenario(Model):
    """Private worker input. Effective component, quantity and item only, never a draft or its notes."""

    lines: dict[str, tuple[tuple[str, float, str], ...]]


class BomAnalysisQuery(Model):
    mode: Literal["structure", "find", "where_used", "planning"]
    # A bounded occurrence list needs neither a second walk of the original
    # revision nor a material plan. Omit this for the usual comparison.
    structure_levels: StructureLevels | None = None
    # Only for unsaved editor values that cannot round-trip through a float.
    structure_usage: dict[str, ExactUsage] = Field(default_factory=dict, max_length=20000)
    replacement_part: PartNumber | None = None
    parent_part_number: PartNumber
    source_fingerprint: Digest | None = None
    editor_revision: Annotated[int, Field(ge=1, le=2147483646)] | None = None
    lines: tuple[EngineeringBomLine, ...] | None = None
    as_of: date | None = None
    build_quantity: Annotated[float, Field(gt=0, le=1000000)] = 1
    use_child_drafts: bool = False
    branch_choices: Annotated[tuple[BomBranchChoice, ...], Field(max_length=1000)] = ()

    @model_validator(mode="after")
    def validate_edit(self):
        if self.structure_levels is not None and self.mode != "structure":
            raise ValueError("Choose levels only for a structural report")
        if self.structure_usage:
            entered = {row.line_id: row.quantity for row in self.lines or ()}
            if self.structure_levels is None or any(
                float(value) != entered.get(key) or abs(Decimal(value).adjusted()) > 308
                for key, value in self.structure_usage.items()
            ):
                raise ValueError("Exact usage must match a working structure line")
        if self.replacement_part and (
            self.mode != "where_used" or self.lines is not None or self.replacement_part == self.parent_part_number
        ):
            raise ValueError("Compare a different replacement against saved occurrences")
        if self.editor_revision and not self.source_fingerprint:
            raise ValueError("The displayed Preliminary needs its current source fingerprint")
        if len({r.occurrence_path for r in self.branch_choices}) != len(self.branch_choices):
            raise ValueError("Choose each occurrence version once")
        if self.branch_choices and self.mode not in ("structure", "find"):
            raise ValueError("Occurrence versions apply only to structural reports")
        if self.lines is not None and (
            not self.source_fingerprint or len({r.line_id for r in self.lines}) != len(self.lines)
        ):
            raise ValueError("Edited lines require a source fingerprint and distinct occurrences")
        return self


class StructuralLine(Model):
    position: int
    position_path: tuple[int, ...]
    path: tuple[str, ...]
    occurrence_path: tuple[str, ...]
    part_number: str
    description: str
    unit: str
    category: str
    quantity: float
    extended: float
    extended_text: str = ""
    review: str = ""
    item_number: str
    reference: str
    effective_from: str | None
    effective_to: str | None
    revision: str


class StructureTotal(Model):
    part_number: str
    unit: str
    before: float
    after: float


class OccurrenceChange(Model):
    change: Literal["added", "removed", "edited", "moved"]
    before: StructuralLine | None
    after: StructuralLine | None
    fields: tuple[str, ...]


class UsedByParent(Model):
    stale_reason: str = ""
    source_revision: str = ""
    preliminary_revision: int = 0
    effective_from: str | None = None
    effective_to: str | None = None
    part_number: str
    line_id: str
    item_number: str
    quantity: float
    unit: str
    reference: str


class UsedByPath(Model):
    path: tuple[str, ...]
    sales_orders: tuple[str, ...]
    aerial: bool


class MaterialPosition(Model):
    recommendation: str = ""
    order_demand: float
    shelf_demand: float
    planning_eligible_on_hand: float
    open_purchase_supply: float
    to_make: float
    method: str


class MaterialChange(Model):
    part_number: str
    description: str = ""
    category: str = ""
    unit: str = ""
    before: MaterialPosition
    after: MaterialPosition


class BomAnalysis(Model):
    structure_levels: StructureLevels | None = None
    structure_count: int | None = None
    comparison: Digest | None = None
    replacement_unit: str = ""
    review_status: str = ""
    effective_date: str | None = None
    parent_part_number: str
    as_of: str
    build_quantity: float
    mode: Literal["structure", "find", "where_used", "planning"]
    rows: tuple[StructuralLine, ...] = ()
    totals: tuple[StructureTotal, ...] = ()
    changes: tuple[OccurrenceChange, ...] = ()
    parents: tuple[UsedByParent, ...] = ()
    paths: tuple[UsedByPath, ...] = ()
    part_descriptions: dict[str, str] = Field(default_factory=dict)
    materials: tuple[MaterialChange, ...] = ()
    warnings: tuple[str, ...] = ()


class BomAnalysisReply(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    analysis: BomAnalysis


ANALYSIS_ROUTES = (("/engineering/bom/analysis", "readEngineeringBomAnalysis", BomAnalysisQuery, BomAnalysisReply),)

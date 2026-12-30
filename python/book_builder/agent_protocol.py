"""Closed values shared with the local MCP adapter. No service, storage or authentication imports."""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator

MAX_ITEMS = 10
MAX_ANSWER_BYTES = 24 * 1024
MAX_CALL_BYTES = 2048
MAX_SECONDS = 600
ShopTool = Literal["find_procedures", "procedure_steps", "skills_coverage", "kanban_card"]
ToolName = Literal["find_inventory", "part_details", "explain_demand", "work_order_components", ShopTool]


class AgentValue(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True, allow_inf_nan=False)


def _request_id(value: str):
    if not UUID(value).int or str(UUID(value)) != value:
        raise ValueError("Expected a nonzero canonical UUID")
    return value


AgentId = Annotated[str, Field(json_schema_extra={"format": "uuid"}), AfterValidator(_request_id)]
Generation = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def _term(value: str):
    if value.strip() != value or ".." in value or "//" in value:
        raise ValueError("Expected a part number or inventory term")
    return value


# No wildcards, paths, control characters or unbounded search. Fractions are common in part descriptions.
Term = Annotated[str, Field(max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9 #&()+,./_-]*$"), AfterValidator(_term)]
RecordKey = Annotated[str, Field(min_length=1, max_length=256, pattern=r"^[^\x00-\x1f\x7f]+$")]
ItemCount = Annotated[int, Field(ge=0)]
StockUnit = Annotated[
    Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[^\x00-\x1f\x7f]+$")] | None,
    Field(description="Stock unit for all inventory quantities on this record. Null means unknown."),
]


class AgentFind(AgentValue):
    tool: Literal["find_inventory"]
    query: Annotated[Term, Field(min_length=2)]


class _ByPart(AgentValue):
    part_number: Term
    generation_id: Generation | None = Field(default=None, description="Optionally require this source generation.")


class AgentPart(_ByPart):
    tool: Literal["part_details"]


class AgentDemand(_ByPart):
    tool: Literal["explain_demand"]


class AgentWork(_ByPart):
    tool: Literal["work_order_components"]


def _revision(value):
    if int(value) > 0x7FFFFFFFFFFFFFFF:
        raise ValueError("Revision exceeds the service limit")
    return value


ShopKey = Annotated[str, Field(pattern=r"^[A-Z0-9][A-Z0-9._-]{0,30}$")]
ShopRevision = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}$"), AfterValidator(_revision)]
StepNumber = Annotated[int, Field(ge=1, le=40)]


class AgentFindProcedures(AgentValue):
    tool: Literal["find_procedures"]
    query: Annotated[Term, Field(min_length=2)]


class AgentProcedureSteps(AgentValue):
    tool: Literal["procedure_steps"]
    procedure_id: ShopKey
    revision: ShopRevision
    start_step: StepNumber = 1


class AgentSkillsCoverage(AgentValue):
    tool: Literal["skills_coverage"]
    skill_id: ShopKey


class AgentKanbanCard(AgentValue):
    tool: Literal["kanban_card"]
    card_id: ShopKey


ShopQuery = AgentFindProcedures | AgentProcedureSteps | AgentSkillsCoverage | AgentKanbanCard
AgentQuery = Annotated[AgentFind | AgentPart | AgentDemand | AgentWork | ShopQuery, Field(discriminator="tool")]


class AgentCall(AgentValue):
    request_id: AgentId
    query: AgentQuery


class AgentSource(AgentValue):
    generation_id: Generation
    policy_revision: Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}$")]
    business_date: date
    last_load: Annotated[str, Field(max_length=64)] | None
    is_stale: bool
    offline: bool


class AgentItem(AgentValue):
    part_number: RecordKey
    description: Annotated[str, Field(max_length=160)] | None
    part_type: Annotated[str, Field(max_length=256)]
    stock_unit: StockUnit
    on_hand: float | None


def _check_page(total, truncated, rows):
    if total < len(rows) or truncated != (total > len(rows)):
        raise ValueError("Inventory page count does not match the rows shared")


class AgentMatches(AgentValue):
    tool: Literal["find_inventory"]
    screen: Literal["Inventory"] = "Inventory"
    items: Annotated[tuple[AgentItem, ...], Field(max_length=MAX_ITEMS)]
    total: ItemCount
    truncated: bool

    @model_validator(mode="after")
    def consistent_page(self):
        _check_page(self.total, self.truncated, self.items)
        return self


class AgentPartDetails(AgentItem):
    tool: Literal["part_details"]
    screen: Literal["Inventory"] = "Inventory"
    available: float
    lead_days: float
    lead_source: Literal["override", "pcmrp", "type_default", "global_default"]


class AgentDemandLine(AgentValue):
    demand_id: RecordKey
    need_by_date: date | None
    stock_unit: StockUnit
    quantity: float
    kind: Literal["order", "minimum_stock", "inventory_deficit", "other"]


class AgentDemandDetails(AgentValue):
    tool: Literal["explain_demand"]
    screen: Literal["Inventory · Demand"] = "Inventory · Demand"
    part_number: RecordKey
    stock_unit: StockUnit
    system_demand: float
    planning_eligible_on_hand: float
    allocated_supply: float
    inventory_deficit: float
    net_needed: float
    demands: Annotated[tuple[AgentDemandLine, ...], Field(max_length=MAX_ITEMS)]
    total: ItemCount
    truncated: bool

    @model_validator(mode="after")
    def consistent_page(self):
        _check_page(self.total, self.truncated, self.demands)
        if any(row.stock_unit != self.stock_unit for row in self.demands):
            raise ValueError("Demand quantities must use the requested part's stock unit")
        return self


class AgentComponent(AgentValue):
    line: Annotated[int, Field(ge=1, le=MAX_ITEMS)]
    part_number: RecordKey
    description: Annotated[str, Field(max_length=160)]
    stock_unit: StockUnit
    quantity_per: float = Field(description="Component stock units per one parent assembly stock unit.")
    on_hand: float


class AgentWorkDetails(AgentValue):
    tool: Literal["work_order_components"]
    screen: Literal["Individual Work Orders · Components"] = "Individual Work Orders · Components"
    part_number: RecordKey
    assembly_stock_unit: StockUnit
    components: Annotated[tuple[AgentComponent, ...], Field(max_length=MAX_ITEMS)]
    total: ItemCount
    truncated: bool

    @model_validator(mode="after")
    def consistent_page(self):
        _check_page(self.total, self.truncated, self.components)
        if any(row.line != line for line, row in enumerate(self.components, 1)):
            raise ValueError("Component line numbers must follow the displayed order")
        return self


class AgentAnswer(AgentValue):
    source: AgentSource
    quantity_basis: Literal["inventory units"] = "inventory units"
    records: Annotated[
        AgentMatches | AgentPartDetails | AgentDemandDetails | AgentWorkDetails, Field(discriminator="tool")
    ]


ShopLabel = Annotated[str, Field(min_length=1, max_length=96)]
StepText = Annotated[str, Field(min_length=1, max_length=1200)]
ShopQuantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,8})(\.[0-9]{1,3})?$")]


class AgentShopSource(AgentValue):
    observed_at: AwareDatetime


class AgentProcedure(AgentValue):
    procedure_id: ShopKey
    revision: ShopRevision
    title: ShopLabel
    station: ShopLabel


class AgentProcedures(AgentValue):
    tool: Literal["find_procedures"] = "find_procedures"
    screen: Literal["Procedures"] = "Procedures"
    items: Annotated[tuple[AgentProcedure, ...], Field(max_length=MAX_ITEMS)]
    truncated: bool


class AgentStep(AgentValue):
    number: StepNumber
    title: ShopLabel
    instruction: StepText
    expected: StepText
    warning: StepText | None
    critical: bool
    has_media: bool
    has_check: bool
    has_link: bool


class AgentProcedurePage(AgentProcedure):
    tool: Literal["procedure_steps"] = "procedure_steps"
    screen: Literal["Procedures"] = "Procedures"
    language: Annotated[str, Field(pattern=r"^[a-z]{2,3}(-[A-Z]{2})?$")]
    steps: Annotated[tuple[AgentStep, ...], Field(min_length=1, max_length=MAX_ITEMS)]
    total: StepNumber
    next_step: StepNumber | None

    @model_validator(mode="after")
    def contiguous(self):
        start = self.steps[0].number
        last = self.steps[-1].number
        if (
            any(step.number != i for i, step in enumerate(self.steps, start))
            or last > self.total
            or self.next_step != (last + 1 if last < self.total else None)
        ):
            raise ValueError("Procedure page is incomplete")
        return self


class AgentCoverage(AgentValue):
    tool: Literal["skills_coverage"] = "skills_coverage"
    screen: Literal["Skills"] = "Skills"
    skill_id: ShopKey
    targets: ItemCount
    current: ItemCount
    gaps: ItemCount

    @model_validator(mode="after")
    def reconciled(self):
        if self.current + self.gaps != self.targets:
            raise ValueError("Skill totals do not match")
        return self


class AgentCard(AgentValue):
    tool: Literal["kanban_card"] = "kanban_card"
    screen: Literal["Kanban"] = "Kanban"
    card_id: ShopKey
    version: ShopRevision
    part_number: RecordKey
    area: ShopLabel
    bin: ShopLabel
    stock_unit: Annotated[str, Field(min_length=1, max_length=12)]
    trigger: ShopQuantity
    refill: ShopQuantity
    needs_label: bool


class AgentShopAnswer(AgentValue):
    source: AgentShopSource
    records: Annotated[AgentProcedures | AgentProcedurePage | AgentCoverage | AgentCard, Field(discriminator="tool")]


class AgentReply(AgentValue):
    request_id: AgentId
    answer: AgentAnswer | AgentShopAnswer | None
    error: Literal["denied", "not_found", "unavailable", "changed", "limited"] | None

    @model_validator(mode="after")
    def exactly_one_outcome(self):
        if (self.error is None) == (self.answer is None):
            raise ValueError("A reply must contain exactly one outcome")
        return self

    def matches(self, call: AgentCall):
        """A delayed or unrelated record cannot satisfy a different local request."""
        if self.request_id != call.request_id:
            return False
        if self.error is not None:
            return True
        query, records = call.query, self.answer.records
        if records.tool != query.tool:
            return False
        if isinstance(query, _ByPart):
            return records.part_number == query.part_number.upper() and (
                not query.generation_id or self.answer.source.generation_id == query.generation_id
            )
        if isinstance(query, AgentProcedureSteps):
            return (
                records.procedure_id == query.procedure_id
                and records.revision == query.revision
                and records.steps[0].number == query.start_step
            )
        if isinstance(query, AgentKanbanCard):
            return records.card_id == query.card_id
        if isinstance(query, AgentSkillsCoverage):
            return records.skill_id == query.skill_id
        return isinstance(query, (AgentFind, AgentFindProcedures))

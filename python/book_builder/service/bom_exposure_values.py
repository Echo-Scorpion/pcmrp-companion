"""What-if purchase balances. No command or supply assignment is created here."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest
from .bom_analysis_values import UsedByParent
from .policy_values import Model, PartNumber


class ReadSupplyExposure(Model):
    action: Literal["supply_exposure"]
    part_number: PartNumber
    source_fingerprint: Digest
    as_of: date
    omit: Annotated[tuple[UsedByParent, ...], Field(max_length=1000)] = ()

    @model_validator(mode="after")
    def unique_lines(self):
        if len({(p.part_number, p.line_id) for p in self.omit}) != len(self.omit):
            raise ValueError("Choose a direct occurrence only once")
        if any("\0" in p.part_number or "\0" in p.line_id for p in self.omit):
            raise ValueError("Invalid occurrence")
        return self


class ExposedPurchase(Model):
    supply_id: str
    status: str
    open_quantity: float
    available_date: str | None
    remaining: float
    peg: str | None
    counted: bool
    held: bool


class MaterialDemand(Model):
    reference: str
    parent: str
    sales_order: str
    quantity: float
    need_by: str | None
    kind: str


class SupplyExposure(Model):
    action: Literal["supply_exposure"]
    part_number: str
    unit: str
    as_of: str
    before_demand: float
    after_demand: float
    open_quantity: float
    possible_before: float
    possible_after: float
    aggregate_mismatch: bool
    purchases: tuple[ExposedPurchase, ...]
    demand: tuple[MaterialDemand, ...]

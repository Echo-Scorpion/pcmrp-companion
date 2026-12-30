"""Estimate only the dated purchased materials in an already displayed impact comparison."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .bom_analysis_values import BomAnalysisQuery, MaterialChange
from .bom_exposure_values import ExposedPurchase, MaterialDemand
from .policy_values import Model


class ReadMaterialEstimate(Model):
    action: Literal["material_estimate"]
    analysis: BomAnalysisQuery
    expected: Annotated[tuple[MaterialChange, ...], Field(min_length=1, max_length=500)]

    @model_validator(mode="after")
    def dated_comparison(self):
        if (
            self.analysis.mode != "planning"
            or not self.analysis.as_of
            or not self.analysis.source_fingerprint
            or len({change.part_number for change in self.expected}) != len(self.expected)
        ):
            raise ValueError("Select a dated material comparison")
        return self


class PackEstimate(Model):
    request_id: str
    revision: str
    supplier_id: str
    supplier_name: str
    recorded_date: str
    valid_until: str
    currency: str
    price: str
    basis: Literal["unit", "pack"]
    units_per_pack: str
    minimum_units: str | None
    discount_percent: str | None
    order_units: str
    stock_quantity: str
    extra: str
    total: str
    lead_days: int | None
    estimated_date: str | None
    days_late: int | None


class MaterialCost(Model):
    quantity: float
    offers: tuple[PackEstimate, ...]
    reasons: tuple[str, ...]


class MaterialCostChange(Model):
    part_number: str
    unit: str
    first_need: str | None
    demand: tuple[MaterialDemand, ...]
    purchases: tuple[ExposedPurchase, ...]
    before: MaterialCost
    after: MaterialCost


class MaterialEstimate(Model):
    action: Literal["material_estimate"]
    prices_visible: bool
    as_of: str
    rows: tuple[MaterialCostChange, ...]
    warnings: tuple[str, ...]

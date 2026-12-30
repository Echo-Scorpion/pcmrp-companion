"""Private calculation requests for resolved Report roots, never client quantities."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .policy_values import Identity, Model, PartNumber


class ProductionOrdersQuery(Model):
    aerials: Annotated[tuple[PartNumber, ...], Field(min_length=1, max_length=500)]
    sales_order: Annotated[tuple[Identity, ...], Field(max_length=500)] = ()
    # Accepted from earlier workers. Current membership follows the captured type registry.
    include_sub_assemblies: bool = False


class ReportScope(Model):
    aerials: Annotated[tuple[PartNumber, ...], Field(max_length=500)] = ()
    sales_order: Annotated[tuple[Identity, ...], Field(max_length=500)] = ()
    unit_types: Annotated[tuple[Literal["aerial", "kit", "part_order", "decal"], ...], Field(max_length=4)] = ()

    @model_validator(mode="after")
    def selected_scope(self):
        if not self.aerials and not self.sales_order:
            raise ValueError("A Report requires selected roots or Sales Orders")
        return self


class ReportScopeQuery(ReportScope):
    # Accepted from earlier workers alongside the retained scope fields.
    include_sub_assemblies: bool = False


class ReportPreparationQuery(ReportScope):
    visible_parts: Annotated[tuple[PartNumber, ...], Field(max_length=10000)] | None = None
    table_id: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")] | None = None
    filter_needs_only: bool = False
    filter_types: Annotated[tuple[Identity, ...], Field(max_length=500)] = ()
    # Descriptive history only. The explicit visible_parts remain the selection authority.
    filter_search: Annotated[str, Field(max_length=4096)] | None = None

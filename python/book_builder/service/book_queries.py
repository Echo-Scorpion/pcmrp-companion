"""Closed Production Book selections over pinned service inputs."""

from datetime import date
from typing import Annotated

from pydantic import AfterValidator, Field, model_validator

from .library_selection import GenerationIdentity, LibrarySelection
from .policy_values import Identity, Model, PartNumber

TypeFlags = Annotated[dict[Identity, bool], Field(max_length=500)]
SalesOrder = Annotated[Identity, AfterValidator(str.strip)]


class BookSections(Model):
    cover: bool | None = None
    checklist: bool | None = None
    top_level_bom: bool | None = None
    expanded_boms: bool | None = None
    shipout: bool | None = None
    shortage: bool | None = None
    bom_comments: bool | None = None
    production_orders_report: bool | None = None
    work_orders: TypeFlags | None = None
    shipout_types: TypeFlags | None = None


class BookPreparationQuery(Model):
    generation_id: GenerationIdentity
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    business_date: date
    library: LibrarySelection | None
    aerials: Annotated[tuple[PartNumber, ...], Field(max_length=500)] = ()
    sales_order: Annotated[tuple[SalesOrder, ...], Field(max_length=500)] = ()
    forced_work_order_part_numbers: Annotated[tuple[PartNumber, ...], Field(max_length=500)] = ()
    sections: BookSections

    @model_validator(mode="after")
    def selected_scope(self):
        if bool(self.aerials) == bool(self.sales_order):
            raise ValueError("Choose either Book roots or Sales Orders")
        for selected in (self.aerials, self.sales_order, self.forced_work_order_part_numbers):
            if len(selected) != len(set(selected)):
                raise ValueError("Book selections must be unique")
        return self

    def content(self) -> dict:
        """Return the existing renderer's content vocabulary and caller order."""
        return self.model_dump(
            mode="json",
            include={"aerials", "sales_order", "forced_work_order_part_numbers", "sections"},
            exclude_none=True,
        )

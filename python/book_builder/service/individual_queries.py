"""Closed manual Individual selection; storage paths are host-owned."""

from datetime import date
from typing import Annotated

from pydantic import Field, model_validator

from .library_selection import GenerationIdentity, LibrarySelection
from .policy_values import Identity, Model, PartNumber


class IndividualSeparateRequest(Model):
    """Explain a deliberate repeat without editing either captured quantity."""

    book_job_id: Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
    packet_number: Annotated[int, Field(ge=1, le=10000)]
    reason: Identity


class ManualWorkOrder(Model):
    part_number: PartNumber
    qty: Annotated[int, Field(ge=1)]


class IndividualPreparationQuery(Model):
    generation_id: GenerationIdentity
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    business_date: date
    library: LibrarySelection | None
    items: Annotated[tuple[ManualWorkOrder, ...], Field(min_length=1, max_length=500)]

    @model_validator(mode="after")
    def unique_roots(self):
        if len({item.part_number for item in self.items}) != len(self.items):
            raise ValueError("Individual roots must be unique and retain caller order")
        return self

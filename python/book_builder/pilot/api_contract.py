"""Closed values shared by the signed pilot operations."""

from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from book_builder.bridge_assertions import valid_sid

Revision = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}$")]


class Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


class ServiceContext(Model):
    instance_id: Annotated[str, Field(json_schema_extra={"format": "uuid"})]
    actor_sid: str

    @field_validator("instance_id")
    @classmethod
    def canonical_instance(cls, value):
        if str(UUID(value)) != value:
            raise ValueError("Invalid instance identity")
        return value

    @field_validator("actor_sid")
    @classmethod
    def canonical_actor(cls, value):
        if not valid_sid(value):
            raise ValueError("Invalid actor identity")
        return value


class ContextChanged(RuntimeError):
    pass

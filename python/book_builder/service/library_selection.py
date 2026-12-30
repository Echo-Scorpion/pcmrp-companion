"""Drawing library selection identities shared by readers and document workers."""

from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, Field

from .policy_values import Model


def _resource(value):
    parsed = UUID(value)
    if not parsed.int or str(parsed) != value:
        raise ValueError("Invalid library resource identity")
    return value


ResourceIdentity = Annotated[str, AfterValidator(_resource), Field(json_schema_extra={"format": "uuid"})]
GenerationIdentity = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class LibrarySelection(Model):
    resource_id: ResourceIdentity
    generation_id: GenerationIdentity

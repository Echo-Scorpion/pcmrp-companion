"""Part Type edits preserve references and never remove a source-owned name."""

from typing import Annotated
from uuid import UUID

from pydantic import Field, model_validator

from pcmrp.models import TicketType, canonical_sub_assembly_name

from .policy_values import WORKFLOW_FIELDS, Identity, Model, ShortageDestination, Sourcing, Text

Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
Order = Annotated[int, Field(ge=-1000000, le=1000000)]
Days = Annotated[int, Field(ge=0, le=3650)]


class TypeDefinition(Model):
    name: Identity
    color: Color
    description: Text = ""
    sort_order: Order = 0
    is_work_order: bool = False
    show_in_production_orders: bool = True
    show_in_shipout: bool = False
    default_lead_time_days: Days = 0
    sourcing: Sourcing = "auto"
    show_in_mrp: bool = True
    show_in_shortages: bool = True
    shortage_destination: ShortageDestination = "auto"


class TypePatch(Model):
    # Unspecified legacy fields (including nulls) are preserved exactly. Explicit
    # null is not an edit; removing a type has its own guarded command.
    new_name: Identity | None = None
    color: Color | None = None
    description: Text | None = None
    sort_order: Order | None = None
    is_work_order: bool | None = None
    show_in_production_orders: bool | None = None
    show_in_shipout: bool | None = None
    default_lead_time_days: Days | None = None
    sourcing: Sourcing | None = None
    show_in_mrp: bool | None = None
    show_in_shortages: bool | None = None
    shortage_destination: ShortageDestination | None = None

    @model_validator(mode="after")
    def supplied_values(self):
        values = self.model_dump(exclude_unset=True)
        if not values or any(value is None for value in values.values()):
            raise ValueError("Supply at least one non-null Part Type field")
        return self


class TypeCommand(Model):
    command_id: UUID
    expected_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]


class CreatePartType(TypeCommand):
    value: TypeDefinition


class UpdatePartType(TypeCommand):
    name: Identity
    changes: TypePatch


class DeletePartType(TypeCommand):
    name: Identity


def needs_source(command):
    return isinstance(command, DeletePartType) or (
        isinstance(command, UpdatePartType)
        and command.changes.new_name is not None
        and command.changes.new_name != command.name
    )


def apply_type_change(values, command, source_types):
    """Return a detached policy payload or a stable business rejection reason."""
    payload = values.model_dump()
    names = {row.name.strip().upper() for row in values.part_types}
    if isinstance(command, CreatePartType):
        row = command.value.model_dump(exclude=WORKFLOW_FIELDS) | {"is_builtin": False}
        row["name"] = canonical_sub_assembly_name(row["name"].strip().upper())
        if row["name"] in names:
            return None, "duplicate_part_type"
        payload["part_types"] += (row,)
        return payload, None
    row = next((row for row in values.part_types if row.name == command.name), None)
    if row is None:
        return None, "unknown_part_type"
    protected = row.is_builtin or row.name.strip().upper() in {item.value for item in TicketType}
    if isinstance(command, DeletePartType):
        if protected:
            return None, "builtin_part_type"
        if any(item.ticket_type == row.name for item in values.overrides):
            return None, "part_type_in_use"
        if row.name.strip().upper() in source_types:
            return None, "source_part_type_in_use"
        payload["part_types"] = tuple(item for item in payload["part_types"] if item["name"] != row.name)
        return payload, None
    changes = command.changes.model_dump(exclude_unset=True, exclude=WORKFLOW_FIELDS)
    new_name = changes.pop("new_name", row.name)
    if new_name != row.name:
        new_name = canonical_sub_assembly_name(new_name.strip().upper())
        if protected:
            return None, "builtin_part_type"
        if new_name != row.name.upper() and new_name in names:
            return None, "duplicate_part_type"
        if row.name.strip().upper() in source_types:
            return None, "source_part_type_in_use"
        # Even orphan overrides retain their other fields and their type link.
        payload["overrides"] = tuple(
            item | {"ticket_type": new_name} if item["ticket_type"] == row.name else item
            for item in payload["overrides"]
        )
    payload["part_types"] = tuple(
        item | changes | {"name": new_name} if item["name"] == row.name else item for item in payload["part_types"]
    )
    return payload, None

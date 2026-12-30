"""Immutable service policy values, retaining the existing Planning vocabulary."""

import json
from datetime import date
from hashlib import sha256
from types import MappingProxyType
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from pcmrp.models import TicketType, canonical_sub_assembly_name
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration


class Model(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True, allow_inf_nan=False)


def _identity(value):
    if not value.strip() or any(ord(char) < 32 for char in value):
        raise ValueError("Invalid policy identity")
    return value


def _boolean(value):
    # Captured SQLite policy uses 0/1; PostgreSQL uses bool. Null stays null.
    if type(value) is int and value in (0, 1):
        return bool(value)
    return value


Identity = Annotated[str, Field(min_length=1, max_length=256), AfterValidator(_identity)]
PartNumber = Annotated[Identity, AfterValidator(lambda value: value.strip().upper())]
Flag = Annotated[bool | None, BeforeValidator(_boolean)]
Text = Annotated[str, Field(max_length=16384)]
# PostgreSQL JSONB canonicalizes negative zero. Hash the same numeric value that
# will be read back, without changing fractional/nonpositive lead semantics.
LeadDays = Annotated[float, AfterValidator(lambda value: 0.0 if value == 0 else value)]
Sourcing = Literal["auto", "make", "buy"]
ShortageDestination = Literal[
    "auto",
    "inventory",
    "books",
    "reports",
    "work-orders",
    "shortages",
    "mrp",
    "drawings",
    "settings",
    "quotes",
    "bom-editor",
]
WORKFLOW_FIELDS = {"show_in_mrp", "show_in_shortages", "shortage_destination"}


class Override(Model):
    part_number: PartNumber
    ticket_type: Identity | None
    has_print: Flag
    print_file: Text | None
    locate: Text | None
    notes: Text | None
    is_raw_material: Flag


class PartType(Model):
    name: Identity
    color: Text | None
    description: Text | None
    sort_order: int | None
    is_work_order: Flag
    is_builtin: Flag
    show_in_production_orders: Flag
    show_in_shipout: Flag
    default_lead_time_days: int | None
    # Historical revisions must keep their exact encoded bytes and verified digest.
    sourcing: Sourcing = Field(default="auto", exclude_if=lambda value: value == "auto")
    show_in_mrp: bool = Field(default=True, exclude_if=lambda value: value is True)
    show_in_shortages: bool = Field(default=True, exclude_if=lambda value: value is True)
    shortage_destination: ShortageDestination = Field(default="auto", exclude_if=lambda value: value == "auto")


class LeadOverride(Model):
    part_number: PartNumber
    lead_days: LeadDays


class AcceptedArrival(Model):
    """Derived from an accepted, retained confirmation. No supplier prices or names."""

    order_id: Identity
    line_id: Identity
    supply_id: Identity
    part_number: PartNumber
    basis: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    day: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]
    quantity: Annotated[str, Field(pattern=r"^\d{1,16}(\.\d{1,9})?$")]

    @model_validator(mode="after")
    def calendar_date(self):
        date.fromisoformat(self.day)
        return self


class PolicyValues(Model):
    accepted_arrivals: tuple[AcceptedArrival, ...] = Field(
        default=(), max_length=20000, exclude_if=lambda value: not value
    )
    overrides: Annotated[tuple[Override, ...], Field(max_length=20000)]
    part_types: Annotated[tuple[PartType, ...], Field(min_length=1, max_length=20000)]
    lead_overrides: Annotated[tuple[LeadOverride, ...], Field(max_length=20000)]

    @model_validator(mode="after")
    def references(self):
        for rows, field in (
            (self.overrides, "part_number"),
            (self.part_types, "name"),
            (self.lead_overrides, "part_number"),
        ):
            keys = [getattr(row, field).strip().upper() for row in rows]
            if len(keys) != len(set(keys)):
                raise ValueError("Duplicate normalized policy identity")
        if len({(p.supply_id, p.day) for p in self.accepted_arrivals}) != len(self.accepted_arrivals):
            raise ValueError("Duplicate purchase arrival")
        names = {row.name for row in self.part_types}
        if any(row.ticket_type is not None and row.ticket_type not in names for row in self.overrides):
            raise ValueError("Policy references an unknown Part Type")
        if len(self.encoded()) > 16 * 1024 * 1024:
            raise ValueError("Policy exceeds the retained revision bound")
        return self

    @classmethod
    def from_revision(cls, encoded, *, previous=None):
        """Decode a full revision, sharing only identical, already validated scalar rows."""
        if previous is None or not previous.overrides:
            return cls.model_validate_json(encoded)
        payload = json.loads(encoded)
        if not isinstance(payload, dict) or not isinstance(payload.get("overrides"), list):
            return cls.model_validate_json(encoded)
        existing = {row.part_number: row for row in previous.overrides}
        for index, raw in enumerate(payload["overrides"]):
            if not isinstance(raw, dict) or not isinstance(raw.get("part_number"), str):
                continue
            prior = existing.get(raw["part_number"])
            if prior is None:
                continue
            # False, 0 and 0.0 compare equal. Only the exact types can skip
            # scalar validation. Validate new and changed rows as usual.
            fields = vars(prior)
            if raw == fields and all(type(value) is type(fields[key]) for key, value in raw.items()):
                payload["overrides"][index] = prior
        # Strict Python validation expects tuples for JSON arrays. This still
        # checks identities, references, counts and the entire canonical size.
        return cls.model_validate({k: tuple(v) if isinstance(v, list) else v for k, v in payload.items()})

    def encoded(self) -> bytes:
        # Validation, persistence and the isolated worker all use the same
        # canonical bytes. model_copy(update=...) carries cached attributes
        # forward, so compare every immutable tuple by identity before reuse.
        fields = tuple(getattr(self, key) for key in type(self).model_fields.keys())
        saved = self.__dict__.get("_serialization")
        if saved is not None and all(left is right for left, right in zip(saved[0], fields, strict=True)):
            return saved[1]
        data = json.dumps(self.model_dump(mode="json"), sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        if len(data) <= 2 * 1024 * 1024:
            object.__setattr__(self, "_serialization", (fields, data))
        return data

    @property
    def digest(self) -> str:
        return sha256(self.encoded()).hexdigest()

    def with_canonical_sub_assembly(self):
        """Resolve a retired name for active settings and calculations against pre-upgrade revisions."""
        name = TicketType.SUB_ASSEMBLY.value
        definitions = [row for row in self.part_types if canonical_sub_assembly_name(row.name) == name]
        if not definitions or len(definitions) == 1 and definitions[0].name == name:
            return self
        # A destination already in use owns its settings, including explicit false or null fields.
        retained = next((row for row in definitions if row.name.strip().upper() == name), definitions[0])
        payload = self.model_dump()
        payload["part_types"] = tuple(
            row | {"name": name} if row["name"] == retained.name else row
            for row in payload["part_types"]
            if row["name"] == retained.name or canonical_sub_assembly_name(row["name"]) != name
        )
        payload["overrides"] = tuple(
            row | {"ticket_type": name}
            if row["ticket_type"] and canonical_sub_assembly_name(row["ticket_type"]) == name
            else row
            for row in payload["overrides"]
        )
        return PolicyValues.model_validate(payload)

    def inputs(self) -> CompanionPlanningInputs:
        # The old schedules and Companion purchase rows remain inactive. The
        # source generation supplies purchases explicitly to canonical Planning.
        policy = self.with_canonical_sub_assembly().model_dump()
        return CompanionPlanningInputs(
            PlanningConfiguration(
                MappingProxyType({row["part_number"]: row for row in policy["overrides"]}),
                policy["part_types"],
                policy["lead_overrides"],
            ),
            (),
            (),
            policy.get("accepted_arrivals", ()),
        ).frozen_copy()

    @classmethod
    def from_configuration(cls, configuration: PlanningConfiguration):
        return cls.model_validate(
            {
                "overrides": tuple(dict(row) for row in configuration.overrides.values()),
                "part_types": tuple(dict(row) for row in configuration.part_types),
                "lead_overrides": tuple(dict(row) for row in configuration.lead_overrides),
            }
        )

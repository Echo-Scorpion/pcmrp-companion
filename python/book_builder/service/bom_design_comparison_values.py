"""Selections for a read-only comparison of independent Engineering BOMs."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Digest
from .bom_analysis_values import BomBranchChoice, StructuralLine
from .bom_values import EngineeringBomLine
from .policy_values import Model, PartNumber


class DesignSelection(Model):
    parent_part_number: PartNumber
    source_revision: Annotated[str, Field(max_length=256)]
    source_fingerprint: Digest
    revision: Annotated[int, Field(ge=0, le=2147483646)] = 0
    editor_revision: Annotated[int, Field(ge=1, le=2147483646)] | None = None
    working_lines: tuple[EngineeringBomLine, ...] | None = None
    use_child_drafts: bool = False
    branch_choices: Annotated[tuple[BomBranchChoice, ...], Field(max_length=1000)] = ()

    @model_validator(mode="after")
    def distinct(self):
        if self.editor_revision and self.working_lines is None:
            raise ValueError("An editor revision applies only to a working copy")
        if self.working_lines is not None:
            if self.revision or len({r.line_id for r in self.working_lines}) != len(self.working_lines):
                raise ValueError("Select a saved revision or a working list of distinct occurrences")
        if len({r.occurrence_path for r in self.branch_choices}) != len(self.branch_choices):
            raise ValueError("Choose each branch once")
        return self


class CompareDesigns(Model):
    action: Literal["compare_designs"]
    before: DesignSelection
    after: DesignSelection
    as_of: date | None = None
    build_quantity: Annotated[float, Field(gt=0, le=1000000)] = 1
    match: Literal["occurrence", "part", "item"]


class DesignPair(Model):
    parent_index: int | None
    change: Literal["unchanged", "changed", "added", "removed", "moved", "review"]
    reason: str
    before: StructuralLine | None
    after: StructuralLine | None
    fields: tuple[str, ...]


class DesignComparison(Model):
    action: Literal["compare_designs"]
    before_label: str
    after_label: str
    build_quantity: float
    as_of: str | None
    match: Literal["occurrence", "part", "item"]
    rows: tuple[DesignPair, ...]
    warnings: tuple[str, ...]

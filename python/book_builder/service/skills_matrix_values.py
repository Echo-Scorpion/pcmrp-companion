"""Closed contracts for shared Skills views. No achieved levels are writable here."""

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from book_builder.bridge_assertions import valid_sid

from .api_contract import Cursor, Revision
from .lean_skills import SkillCoverage
from .lean_values import LeanBody, LeanDate, LeanGrid, LeanId, LeanLabel, LeanOffset, LeanQuery, LeanResponse, LeanText
from .policy_values import Model
from .skills_evidence_values import SkillsEmployeeDetails
from .skills_item_values import SkillsItemLink, SkillsItemPreview, SkillsManual
from .skills_values import SkillsAccount, SkillsLevel


class SkillsMatrixRef(Model):
    matrix_id: LeanId
    version: Revision


class SkillsMatrixSkill(Model):
    skill_id: LeanId
    skill: LeanLabel


class SkillsMatrixChoice(SkillsMatrixSkill):
    procedure_id: LeanId | None = Field(default=None, exclude_if=lambda v: v is None)
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsMatrixRequirement(SkillsMatrixSkill):
    procedure_id: LeanId | None = Field(default=None, exclude_if=lambda v: v is None)
    level: SkillsLevel
    minimum: Annotated[int, Field(ge=1, le=100)] | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsMatrixDefinition(Model):
    matrix_id: LeanId
    name: LeanLabel
    description: LeanText | None = None
    supervisor_sid: str
    second_supervisor_sid: str | None = Field(default=None, exclude_if=lambda v: v is None)
    employees: Annotated[tuple[LeanId, ...], Field(min_length=1, max_length=100)]
    skills: Annotated[tuple[SkillsMatrixRequirement, ...], Field(min_length=1, max_length=30)]
    levels: Annotated[tuple[LeanText, ...], Field(min_length=4, max_length=4)]
    archived: bool = False
    copied_from: SkillsMatrixRef | None = None
    display: Literal["quadrants", "percent", "numbers"] | None = Field(default=None, exclude_if=lambda v: v is None)
    require_signatures: bool = Field(default=False, exclude_if=lambda v: not v)

    @field_validator("supervisor_sid", "second_supervisor_sid")
    @classmethod
    def valid_account(cls, value):
        if value is not None and not valid_sid(value):
            raise ValueError("Choose a supervisor account")
        return value

    @model_validator(mode="after")
    def selections(self):
        if self.second_supervisor_sid == self.supervisor_sid:
            raise ValueError("Choose two different supervisors")
        if len(set(self.employees)) != len(self.employees):
            raise ValueError("Select each person once")
        if len({item.skill_id for item in self.skills}) != len(self.skills):
            raise ValueError("Select each skill once")
        if any(item.minimum and item.minimum > len(self.employees) for item in self.skills):
            raise ValueError("Choose a minimum that fits the team")
        if len({" ".join(label.split()).casefold() for label in self.levels}) != 4:
            raise ValueError("Give each level a different description")
        if self.copied_from and self.copied_from.matrix_id == self.matrix_id:
            raise ValueError("Choose a new ID for the copy")
        return self


class SkillsMatrixEntry(Model):
    employee_id: LeanId
    employee: LeanLabel
    station: LeanLabel
    shift: LeanLabel
    details: SkillsEmployeeDetails | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsMatrixSave(LeanBody, SkillsMatrixDefinition):
    expected_version: Cursor
    restore: bool = Field(default=False, exclude_if=lambda v: not v)
    clear_second_supervisor: bool = Field(default=False, exclude_if=lambda v: not v)
    new_people: tuple[SkillsMatrixEntry, ...] = Field(default=(), max_length=100, exclude_if=lambda v: not v)

    @model_validator(mode="after")
    def command(self):
        people = {person.employee_id for person in self.new_people}
        if len(people) != len(self.new_people) or not people.issubset(self.employees) or (self.archived and people):
            raise ValueError("Add each new team member once and include them in the active selection")
        if self.clear_second_supervisor and (
            self.expected_version == "0" or self.archived or self.second_supervisor_sid
        ):
            raise ValueError("Remove a second supervisor only when updating an existing team")
        if self.restore and (self.archived or self.expected_version == "0"):
            raise ValueError("Only an archived matrix can be restored")
        if self.archived and self.expected_version == "0":
            raise ValueError("Only a saved matrix can be archived")
        if self.copied_from and self.expected_version != "0":
            raise ValueError("A copy starts a new matrix")
        return self


class SkillsMatricesQuery(LeanQuery):
    matrix_id: LeanId | None = None
    version: Revision | None = None
    archived: bool = False
    edit: bool = False
    dashboard: bool = False
    owned_only: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    training_items: bool = False
    analytics: bool = False
    item_kind: Literal["linked", "manual", "other"] | None = None
    link_preview: SkillsItemLink | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def one_view(self):
        if self.owned_only and not self.dashboard:
            raise ValueError("Open the current training dashboard to view your matrices")
        if self.link_preview and (
            self.matrix_id
            or self.edit
            or self.archived
            or self.dashboard
            or self.analytics
            or self.training_items
            or self.offset
            or self.search
        ):
            raise ValueError("Review a training item separately")
        if self.analytics and (
            self.matrix_id
            or self.edit
            or self.archived
            or self.dashboard
            or self.training_items
            or self.offset
            or self.search
        ):
            raise ValueError("Review analytics separately for the whole account")
        if self.training_items and (self.matrix_id or self.edit or self.archived or self.dashboard):
            raise ValueError("Review training items separately")
        if self.item_kind and not self.training_items:
            raise ValueError("Choose training items first")
        if self.dashboard and (self.matrix_id or self.edit or self.archived):
            raise ValueError("Review dashboard coverage on active lists only")
        if self.version and (not self.matrix_id or self.edit):
            raise ValueError("Use a saved version only for viewing a specific matrix")
        if (self.matrix_id or self.edit) and (self.search or self.offset or self.archived):
            raise ValueError("Search and page the list separately")
        return self


class SkillsMatrixPerson(Model):
    employee_id: LeanId
    employee: LeanLabel
    station: LeanLabel
    shift: LeanLabel
    version: Cursor | None = Field(default=None, exclude_if=lambda v: v is None)
    details: SkillsEmployeeDetails | None = Field(default=None, exclude_if=lambda v: v is None)
    has_photo: bool = Field(default=False, exclude_if=lambda v: not v)


class SkillsMatrixStamp(SkillsMatrixRef):
    recorded_at: str
    recorded_by: str
    recorded_by_name: str | None
    supervisor_name: str | None
    supervisor_active: bool
    second_supervisor_name: str | None = Field(default=None, exclude_if=lambda v: v is None)
    second_supervisor_active: bool | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsMatrixSummary(SkillsMatrixStamp):
    name: LeanLabel
    archived: bool
    people_count: int
    skill_count: int


class SkillsMatrixEdition(SkillsMatrixStamp):
    definition: SkillsMatrixDefinition
    latest_version: Revision
    qr: LeanGrid | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsTrainingItem(SkillsMatrixSkill):
    matrix_id: LeanId | None = Field(default=None, exclude_if=lambda value: value is None)
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda v: v is None)
    active_targets: int
    procedure_id: LeanId | None
    course_id: LeanId | None
    revision: Revision | None
    title: LeanLabel | None
    level: SkillsLevel | None
    procedure_revision: Revision | None
    renew_days: int | None
    check: Literal["self", "quiz", "trainer"] | None
    trainer_check: bool | None


class SkillsAnalytics(Model):
    since: LeanDate
    expires_through: LeanDate
    active_people: int
    recent_people: int
    assessments: int
    recent_assessments: int
    course_completions: int
    active_targets: int
    planned: int
    past_plan: int
    expired: int
    expiring: int


class SkillsMatrices(LeanResponse):
    today: LeanDate
    checked_at: str
    items: tuple[SkillsMatrixSummary, ...]
    next_offset: LeanOffset | None
    selected: SkillsMatrixEdition | None
    supervisors: tuple[SkillsAccount, ...]
    people: tuple[SkillsMatrixPerson, ...]
    choices: tuple[SkillsMatrixChoice, ...]
    targets: tuple[SkillCoverage, ...]
    dashboard: tuple[SkillsMatrixDefinition, ...] | None = Field(default=None, exclude_if=lambda v: v is None)
    training_items: tuple[SkillsTrainingItem, ...] | None = Field(default=None, exclude_if=lambda v: v is None)
    link_preview: SkillsItemPreview | None = Field(default=None, exclude_if=lambda v: v is None)
    analytics: SkillsAnalytics | None = Field(default=None, exclude_if=lambda v: v is None)

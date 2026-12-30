"""Supervisor reporting and a preflight for a specific existing training requirement."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Digest, Revision
from .controlled_values import CertificateFile, Identifier
from .lean_skills import SkillGap
from .lean_values import LeanBody, LeanDate, LeanId, LeanLabel, LeanOffset, LeanPhoto, LeanQuery, LeanResponse, LeanText
from .policy_values import Model

Tags = Annotated[tuple[LeanLabel, ...], Field(max_length=12)]
Rank = Annotated[int, Field(ge=0, le=4)]
Limit = Annotated[int, Field(ge=1, le=100)]


class SkillsDefinition(Model):
    skill_id: LeanId
    skill: LeanLabel
    site: LeanLabel
    tags: Tags = ()

    @model_validator(mode="after")
    def distinct(self):
        if len({" ".join(tag.split()).casefold() for tag in self.tags}) != len(self.tags):
            raise ValueError("Choose each training item tag once")
        return self


class SkillsDefinitionSave(LeanBody):
    expected_version: Cursor
    skill_id: LeanId
    skill: LeanLabel
    site: LeanLabel
    tags: Tags | None = None

    @model_validator(mode="after")
    def definition(self):
        SkillsDefinition(skill_id=self.skill_id, skill=self.skill, site=self.site, tags=self.tags or ())
        return self


class SkillsLibraryQuery(LeanQuery):
    skill_id: LeanId | None = None
    site: LeanLabel | None = None
    tag: LeanLabel | None = None
    limit: Limit = 50
    created_from: LeanDate | None = None
    created_to: LeanDate | None = None
    updated_from: LeanDate | None = None
    updated_to: LeanDate | None = None
    sort: Literal["skill", "id", "created", "updated"] = "skill"
    descending: bool = False

    @model_validator(mode="after")
    def ranges(self):
        _ordered(self.created_from, self.created_to)
        _ordered(self.updated_from, self.updated_to)
        return self


def _ordered(start, end):
    if start is not None and end is not None and start > end:
        raise ValueError("Start with the earlier date")


class SkillsDefinitionView(SkillsDefinition):
    revision: Revision
    created_at: str
    updated_at: str


class SkillsLibrary(LeanResponse):
    total: LeanOffset
    next_offset: LeanOffset | None
    items: tuple[SkillsDefinitionView, ...]


class TrainingObservation(Model):
    level: Rank
    assessed_on: LeanDate
    trainer: LeanLabel
    evidence: LeanText
    notes: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    clear_notes: bool = Field(default=False, exclude_if=lambda value: not value)
    activity_details: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    clear_activity: bool = Field(default=False, exclude_if=lambda value: not value)
    original: LeanPhoto | None = Field(default=None, exclude_if=lambda value: value is None)
    certificate: CertificateFile | None = Field(default=None, exclude_if=lambda value: value is None)
    upload_id: Identifier | None = Field(default=None, exclude_if=lambda value: value is None)
    expires_on: LeanDate | None = None
    clear_expiry: bool = False

    @model_validator(mode="after")
    def dates(self):
        _ordered(self.assessed_on, self.expires_on)
        if bool(self.certificate) != bool(self.upload_id):
            raise ValueError("A certificate must include its verified upload")
        if (self.notes and self.clear_notes) or (self.activity_details and self.clear_activity):
            raise ValueError("Replace or clear notes and activity separately")
        if self.expires_on and self.clear_expiry:
            raise ValueError("Set or remove the expiry date")
        return self


class SkillsRecordChange(Model):
    employee_id: LeanId
    skill_id: LeanId
    expected_version: Revision
    matrix_id: LeanId | None = None
    observation: TrainingObservation | None = None
    planned_on: LeanDate | None = None
    clear_plan: bool = False

    @model_validator(mode="after")
    def change(self):
        if not self.observation and not self.planned_on and not self.clear_plan:
            raise ValueError("Record an observation or change a planned date")
        if self.planned_on and self.clear_plan:
            raise ValueError("Set or remove the planned date")
        return self


class SkillsRecordSave(LeanBody):
    change: SkillsRecordChange
    preview: Digest


class SkillsRegisterQuery(LeanBody):
    employee_id: LeanId | None = None
    employee: LeanLabel | None = None
    skill_id: LeanId | None = None
    skill: LeanLabel | None = None
    procedure_id: LeanId | None = None
    course_id: LeanId | None = None
    matrix_id: LeanId | None = None
    matrix: LeanLabel | None = None
    level_min: Rank | None = None
    level_below: Annotated[int, Field(ge=1, le=5)] | None = None
    expiry_from: LeanDate | None = None
    expiry_to: LeanDate | None = None
    plan_from: LeanDate | None = None
    plan_to: LeanDate | None = None
    overdue: bool | None = None
    site: LeanLabel | None = None
    offset: LeanOffset = 0
    limit: Limit = 50
    sort: Literal["id", "employee", "skill", "level", "expires_on", "planned_on", "assessed_on"] = "id"
    descending: bool = False
    validate_only: SkillsRecordChange | None = None

    @model_validator(mode="after")
    def ranges(self):
        _ordered(self.expiry_from, self.expiry_to)
        _ordered(self.plan_from, self.plan_to)
        if self.level_min is not None and self.level_below is not None and self.level_min >= self.level_below:
            raise ValueError("Choose a nonempty range of levels")
        if self.validate_only and self.model_fields_set - {"expected_context", "validate_only"}:
            raise ValueError("Review one proposed change separately from list filters")
        return self


class TrainingRecord(Model):
    employee_id: LeanId
    employee: LeanLabel
    trainer: LeanLabel | None
    gaps: tuple[SkillGap, ...]
    site: LeanLabel
    skill_id: LeanId
    skill: LeanLabel
    version: Revision
    matrix_id: LeanId | None
    matrix: LeanLabel | None
    matrix_version: Revision | None
    procedure_id: LeanId | None
    current_revision: Revision | None
    courses: tuple[LeanId, ...]
    target_level: Rank
    level: Rank | None
    assessed_on: LeanDate | None
    expires_on: LeanDate | None
    planned_on: LeanDate | None
    overdue: bool
    require_signatures: bool
    notes: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    activity_details: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    assessment_version: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    has_certificate: bool = Field(default=False, exclude_if=lambda value: not value)
    has_photo: bool = Field(default=False, exclude_if=lambda value: not value)
    has_signatures: bool = Field(default=False, exclude_if=lambda value: not value)


class TrainingPreview(Model):
    digest: Digest
    matrix_id: LeanId | None = Field(default=None, exclude_if=lambda value: value is None)
    level: Rank | None
    expires_on: LeanDate | None
    planned_on: LeanDate | None


class SkillsRegister(LeanResponse):
    today: LeanDate
    total: LeanOffset
    next_offset: LeanOffset | None
    items: tuple[TrainingRecord, ...]
    preview: TrainingPreview | None

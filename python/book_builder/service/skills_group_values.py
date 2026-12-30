"""Supervisor-managed rosters and links to individual course or matrix evidence."""

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from .api_contract import Cursor, Revision
from .lean_skills import RecordAssessment, SkillCoverage
from .lean_values import LeanBody, LeanDate, LeanId, LeanLabel, LeanOffset, LeanResponse, LeanText
from .policy_values import Model
from .skills_item_values import SkillsManual
from .skills_values import SkillsAssignment, SkillsGroupRef

SessionId = Annotated[str, Field(pattern=r"^S[A-F0-9]{24}$")]


class SkillsGroupSave(LeanBody):
    group_id: LeanId
    expected_version: Cursor
    name: LeanLabel
    members: Annotated[tuple[LeanId, ...], Field(min_length=1, max_length=100)]
    archived: bool = False

    @model_validator(mode="after")
    def unique_members(self):
        if len(set(self.members)) != len(self.members):
            raise ValueError("Select each person only once")
        return self


class SkillsGroup(SkillsGroupRef):
    name: LeanLabel
    members: tuple[LeanId, ...]
    archived: bool


class SkillsObservation(RecordAssessment):
    group: SkillsGroupRef
    session_id: SessionId
    session_version: Revision | None = Field(default=None, exclude_if=lambda v: v is None)
    employee_version: Revision
    observed: Literal[True]

    @field_validator("observed", mode="before")
    @classmethod
    def confirmed(cls, value):
        if value is not True:
            raise ValueError("Confirm that you personally witnessed this work")
        return value

    @model_validator(mode="after")
    def individual(self):
        if self.assessment.kind != "observed" or not self.assessment.trainer:
            raise ValueError("Name the assessor and record only the work observed for this person")
        return self


Attendees = Annotated[tuple[LeanId, ...], Field(min_length=1, max_length=100)]


class SkillsSessionSubject(Model):
    skill_id: LeanId
    skill: LeanLabel
    procedure_id: LeanId | None = Field(default=None, exclude_if=lambda v: v is None)
    procedure_revision: Revision | None = Field(default=None, exclude_if=lambda v: v is None)
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def subject(self):
        if bool(self.procedure_id) != bool(self.procedure_revision) or (self.procedure_id and self.manual):
            raise ValueError("Select one current training reference")
        return self


class SkillsSessionDetails(Model):
    group: SkillsGroupRef
    members: Attendees
    subjects: Annotated[tuple[SkillsSessionSubject, ...], Field(min_length=1, max_length=30)]
    reason: LeanText

    @model_validator(mode="after")
    def selections(self):
        if len(set(self.members)) != len(self.members) or len({s.skill_id for s in self.subjects}) != len(
            self.subjects
        ):
            raise ValueError("Choose each person and each subject only once")
        return self


class SkillsSessionSave(LeanBody, SkillsSessionDetails):
    session_id: SessionId
    expected_version: Cursor
    expected_count: Annotated[int, Field(gt=0)]


class SkillsSessionChange(SkillsSessionDetails):
    version: Revision
    recorded_at: str
    recorded_by: str
    recorded_by_name: str | None


class SkillsSessionQuery(LeanBody):
    group_id: LeanId | None = None
    offset: LeanOffset = 0
    session_id: SessionId | None = Field(default=None, exclude_if=lambda v: v is None)
    members: Attendees | None = Field(default=None, exclude_if=lambda v: v is None)
    observation_offset: LeanOffset = Field(default=0, exclude_if=lambda v: not v)

    @model_validator(mode="after")
    def selection(self):
        if self.session_id and not self.group_id or (self.members or self.observation_offset) and not self.session_id:
            raise ValueError("Open a saved session within a group")
        if self.members and len(set(self.members)) != len(self.members):
            raise ValueError("Choose each person only once")
        return self


class SkillsSessionMark(Model):
    employee_id: LeanId
    skill_id: LeanId
    version: Revision


class SkillsObservedResult(Model):
    employee_id: LeanId
    skill_id: LeanId | None = Field(default=None, exclude_if=lambda v: v is None)
    subject: SkillsSessionSubject | None = Field(default=None, exclude_if=lambda v: v is None)
    employee: LeanLabel
    version: Revision
    level: int
    evidence: LeanText
    trainer: LeanLabel
    has_photo: bool
    expires_on: LeanDate | None
    recorded_at: str
    recorded_by: str
    recorded_by_name: str | None


class SkillsSession(Model):
    session_id: SessionId
    group: SkillsGroup
    planned_on: LeanDate
    skill_id: LeanId | None
    assignments: tuple[SkillsAssignment, ...]
    observations: tuple[SkillsObservedResult, ...]
    change: SkillsSessionChange | None = Field(default=None, exclude_if=lambda v: v is None)
    checked: tuple[SkillsSessionMark, ...] | None = Field(default=None, exclude_if=lambda v: v is None)
    observation_count: int | None = Field(default=None, exclude_if=lambda v: v is None)
    next_observation: LeanOffset | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsSessions(LeanResponse):
    today: LeanDate
    groups: tuple[SkillsGroup, ...]
    targets: tuple[SkillCoverage, ...]
    sessions: tuple[SkillsSession, ...]
    next_offset: LeanOffset | None
    history: tuple[SkillsSessionChange, ...] | None = Field(default=None, exclude_if=lambda v: v is None)
    can_edit_sessions: bool = Field(default=False, exclude_if=lambda v: not v)

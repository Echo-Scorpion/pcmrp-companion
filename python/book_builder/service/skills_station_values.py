"""Typed, short-lived training passes. A TR label never grants station access."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Digest
from .lean_procedures import ProcedureContent
from .lean_values import LeanBody, LeanDate, LeanGrid, LeanId, LeanResponse
from .policy_values import Model
from .skills_values import SkillsAssignment, SkillsCourse, SkillsResult, SkillsSubmission

Subject = Annotated[str, Field(pattern=r"^(STATION|(?:PERSONAL/)?[A-F0-9]{12})$")]
Ticket = Annotated[str, Field(pattern=r"^[0-9A-F]{32}$")]
EntryPoint = Ticket | Literal["PERSONAL"]
PersonalUnavailable = Literal["origin", "account", "closed", "document", "access"]


class StationPassQuery(LeanBody):
    subjects: Annotated[tuple[Subject, ...], Field(min_length=1, max_length=100)]
    prepare: bool = False
    verify_personal: Digest | None = Field(default=None, repr=False)

    @model_validator(mode="after")
    def unique(self):
        if len(set(self.subjects)) != len(self.subjects):
            raise ValueError("Review each slip once")
        if self.verify_personal is not None and (
            self.prepare or len(self.subjects) != 1 or not self.subjects[0].startswith("PERSONAL/")
        ):
            raise ValueError("Only check a single active personal link")
        return self


class StationPass(LeanBody):
    subject: Subject
    expected_version: Cursor
    fingerprint: Digest | None


class StationStatus(Model):
    subject: Subject
    version: Cursor
    active: bool
    expires_at: str | None
    personal_unavailable: PersonalUnavailable | None = Field(default=None, exclude_if=lambda value: value is None)
    personal_verified: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    # Only returned for explicit preparation. Never read back a previous pass.
    candidate: Ticket | None = Field(default=None, exclude_if=lambda v: v is None, repr=False)
    qr: LeanGrid | None = Field(default=None, exclude_if=lambda v: v is None, repr=False)

    @model_validator(mode="after")
    def individual_reason(self):
        if self.personal_verified and (
            self.personal_unavailable or not self.active or not self.subject.startswith("PERSONAL/")
        ):
            raise ValueError("Only active personal links may be verified")
        if self.personal_unavailable and not self.subject.startswith("PERSONAL/"):
            raise ValueError("Only individual links have a personal availability reason")
        return self


class StationPasses(LeanResponse):
    origin: str | None = None
    items: tuple[StationStatus, ...]


class StationEntry(LeanBody):
    station: EntryPoint = Field(repr=False)
    ticket: Ticket = Field(repr=False)


class StationLesson(LeanResponse):
    today: LeanDate
    assignment: SkillsAssignment
    course: SkillsCourse
    results: tuple[SkillsResult, ...]
    blocked: dict[str, str]


class StationPage(StationEntry):
    skill_id: LeanId


class StationIllustration(StationPage):
    sha256: Digest


class StationInstructions(LeanResponse):
    link_change_warning: bool = Field(default=False, exclude_if=lambda value: not value)
    full_images: bool = Field(default=False, exclude_if=lambda value: not value)
    skill_id: LeanId
    content: ProcedureContent


class StationAnswer(SkillsSubmission):
    station: EntryPoint = Field(repr=False)
    ticket: Ticket = Field(repr=False)

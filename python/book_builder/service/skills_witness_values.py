"""Staff can attest one reviewed grade. No phone request contains a grade or reads a roster."""

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from .lean_skills import RecordAssessment
from .lean_values import LeanBody, LeanDate, LeanGrid, LeanId, LeanLabel, LeanResponse
from .skills_evidence_values import SkillsSignatures
from .skills_group_values import SkillsObservation
from .sop_capture_values import PairId, Ticket, pair_id
from .sop_values import SopDigest

WitnessRecord = SkillsObservation | RecordAssessment
Duration = Annotated[int, Field(ge=1, le=900)]


def _unsigned(context, record):
    if record.expected_context != context or record.assessment.signatures or record.witness_pair_id:
        raise ValueError("Choose one unsigned assessment from the same account")


class SkillsWitnessQuery(LeanBody):
    record: WitnessRecord
    pair_id: PairId | None = None

    @model_validator(mode="after")
    def unsigned(self):
        _unsigned(self.expected_context, self.record)
        return self


class SkillsWitnessView(LeanResponse):
    state: Literal["unavailable", "offer", "waiting", "ready"]
    pair_id: PairId | None = Field(default=None, exclude_if=lambda v: v is None)
    ticket_sha256: SopDigest | None = Field(default=None, exclude_if=lambda v: v is None)
    qr: LeanGrid | None = Field(default=None, repr=False, exclude_if=lambda v: v is None)
    remaining_seconds: Duration | None = Field(default=None, exclude_if=lambda v: v is None)
    trainer: LeanLabel | None = Field(default=None, exclude_if=lambda v: v is None)
    operator: LeanLabel | None = Field(default=None, exclude_if=lambda v: v is None)


class SkillsPair(LeanBody):
    pair_id: PairId
    action: Literal["open", "close"]
    ticket_sha256: SopDigest | None = None
    record: WitnessRecord | None = None

    @model_validator(mode="after")
    def manage(self):
        if self.action == "open":
            if not self.record or not self.ticket_sha256 or pair_id(self.ticket_sha256) != self.pair_id:
                raise ValueError("Use the code offered for this assessment")
            _unsigned(self.expected_context, self.record)
        elif self.record or self.ticket_sha256:
            raise ValueError("Close the existing code without a new assessment")
        return self


class SkillsWitnessPhone(LeanBody):
    ticket: Ticket


class SkillsWitnessPhoneView(LeanResponse):
    state: Literal["waiting", "ready"]
    code: Annotated[str, Field(pattern=r"^[A-F0-9]{4}$")]
    remaining_seconds: Duration
    employee_id: LeanId
    employee: LeanLabel
    trainer: LeanLabel
    skill_id: LeanId
    skill: LeanLabel
    level: Annotated[int, Field(ge=0, le=4)]
    assessed_on: LeanDate
    expires_on: LeanDate | None


class SkillsSign(SkillsWitnessPhone):
    signatures: SkillsSignatures
    confirmed: Literal[True]

    @field_validator("signatures")
    @classmethod
    def separate_marks(cls, value):
        if not value.operator.ink or not value.trainer.ink:
            raise ValueError("Both people must draw their own signature on the paired device")
        return value

    @field_validator("confirmed", mode="before")
    @classmethod
    def affirmative(cls, value):
        if value is not True:
            raise ValueError("Check the displayed assessment together")
        return value

"""Supervisor-only targets and original assessments. Trainees need no application account."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Revision
from .controlled_values import CertificateFile, Identifier
from .lean_values import (
    LeanBody,
    LeanDate,
    LeanId,
    LeanLabel,
    LeanOffset,
    LeanPhoto,
    LeanQuery,
    LeanResponse,
    LeanText,
)
from .policy_values import Model
from .skills_evidence_values import CertificateAddendum, SkillsSignatures
from .skills_item_values import SkillsManual

SkillGap = Literal["unassessed", "below_target", "expired", "reverify", "unavailable", "archived", "name_conflict"]


class SkillTarget(Model):
    employee_id: LeanId
    employee: LeanLabel
    shift: LeanLabel
    station: LeanLabel
    skill_id: LeanId
    skill: LeanLabel
    level: Annotated[int, Field(ge=1, le=4)]
    procedure_id: LeanId | None = None
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda value: value is None)
    due_on: LeanDate | None = None
    planned_on: LeanDate | None = Field(default=None, exclude_if=lambda value: value is None)
    archived: bool = False

    @model_validator(mode="after")
    def one_source(self):
        if self.procedure_id and self.manual:
            raise ValueError("Choose a procedure or a managed document")
        return self


class Assessment(Model):
    level: Annotated[int, Field(ge=0, le=4)]
    assessed_on: LeanDate
    expires_on: LeanDate | None = None
    kind: Literal["observed", "certificate", "course"]
    evidence: LeanText
    notes: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    activity_details: LeanText | None = Field(default=None, exclude_if=lambda value: value is None)
    trainer: LeanLabel | None = None
    original: LeanPhoto | None = None
    procedure_id: LeanId | None = None
    procedure_revision: Revision | None = None
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda value: value is None)
    certificate: CertificateFile | None = Field(default=None, exclude_if=lambda value: value is None)
    signatures: SkillsSignatures | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_dates_and_link(self):
        if self.procedure_id and self.manual:
            raise ValueError("Record one training source")
        if self.certificate and self.kind != "certificate":
            raise ValueError("Choose external certificate for an attached document")
        if self.expires_on and self.expires_on < self.assessed_on:
            raise ValueError("Expiry precedes the assessment")
        if bool(self.procedure_id) != bool(self.procedure_revision):
            raise ValueError("Provide the exact procedure and revision together")
        return self


def skill_gaps(
    target: SkillTarget,
    evidence: Assessment | None,
    today: date,
    current,
    last_retraining,
    reverify_on: date | None = None,
    *,
    manual_current=False,
):
    """A later spelling fix never masks an earlier revision that required a fresh demonstration."""
    if target.archived:
        return ("archived",)
    if not evidence:
        return ("unassessed", "unavailable") if target.manual and not manual_current else ("unassessed",)
    gaps = []
    if evidence.level < target.level:
        gaps.append("below_target")
    if evidence.expires_on and evidence.expires_on < today:
        gaps.append("expired")
    if (target.procedure_id and not current) or (target.manual and not manual_current):
        gaps.append("unavailable")
    elif (
        target.manual != evidence.manual
        or target.procedure_id != evidence.procedure_id
        or (
            target.procedure_id
            and last_retraining
            and (
                int(evidence.procedure_revision) < int(last_retraining)
                or (reverify_on and evidence.assessed_on < reverify_on)
            )
        )
    ):
        gaps.append("reverify")
    return tuple(gaps)


class SaveSkillTarget(LeanBody):
    target: SkillTarget
    expected_version: Cursor
    clear_plan: bool = Field(default=False, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def one_plan(self):
        if self.clear_plan and (self.target.planned_on or self.expected_version == "0"):
            raise ValueError("Clear or replace the current training date")
        return self


class RecordAssessment(LeanBody):
    employee_id: LeanId
    skill_id: LeanId
    expected_version: Revision
    assessment: Assessment
    upload_id: Identifier | None = Field(default=None, exclude_if=lambda value: value is None)
    witness_pair_id: Annotated[str, Field(pattern=r"^C[A-F0-9]{24}$")] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @model_validator(mode="after")
    def attached(self):
        if self.witness_pair_id and self.assessment.signatures:
            raise ValueError("Use the paired signatures or sign here, never both")
        if bool(self.assessment.certificate) != bool(self.upload_id):
            raise ValueError("Link the verified upload to this assessment")
        return self


class SkillsQuery(LeanQuery):
    shift: LeanLabel | None = None
    station: LeanLabel | None = None
    archived: bool = False


class SkillHistoryQuery(LeanBody):
    employee_id: LeanId
    skill_id: LeanId
    offset: LeanOffset = 0
    version: Revision | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def one_record_or_page(self):
        if self.version is not None and self.offset:
            raise ValueError("Request an exact training record or a history page")
        return self


class SkillCoverage(Model):
    version: Revision
    target: SkillTarget
    trainer: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    level: int | None
    assessed_on: LeanDate | None
    expires_on: LeanDate | None
    assessed_revision: Revision | None
    current_revision: Revision | None
    reverify_since: Revision | None
    reverify_on: LeanDate | None = None
    gaps: tuple[SkillGap, ...]
    planned_on: LeanDate | None = Field(default=None, exclude_if=lambda value: value is None)
    matrix_plans: dict[LeanId, LeanDate | None] = Field(default_factory=dict, exclude_if=lambda value: not value)
    require_signatures: bool = Field(default=False, exclude_if=lambda value: not value)


class SkillsResponse(LeanResponse):
    today: LeanDate
    items: tuple[SkillCoverage, ...]
    next_offset: LeanOffset | None


class TrainingEvent(Model):
    version: Revision
    target: SkillTarget
    assessment: Assessment | None
    recorded_by: str
    recorded_by_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    recorded_at: str
    has_signatures: bool = Field(default=False, exclude_if=lambda value: not value)
    certificate_addendum: CertificateAddendum | None = Field(default=None, exclude_if=lambda value: value is None)


class SkillHistoryResponse(LeanResponse):
    today: LeanDate | None = None
    events: tuple[TrainingEvent, ...]
    next_offset: LeanOffset | None

"""Closed contracts for the optional Skills system. No client-supplied grades or assessment dates."""

import base64
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from book_builder.bridge_assertions import valid_sid

from .api_contract import Cursor, Digest, Revision
from .lean_skills import SkillCoverage, SkillTarget, TrainingEvent
from .lean_values import LeanBody, LeanDate, LeanGrid, LeanId, LeanLabel, LeanOffset, LeanPhoto, LeanResponse, LeanText
from .policy_values import Model
from .skills_evidence_values import SkillsEmployeeDetails, SkillsSignature
from .skills_item_values import SkillsManual

SkillsCode = Annotated[str, Field(pattern=r"^[A-F0-9]{12}$")]
SkillsLevel = Annotated[int, Field(ge=1, le=4)]
SkillsChoice = Annotated[int, Field(ge=0, le=5)]
SkillsCheck = Literal["approve", "retry", "return", "cancel", "reschedule"]
SkillsAction = Literal["assign", "pass", "fail", "approve", "retry", "return", "cancel", "reschedule"]


class SkillsPerson(Model):
    employee_id: LeanId
    employee: LeanLabel
    station: LeanLabel
    shift: LeanLabel
    account_sid: str | None = None
    archived: bool = False

    @field_validator("account_sid")
    @classmethod
    def user_account(cls, value):
        if value is not None and not valid_sid(value):
            raise ValueError("Choose a valid Companion account")
        return value


class SkillsPersonChange(SkillsPerson):
    expected_version: Cursor
    details: SkillsEmployeeDetails | None = Field(default=None, exclude_if=lambda value: value is None)
    photo: LeanPhoto | None = Field(default=None, exclude_if=lambda value: value is None)
    remove_photo: bool = Field(default=False, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def photo_action(self):
        if self.remove_photo and (self.photo or self.expected_version == "0"):
            raise ValueError("Choose one action for an existing portrait")
        if self.photo:
            # LeanPhoto already fully decodes this single bounded image. Also reject trailing data.
            data = base64.b64decode(self.photo.data, validate=True)
            if self.photo.mime == "image/png":
                valid = data.startswith(b"\x89PNG\r\n\x1a\n") and data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")
            else:
                valid = data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")
            if not valid:
                raise ValueError("Use one complete PNG or JPEG photo")
        return self


class SkillsPeopleSave(LeanBody):
    people: Annotated[tuple[SkillsPersonChange, ...], Field(min_length=1, max_length=100)]

    @model_validator(mode="after")
    def unique_people(self):
        accounts = [p.account_sid for p in self.people if p.account_sid is not None]
        if len({p.employee_id for p in self.people}) != len(self.people) or len(set(accounts)) != len(accounts):
            raise ValueError("Use each employee and sign-in only once")
        return self


class SkillsRosterQuery(LeanBody):
    include_dates: bool = Field(default=False, exclude_if=lambda value: not value)


class SkillsProfile(SkillsPerson):
    version: Cursor
    active_access: bool
    created_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    updated_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    details: SkillsEmployeeDetails | None = Field(default=None, exclude_if=lambda value: value is None)
    has_photo: bool = Field(default=False, exclude_if=lambda value: not value)


class SkillsAccount(Model):
    sid: str
    name: str


class SkillsRoster(LeanResponse):
    people: tuple[SkillsProfile, ...]
    accounts: tuple[SkillsAccount, ...]


class SkillsQuestion(Model):
    prompt: LeanText
    choices: Annotated[tuple[LeanLabel, ...], Field(min_length=2, max_length=6)]
    # Omitted entirely from all trainee replies, even after a successful check.
    correct: SkillsChoice | None = Field(default=None, exclude_if=lambda value: value is None)


class SkillsItem(Model):
    skill_id: LeanId
    skill: LeanLabel
    material: LeanText
    level: SkillsLevel
    check: Literal["self", "quiz", "trainer"]
    trainer_check: bool = False
    renew_days: Annotated[int, Field(ge=1, le=3650)] | None = None
    procedure_id: LeanId | None = None
    procedure_revision: Revision | None = None
    manual: SkillsManual | None = Field(default=None, exclude_if=lambda value: value is None)
    questions: Annotated[tuple[SkillsQuestion, ...], Field(max_length=10)] = ()

    @model_validator(mode="after")
    def one_source(self):
        if self.manual and (self.procedure_id or self.procedure_revision):
            raise ValueError("Choose a procedure or a managed document")
        return self

    @property
    def needs_trainer(self):
        return self.trainer_check or self.check == "trainer"


class SkillsSection(Model):
    title: LeanLabel
    items: Annotated[tuple[SkillsItem, ...], Field(min_length=1, max_length=20)]


class SkillsCourse(Model):
    course_id: LeanId
    title: LeanLabel
    description: LeanText
    minutes: Annotated[int, Field(ge=1, le=10080)]
    sections: Annotated[tuple[SkillsSection, ...], Field(min_length=1, max_length=20)]
    retries: Annotated[int, Field(ge=0, le=10)] = 1
    require_signature: bool = True
    require_photo: bool = False
    trainee_photo: bool = Field(default=False, exclude_if=lambda value: not value)
    show_failures: bool = True
    manager_name: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    level_write_mode: Literal["automatic", "manager_sign_off"] = Field(
        default="automatic", exclude_if=lambda value: value == "automatic"
    )
    unlimited_retries: bool = Field(default=False, exclude_if=lambda value: not value)
    reopen_before_retry: bool = Field(default=False, exclude_if=lambda value: not value)
    lock_on_failure: bool = Field(default=False, exclude_if=lambda value: not value)
    notify_manager_on_failure: bool = Field(default=False, exclude_if=lambda value: not value)
    reveal_answers_on_failure: bool = Field(default=False, exclude_if=lambda value: not value)
    archived: bool = False
    levels: tuple[LeanLabel, LeanLabel, LeanLabel, LeanLabel] = ("Observing", "Assisted", "Independent", "Trainer")

    @property
    def items(self):
        return tuple(item for section in self.sections for item in section.items)


class SkillsCourseSave(LeanBody):
    expected_version: Cursor
    course: SkillsCourse

    @model_validator(mode="after")
    def valid_course(self):
        if self.course.trainee_photo and not self.course.require_photo:
            raise ValueError("A trainee picture requires photo evidence")
        items = self.course.items
        if len(items) > 20 or len(set(i.skill_id for i in items)) != len(items):
            raise ValueError("Choose up to 20 different skills")
        for item in items:
            if bool(item.procedure_id) != bool(item.procedure_revision):
                raise ValueError("Link the approved procedure and revision together")
            if (item.check == "quiz") != bool(item.questions):
                raise ValueError("Only quizzes require questions")
            for q in item.questions:
                labels = {" ".join(choice.split()).casefold() for choice in q.choices}
                if len(labels) != len(q.choices) or q.correct is None or q.correct >= len(q.choices):
                    raise ValueError("Give each question distinct choices and select its answer")
        return self


class SkillsCourseQuery(LeanBody):
    manager_choices: bool = Field(default=False, exclude_if=lambda value: not value)
    course_id: LeanId | None = None
    include_dates: bool = Field(default=False, exclude_if=lambda value: not value)


class SkillsEdition(Model):
    revision: Revision
    course: SkillsCourse


class SkillsCourseSummary(Model):
    course_id: LeanId
    created_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    updated_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    title: LeanLabel
    revision: Revision
    archived: bool
    minutes: int
    items: int
    assignments: int
    completed: int
    waiting: int
    done: int
    assigned_items: int
    skill_ids: tuple[LeanId, ...]


class SkillsCourses(LeanResponse):
    managers: tuple[str, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    today: LeanDate
    catalog: tuple[SkillsCourseSummary, ...]
    selected: SkillsEdition | None
    skills: tuple[SkillTarget, ...]


class SkillsPriorAssignment(Model):
    employee_id: LeanId
    code: SkillsCode
    expected_version: Revision


class SkillsReplacement(Model):
    previous: Annotated[tuple[SkillsPriorAssignment, ...], Field(min_length=1, max_length=100)]
    note: Annotated[LeanText, Field(max_length=1000)]
    signature: SkillsSignature


class SkillsGroupRef(Model):
    group_id: LeanId
    version: Revision


class SkillsPlanMatrix(Model):
    matrix_id: LeanId
    version: Revision


class SkillsPlan(LeanBody):
    targets_only: bool = False
    station_pass: bool = Field(default=False, exclude_if=lambda value: not value)
    course_id: LeanId
    revision: Revision
    employees: Annotated[tuple[LeanId, ...], Field(min_length=1, max_length=100)]
    due_on: LeanDate | None = None
    planned_on: LeanDate | None = None
    # Keep the existing command fingerprint when there is no replacement.
    replacement: SkillsReplacement | None = Field(default=None, exclude_if=lambda value: value is None)
    group: SkillsGroupRef | None = Field(default=None, exclude_if=lambda value: value is None)
    matrix: SkillsPlanMatrix | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def selected(self):
        if self.station_pass and (self.targets_only or self.replacement):
            raise ValueError("Assign an active course before issuing a training pass")
        if self.matrix and (self.group or self.replacement):
            raise ValueError("Choose one current matrix for this assignment")
        if len(set(self.employees)) != len(self.employees):
            raise ValueError("Select each employee only once")
        if self.group and (self.replacement or not self.targets_only and not self.planned_on):
            raise ValueError("Schedule the group together on one date or set targets only")
        if self.replacement:
            prior = self.replacement.previous
            if self.targets_only or tuple(row.employee_id for row in prior) != self.employees:
                raise ValueError("Match every selected employee to one prior course assignment")
            if len({row.code for row in prior}) != len(prior):
                raise ValueError("Review each assignment only once")
        return self


class SkillsAssign(SkillsPlan):
    preview: Digest
    replace_individual_plans: bool = Field(default=False, exclude_if=lambda value: not value)


class SkillsPlannedTarget(Model):
    target: SkillTarget
    previous_level: SkillsLevel | None
    previous_due_on: LeanDate | None
    previous_planned_on: LeanDate | None = Field(default=None, exclude_if=lambda value: value is None)
    achieved_level: int | None
    expires_on: LeanDate | None
    version: Cursor


class SkillsPreview(LeanResponse):
    today: LeanDate
    preview: Digest
    targets: tuple[SkillsPlannedTarget, ...]
    problems: tuple[str, ...]


class SkillsQueryMine(LeanBody):
    pass


class SkillsGoalSave(LeanBody):
    station: LeanLabel
    shift: LeanLabel
    skill_id: LeanId
    level: SkillsLevel
    minimum: Annotated[int, Field(ge=0, le=9999)]
    expected_version: Cursor


class SkillsGoal(Model):
    station: LeanLabel
    shift: LeanLabel
    skill_id: LeanId
    skill: LeanLabel
    level: SkillsLevel
    minimum: int
    revision: Revision


class SkillsFilter(LeanBody):
    employee_id: LeanId | None = None
    skill_id: LeanId | None = None
    procedure_id: LeanId | None = None
    station: LeanLabel | None = None
    shift: LeanLabel | None = None


class SkillsQueueQuery(SkillsFilter):
    course_id: LeanId | None = None
    impact_revision: Revision | None = None

    @model_validator(mode="after")
    def whole_course(self):
        filters = (self.employee_id, self.station, self.shift, self.procedure_id, self.skill_id)
        if self.impact_revision and (not self.course_id or any(filters)):
            raise ValueError("Check revision impact on a complete course")
        return self


class SkillsAssignmentQuery(LeanBody):
    code: SkillsCode
    review: bool = False
    offset: LeanOffset = 0


class SkillsSubmission(LeanBody):
    code: SkillsCode
    skill_id: LeanId
    expected_version: Revision
    confirmed: Literal[True]
    reviewed_attempt: Annotated[int, Field(gt=0)] | None = Field(default=None, exclude_if=lambda value: value is None)
    answers: Annotated[tuple[SkillsChoice, ...], Field(max_length=10)] = ()
    signature: SkillsSignature | None = None
    photo: LeanPhoto | None = None
    note: LeanText | None = None

    @field_validator("confirmed", mode="before")
    @classmethod
    def confirmation(cls, value):
        if value is not True:
            raise ValueError("Confirm that you completed this item")
        return value


class SkillsDecision(LeanBody):
    code: SkillsCode
    skill_id: LeanId | None = None
    expected_version: Revision
    action: SkillsCheck
    note: LeanText
    signature: SkillsSignature
    due_on: LeanDate | None = None
    planned_on: LeanDate | None = None

    @model_validator(mode="after")
    def applies_to(self):
        if (self.action in ("approve", "retry", "return")) != bool(self.skill_id):
            raise ValueError("Choose one skill for the training decision")
        if self.planned_on and self.action != "reschedule":
            raise ValueError("A scheduled date requires a date change")
        if (self.action == "reschedule") != bool(self.due_on):
            raise ValueError("Enter a date to reschedule")
        return self


class SkillsCorrection(Model):
    question: Annotated[int, Field(ge=1, le=10)]
    answer: LeanLabel


class SkillsResult(Model):
    review_required: bool = Field(default=False, exclude_if=lambda value: not value)
    corrections: tuple[SkillsCorrection, ...] = Field(default=(), exclude_if=lambda value: not value)
    skill_id: LeanId
    state: Literal["open", "waiting", "done", "locked"] = "open"
    attempts: int = 0
    remaining: int
    target_version: int | None = None
    score: int | None = None
    feedback: LeanText | None = None
    completed_on: LeanDate | None = None
    expires_on: LeanDate | None = None


class SkillsProgress(Model):
    station_pass: bool = Field(default=False, exclude_if=lambda value: not value)
    due_on: LeanDate | None
    planned_on: LeanDate | None = None
    cancelled: bool = False
    results: tuple[SkillsResult, ...]

    @property
    def finished(self):
        return all(item.state == "done" for item in self.results)


class SkillsAssignment(Model):
    failure_notice: bool = Field(default=False, exclude_if=lambda value: not value)
    station_pass: bool = Field(default=False, exclude_if=lambda value: not value)
    code: SkillsCode
    version: Revision
    course_id: LeanId
    revision: Revision
    title: LeanLabel
    employee_id: LeanId
    employee: LeanLabel
    station: LeanLabel
    shift: LeanLabel
    due_on: LeanDate | None
    planned_on: LeanDate | None
    assigned_at: str
    updated_at: str
    done: int
    waiting: int
    locked: int
    total: int
    cancelled: bool
    archived: bool
    skill_ids: tuple[LeanId, ...]


class SkillsMine(LeanResponse):
    today: LeanDate
    linked: bool
    assignments: tuple[SkillsAssignment, ...]
    targets: tuple[SkillCoverage, ...]


class SkillsRevisionChange(Model):
    skill_id: LeanId
    procedure_id: LeanId
    previous_revision: Revision
    required_since: Revision
    current_revision: Revision


class SkillsRevisionImpact(Model):
    code: SkillsCode
    changes: tuple[SkillsRevisionChange, ...]
    problems: tuple[str, ...]


class SkillsQueue(LeanResponse):
    today: LeanDate
    assignments: tuple[SkillsAssignment, ...]
    impact: tuple[SkillsRevisionImpact, ...] | None = Field(default=None, exclude_if=lambda value: value is None)


class SkillsEvidence(Model):
    reviewed_attempt: Annotated[int, Field(gt=0)] | None = Field(default=None, exclude_if=lambda value: value is None)
    station_pass: bool = Field(default=False, exclude_if=lambda value: not value)
    note: LeanText | None = None
    signature: SkillsSignature | None = None
    photo: LeanPhoto | None = None
    answers: tuple[int, ...] = ()
    planned_on: LeanDate | None = None
    score: int | None = None
    due_on: LeanDate | None = None


class SkillsEvent(SkillsEvidence):
    version: Revision
    action: SkillsAction
    skill_id: LeanId | None
    recorded_at: str
    recorded_by: str | None = None
    recorded_by_name: str | None = None


class SkillsDetail(LeanResponse):
    today: LeanDate
    assignment: SkillsAssignment
    course: SkillsCourse
    results: tuple[SkillsResult, ...]
    events: tuple[SkillsEvent, ...]
    earlier_submissions: tuple[SkillsEvent, ...]
    next_offset: LeanOffset | None
    qr: LeanGrid
    blocked: dict[str, str]
    own: bool


class SkillsAudit(Model):
    code: SkillsCode
    employee_id: LeanId
    version: Revision
    action: SkillsAction
    skill_id: LeanId | None
    recorded_at: str
    recorded_by: str
    recorded_by_name: str | None
    signed_name: LeanLabel | None
    has_ink: bool
    has_photo: bool
    note: LeanText | None
    score: int | None
    questions: int
    planned_on: LeanDate | None
    due_on: LeanDate | None


class SkillsReport(LeanResponse):
    goals: tuple[SkillsGoal, ...]
    activity: tuple[SkillsAudit, ...]
    today: LeanDate
    targets: tuple[SkillCoverage, ...]
    history: tuple[TrainingEvent, ...]
    assignments: tuple[SkillsAssignment, ...]


class SkillsSlipQuery(LeanBody):
    codes: Annotated[tuple[SkillsCode, ...], Field(min_length=1, max_length=100)]


class SkillsSlip(Model):
    assignment: SkillsAssignment
    qr: LeanGrid


class SkillsSlips(LeanResponse):
    slips: tuple[SkillsSlip, ...]

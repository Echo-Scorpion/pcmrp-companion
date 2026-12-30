"""Closed wire contract. Only the service can supply material evidence or release a private plan."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Cursor, Digest, Revision, ServiceContext
from .policy_values import Model
from .schedule_links import InputStatus
from .schedule_values import ScheduleDraft, ScheduleProjection, ScheduleSearch
from .source_check import SourceCheck


def _text(value):
    if not value.strip() or not value.isprintable():
        raise ValueError("Enter visible text")
    return value.strip()


def _id(value):
    if not UUID(value).int or str(UUID(value)) != value:
        raise ValueError("Use a valid scenario identity")
    return value


ScenarioId = Annotated[str, AfterValidator(_id), Field(json_schema_extra={"format": "uuid"})]
ScenarioName = Annotated[str, Field(min_length=1, max_length=120), AfterValidator(_text)]
ScheduleReason = Annotated[str, Field(min_length=1, max_length=512), AfterValidator(_text)]
ScheduleAction = Literal["save", "review", "firm", "withdraw"]
Offset = Annotated[int, Field(ge=0, le=1000000)]


class ScheduleSources(Model):
    expected_context: ServiceContext
    find: ScheduleSearch = ScheduleSearch()


class SchedulePreview(Model):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    draft: ScheduleDraft


class ScheduleList(Model):
    expected_context: ServiceContext
    offset: Offset = 0


class ScheduleOpen(Model):
    expected_context: ServiceContext
    scenario_id: ScenarioId
    revision: Revision | None = None
    history_offset: Offset = 0


class ScheduleCommand(Model):
    expected_context: ServiceContext
    expected_revision: Cursor
    scenario_id: ScenarioId | None
    action: ScheduleAction
    reason: ScheduleReason
    name: ScenarioName | None = None
    draft: ScheduleDraft | None = None
    preview_id: Digest | None = None

    @model_validator(mode="after")
    def intent(self):
        if (self.scenario_id is None) != (self.expected_revision == "0"):
            raise ValueError("Only new scenarios start at zero")
        values = (self.name, self.draft, self.preview_id)
        if self.action == "save":
            if any(v is None for v in values):
                raise ValueError("Review the preview before saving")
        elif not self.scenario_id or any(v is not None for v in values):
            raise ValueError("Decisions apply only to an exact retained revision")
        return self


class ScheduleProblem(Model):
    error: Literal[
        "invalid_schedule",
        "schedule_limit",
        "stale_schedule",
        "schedule_inputs_changed",
        "schedule_unverified",
        "schedule_blocked",
        "schedule_transition",
        "schedule_not_linked",
        "schedule_already_firm",
        "changed_command",
        "context_changed",
    ]
    message: str | None = None


class ScheduleConflict(ValueError):
    def __init__(self, code, message=None):
        super().__init__(code)
        self.problem = ScheduleProblem(error=code, message=message)


class ScheduleReply(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext


class ScheduleSourcePage(ScheduleReply):
    generation_id: Digest
    policy_revision: Revision
    check: SourceCheck
    inputs: InputStatus
    projection: ScheduleProjection


class ScheduleRun(Model):
    generation_id: Digest
    policy_revision: Revision
    preview_id: Digest
    inputs_id: Digest
    check: SourceCheck
    inputs: InputStatus
    draft: ScheduleDraft
    projection: ScheduleProjection
    firm_restrictions: tuple[str, ...]


class SchedulePreviewResult(ScheduleReply):
    run: ScheduleRun


class ScheduleEntry(Model):
    scenario_id: ScenarioId
    revision: Revision
    name: ScenarioName
    action: ScheduleAction
    actor_sid: str
    actor_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    recorded_at: str
    reason: ScheduleReason
    source_check: SourceCheck | None


class RestrictedBooking(Model):
    """Only the opaque Planning identity and the currently reserved revision."""

    scenario_id: ScenarioId
    revision: Revision


class ScheduleListResult(ScheduleReply):
    entries: tuple[ScheduleEntry, ...]
    restricted: tuple[RestrictedBooking, ...] = ()
    more: bool


class ScheduleRecord(SchedulePreviewResult):
    entry: ScheduleEntry
    latest_revision: Revision
    history: tuple[ScheduleEntry, ...]
    more: bool
    stale: bool
    current_check: SourceCheck


class ScheduleChangeResult(ScheduleReply):
    scenario_id: ScenarioId
    revision: Revision
    action: ScheduleAction


SCHEDULE_ROUTES = (
    ("/schedule/sources", "queryScheduleSources", ScheduleSources, ScheduleSourcePage),
    ("/schedule/preview", "previewProductionSchedule", SchedulePreview, SchedulePreviewResult),
    ("/schedule/list", "listScheduleScenarios", ScheduleList, ScheduleListResult),
    ("/schedule/open", "openScheduleScenario", ScheduleOpen, ScheduleRecord),
    ("/schedule/command", "changeScheduleScenario", ScheduleCommand, ScheduleChangeResult),
)

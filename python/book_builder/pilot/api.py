"""Typed pilot operations and their OpenAPI source; no legacy IPC dispatcher."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, ValidationError, field_validator

from book_builder.api_schema import json_response as response
from book_builder.api_schema import schema_components
from book_builder.api_schema import schema_ref as ref
from book_builder.contract_json import read_object

from .admission import AREA_HISTORY, AREA_PATH, BoundRequest, PilotAdmission, Rejected
from .api_contract import ContextChanged, Model, Revision, ServiceContext
from .inventory_areas import AreaCommand, AreaOutcome, AreaView, post_command, read_areas
from .policy import Actor, ChangeDefault, Policy, PolicyService
from .report import RenderedReport
from .report_jobs import ReportJob, ReportJobs

Cursor = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,18})$")]
Days = Annotated[int, Field(ge=0, le=3650)]
Contract = Literal["pilot-v1", "pilot-v2"]


class Command(Model):
    # A comparison precondition, never an asserted identity or role. Omission
    # preserves the previous pilot client; new recovery clients always bind it.
    expected_context: ServiceContext | None = None


class ChangePolicy(Command):
    expected_revision: Revision
    days: Days

    @field_validator("expected_revision")
    @classmethod
    def revision_range(cls, value):
        if int(value) > 0x7FFFFFFFFFFFFFFF:
            raise ValueError("Revision exceeds supported range")
        return value


class PolicyView(Model):
    classification: Literal["PILOT_FAB"]
    days: Days
    revision: Revision
    cursor: Cursor

    @classmethod
    def of(cls, value: Policy):
        # Decimal strings preserve bigint identity through JavaScript/JSON.
        return cls(
            classification=value.classification, days=value.days, revision=str(value.revision), cursor=str(value.cursor)
        )


class PolicyResponse(Model):
    contract: Contract
    policy: PolicyView
    status: Literal["applied", "stale_revision", "changed_command"] | None = None
    instance_label: Literal["Isolated policy trial"] | None = None
    context: ServiceContext | None = None


class ErrorResponse(Model):
    error: Literal[
        "unauthorized",
        "forbidden",
        "invalid",
        "incompatible_contract",
        "unavailable",
        "capacity",
        "not_found",
        "changed_command",
        "stale_revision",
        "cleanup_required",
        "context_changed",
    ]


class PrepareReport(Command):
    policy_revision: Revision

    @field_validator("policy_revision")
    @classmethod
    def revision_range(cls, value):
        return ChangePolicy.revision_range(value)


class RetryReport(Command):
    expected_revision: Revision

    @field_validator("expected_revision")
    @classmethod
    def revision_range(cls, value):
        return ChangePolicy.revision_range(value)


class ReportView(Model):
    report_id: Annotated[str, Field(json_schema_extra={"format": "uuid"})]
    policy_revision: Revision
    state: Literal["queued", "running", "completed", "failed", "uncertain"]
    state_revision: Revision
    error: Literal["worker_lost", "cleanup_unverified", "deadline_exceeded", "render_failed", "invalid_artifact"] | None

    @classmethod
    def of(cls, value: ReportJob):
        return cls(
            report_id=str(value.report_id),
            policy_revision=str(value.policy_revision),
            state=value.state,
            state_revision=str(value.state_revision),
            error=value.error,
        )


class ReportResponse(Model):
    contract: Contract
    report: ReportView
    context: ServiceContext | None = None


class ArtifactUnavailable(RuntimeError):
    pass


class ChangeNotice(Model):
    cursor: Cursor
    revision: Revision


class ResyncNotice(Model):
    policy: PolicyView


def parse_body(body: bytes, model: type[Model]):
    try:
        value = read_object(body)
        return model.model_validate(value)
    except (ValueError, UnicodeError, RecursionError, ValidationError) as error:
        raise Rejected("request_json") from error


class PolicyOperations:
    def __init__(self, admission: PilotAdmission, policy: PolicyService, reports: ReportJobs | None = None):
        if admission.instance_id != policy.instance_id or (reports and reports.instance_id != policy.instance_id):
            raise ValueError("Pilot operation owners must share one instance")
        self.admission = admission
        self.policy = policy
        self.reports = reports

    def _context(self, actor: Actor) -> ServiceContext:
        return ServiceContext(instance_id=str(self.policy.instance_id), actor_sid=actor.sid)

    def _check_context(self, command: Command, actor: Actor):
        if command.expected_context is not None and command.expected_context != self._context(actor):
            raise ContextChanged

    def execute(self, token: str, request: BoundRequest) -> tuple[int, dict | RenderedReport]:
        actor = self.admission.admit(token, request)
        if request.path.startswith(AREA_HISTORY):
            before = int(request.path.removeprefix(AREA_HISTORY))
            return 200, read_areas(self.admission.database, actor, before=before).model_dump()
        if request.path == AREA_PATH:
            if request.method == "GET":
                return 200, read_areas(self.admission.database, actor).model_dump()
            command = parse_body(request.body, AreaCommand)
            return post_command(self.admission.database, actor, UUID(request.command_id), command)
        if request.path != "/policy":
            return self._report(actor, request)
        if request.method == "GET":
            value = self.policy.read(actor)
            outcome = None
        else:
            change = parse_body(request.body, ChangePolicy)
            self._check_context(change, actor)
            result = self.policy.change(
                actor, ChangeDefault(UUID(request.command_id), int(change.expected_revision), change.days)
            )
            value, outcome = result.policy, result.status
        response = PolicyResponse(
            contract=request.contract,
            policy=PolicyView.of(value),
            status=outcome,
            instance_label="Isolated policy trial" if request.contract == "pilot-v2" else None,
            context=self._context(actor) if request.contract == "pilot-v2" else None,
        )
        return (
            409 if outcome in ("stale_revision", "changed_command") else 200,
            response.model_dump(exclude_none=True),
        )

    def _report(self, actor: Actor, request: BoundRequest) -> tuple[int, dict | RenderedReport]:
        if self.reports is None or not request.path.startswith("/reports"):
            raise Rejected("request_route")
        if request.path == "/reports":
            command = parse_body(request.body, PrepareReport)
            self._check_context(command, actor)
            value = self.reports.prepare(
                actor, command_id=UUID(request.command_id), revision=int(command.policy_revision)
            )
        else:
            report_id = UUID(request.path.split("/")[2])
            if request.path.endswith("/artifact"):
                try:
                    return 200, self.reports.download(actor, report_id)
                except ValueError as error:
                    raise ArtifactUnavailable from error
            if request.path.endswith("/retry"):
                command = parse_body(request.body, RetryReport)
                self._check_context(command, actor)
                value = self.reports.retry(
                    actor,
                    report_id,
                    command_id=UUID(request.command_id),
                    expected_revision=int(command.expected_revision),
                )
            else:
                value = self.reports.read(actor, report_id)
        return (202 if request.method == "POST" else 200), ReportResponse(
            contract=request.contract,
            report=ReportView.of(value),
            context=self._context(actor) if request.contract == "pilot-v2" else None,
        ).model_dump(exclude={"context"} if request.contract == "pilot-v1" else set())


def openapi() -> dict:
    """Generate the small published surface from the exact validating models."""
    schemas = schema_components(
        (
            AreaCommand,
            AreaView,
            AreaOutcome,
            ChangePolicy,
            PolicyView,
            PolicyResponse,
            ErrorResponse,
            ChangeNotice,
            ResyncNotice,
            PrepareReport,
            RetryReport,
            ReportView,
            ReportResponse,
            ServiceContext,
        )
    )

    contract = {
        "name": "X-PCMRP-Contract",
        "in": "header",
        "required": True,
        "schema": {"type": "string", "enum": ["pilot-v1", "pilot-v2"]},
    }
    read = {
        "operationId": "readPolicy",
        "parameters": [contract],
        "responses": {"200": response("PolicyResponse"), "default": response("ErrorResponse")},
    }
    change = {
        "operationId": "changePolicy",
        "parameters": [
            contract,
            {
                "name": "X-PCMRP-Command-Id",
                "in": "header",
                "required": True,
                "schema": {"type": "string", "format": "uuid"},
            },
        ],
        "requestBody": {"required": True, "content": {"application/json": {"schema": ref("ChangePolicy")}}},
        "responses": {
            "200": response("PolicyResponse"),
            "409": response("PolicyResponse"),
            "default": response("ErrorResponse"),
        },
    }
    specification = {
        "openapi": "3.1.0",
        "info": {"title": "Isolated policy trial", "version": "pilot-v2"},
        "paths": {
            "/policy": {"get": read, "post": change},
            "/events": {
                "get": {
                    "operationId": "subscribePolicy",
                    "parameters": [
                        contract,
                        {
                            "name": "Last-Event-ID",
                            "in": "header",
                            "required": False,
                            "schema": schemas["ChangeNotice"]["properties"]["cursor"],
                        },
                    ],
                    "responses": {
                        "200": {
                            "description": "Bounded SSE notices; reload canonical state after policy_changed",
                            "content": {
                                "text/event-stream": {
                                    # Schema describes each JSON data payload;
                                    # SSE event/id fields retain framing metadata.
                                    "schema": {"oneOf": [ref("ChangeNotice"), ref("ResyncNotice")]}
                                }
                            },
                        },
                        "default": response("ErrorResponse"),
                    },
                    "x-event-schemas": {"policy_changed": ref("ChangeNotice"), "resync": ref("ResyncNotice")},
                }
            },
        },
        "components": {"schemas": schemas},
    }
    report_id = {"name": "report_id", "in": "path", "required": True, "schema": {"type": "string", "format": "uuid"}}
    command_id = change["parameters"][1]
    area_contract = {**contract, "schema": {"type": "string", "enum": ["pilot-v2"]}}
    area_read = {
        "operationId": "readInventoryAreas",
        "parameters": [area_contract],
        "responses": {"200": response("AreaView"), "default": response("ErrorResponse")},
    }
    specification["paths"][AREA_PATH] = {
        "get": area_read,
        "post": {
            "operationId": "postAreaCommand",
            "parameters": [area_contract, command_id],
            "requestBody": {"required": True, "content": {"application/json": {"schema": ref("AreaCommand")}}},
            "responses": {
                "200": response("AreaOutcome"),
                "409": {
                    "description": "Conflict",
                    "content": {"application/json": {"schema": {"oneOf": [ref("AreaOutcome"), ref("ErrorResponse")]}}},
                },
                "default": response("ErrorResponse"),
            },
        },
    }
    specification["paths"][AREA_HISTORY + "{before}"] = {
        "get": {
            **area_read,
            "operationId": "readAreaHistory",
            "parameters": [
                area_contract,
                {
                    "name": "before",
                    "in": "path",
                    "required": True,
                    "schema": {"type": "string", "pattern": "^[1-9][0-9]{0,17}$"},
                },
            ],
        }
    }

    def report_operation(operation, *, body=None, identified=False):
        parameters = [contract, *([report_id] if identified else []), *([command_id] if body else [])]
        value = {
            "operationId": operation,
            "parameters": parameters,
            "responses": {"202" if body else "200": response("ReportResponse"), "default": response("ErrorResponse")},
        }
        if body:
            value["requestBody"] = {"required": True, "content": {"application/json": {"schema": ref(body)}}}
        return value

    specification["paths"].update(
        {
            "/reports": {"post": report_operation("prepareReport", body="PrepareReport")},
            "/reports/{report_id}": {"get": report_operation("readReport", identified=True)},
            "/reports/{report_id}/retry": {
                "post": report_operation("retryReport", body="RetryReport", identified=True)
            },
            "/reports/{report_id}/artifact": {
                "get": {
                    "operationId": "downloadReport",
                    "parameters": [contract, report_id],
                    "responses": {
                        "200": {
                            "description": "Verified retained PDF bytes",
                            "content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}},
                            "headers": {
                                "Content-Length": {
                                    "required": True,
                                    "schema": {"type": "integer", "minimum": 1, "maximum": 1048576},
                                },
                                "X-PCMRP-Artifact-Sha256": {
                                    "required": True,
                                    "schema": {"type": "string", "pattern": "^[0-9a-f]{64}$"},
                                },
                                "X-PCMRP-Artifact-Pages": {
                                    "required": True,
                                    "schema": {"type": "integer", "minimum": 1, "maximum": 4},
                                },
                            },
                        },
                        "default": response("ErrorResponse"),
                    },
                }
            },
        }
    )
    return specification

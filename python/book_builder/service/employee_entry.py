"""Closed routes for requesting work access, accepting an invite and account help."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, model_validator

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT

from .account_profile import Address, Proof
from .api_contract import ContextChanged, Digest, Revision, ServiceContext, parse_body
from .employee_auth import DisplayName, Password, Username, error, suitable
from .lean_values import LeanLabel
from .policy_values import Model
from .purchase_limits import PurchaseLimit
from .sop_scope import normalized
from .store import Forbidden
from .users import PersonSid, UserPermissions

Domain = Annotated[str, Field(min_length=3, max_length=253)]


def _check(value, required, optional=()):
    base = {"action", "expected_revision", "expected_context"}
    actual = value.model_fields_set - base
    if actual - set(optional) != set(required) or any(getattr(value, k) is None for k in actual):
        raise ValueError("Check the fields for this access action")
    if getattr(value, "display_name", None) and not value.display_name.isprintable():
        raise ValueError("Use a printable name")
    return value


class RequestWorkCode(Model):
    action: Literal["join", "recover"]
    email: Address = Field(repr=False)
    display_name: DisplayName | None = Field(default=None, repr=False)

    @model_validator(mode="after")
    def fields(self):
        return _check(self, ("email", "display_name") if self.action == "join" else ("email",))


class RedeemWorkCode(Model):
    action: Literal["join", "recover", "activate"]
    email: Address = Field(repr=False)
    code: Proof
    new_password: Password | None = None

    @model_validator(mode="after")
    def fields(self):
        return _check(self, ("email", "code") if self.action == "join" else ("email", "code", "new_password"))


class WorkCodeResult(Model):
    contract: Literal["companion-v1"]
    status: Literal["requested", "ready", "waiting", "updated", "invalid"]


class WorkRequestsQuery(Model):
    expected_context: ServiceContext
    offset: int = Field(default=0, ge=0, le=10000)


class WorkRequest(Model):
    request_id: UUID
    email: Address = Field(repr=False)
    display_name: DisplayName = Field(repr=False)
    received_at: datetime


class Invitation(WorkRequest):
    username: Username = Field(repr=False)
    expires_at: datetime


class WorkProcedureAccess(Model):
    site: LeanLabel
    tags: list[LeanLabel] = Field(min_length=1, max_length=20)
    reviewed: Digest

    @model_validator(mode="after")
    def unique(self):
        if len({normalized(tag) for tag in self.tags}) != len(self.tags):
            raise ValueError("Choose each tag once")
        return self


class WorkProcedureOption(WorkProcedureAccess):
    pilot: bool


class ApprovedGrant(Model):
    display_name: DisplayName = Field(repr=False)
    username: Username = Field(repr=False)
    permissions: UserPermissions
    purchase_limit: PurchaseLimit | None = None
    procedure_access: WorkProcedureAccess | None = Field(default=None, exclude_if=lambda value: value is None)


class WorkRequests(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    mail_ready: bool
    company_required: bool
    can_configure: bool
    revision: Revision
    domains: list[Domain]
    available_domains: list[Domain]
    requests: list[WorkRequest]
    invitations: list[Invitation]
    next_offset: int | None
    procedure_options: list[WorkProcedureOption] = Field(default_factory=list, exclude_if=lambda value: not value)


class WorkDecision(Model):
    expected_context: ServiceContext
    expected_revision: Revision
    action: Literal["domains", "approve", "decline", "invite", "withdraw"]
    request_id: UUID | None = None
    domains: list[Domain] | None = Field(default=None, max_length=32)
    email: Address | None = Field(default=None, repr=False)
    display_name: DisplayName | None = Field(default=None, repr=False)
    username: Username | None = Field(default=None, repr=False)
    permissions: UserPermissions | None = None
    purchase_limit: PurchaseLimit | None = None
    procedure_access: WorkProcedureAccess | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def fields(self):
        if self.action == "domains":
            if self.domains and len(set(self.domains)) != len(self.domains):
                raise ValueError("Choose a domain once")
            return _check(self, ("domains",))
        if self.action in {"decline", "withdraw"}:
            return _check(self, ("request_id",))
        if self.permissions is not None and self.permissions.model_fields_set != UserPermissions.model_fields.keys():
            raise ValueError("Review every employee permission")
        return _check(
            self,
            ("display_name", "username", "permissions", "email" if self.action == "invite" else "request_id"),
            ("purchase_limit", "procedure_access"),
        )


class WorkDecisionResult(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    status: Literal[
        "configured",
        "invited",
        "withdrawn",
        "declined",
        "stale_request",
        "duplicate_username",
        "unavailable",
        "stale_policy",
        "taken",
        "changed_command",
    ]
    revision: Revision
    sid: PersonSid | None = None


ENTRY_ROUTES = (
    ("/auth/request-code", "requestWorkCode", RequestWorkCode, WorkCodeResult),
    ("/auth/use-code", "redeemWorkCode", RedeemWorkCode, WorkCodeResult),
    ("/users/requests", "readWorkRequests", WorkRequestsQuery, WorkRequests),
    ("/users/decide-request", "reviewWorkRequest", WorkDecision, WorkDecisionResult),
)


def public_help(auth, actor, request):
    from .employee_entry_store import apply_code, begin

    if actor.sid != BOOTSTRAP_SUBJECT or actor.session_digest is not None:
        raise Forbidden("Use work account help before signing in")
    redeem = request.path == "/auth/use-code"
    command = parse_body(request.body, RedeemWorkCode if redeem else RequestWorkCode)
    if not auth.reserve_attempt():
        return error(429, "try_later")
    if redeem and command.new_password is not None and not suitable(command.new_password):
        return error(422, "password_policy")
    status = apply_code(auth.store, command) if redeem else begin(auth.store, command)
    return 200, WorkCodeResult(contract="companion-v1", status=status).model_dump(mode="json")


def manage_entry(store, actor, context, request):
    from .employee_entry_review import decide, pending

    read = request.path == "/users/requests"
    command = parse_body(request.body, WorkRequestsQuery if read else WorkDecision)
    if command.expected_context != context:
        raise ContextChanged
    envelope = {"contract": "companion-v1", "context": context}
    if read:
        result = WorkRequests(**envelope, **pending(store, actor, command.offset))
        return 200, result.model_dump(mode="json")
    result = WorkDecisionResult(**envelope, **decide(store, actor, command, UUID(request.command_id)))
    return (200 if result.status in {"configured", "invited", "withdrawn", "declined"} else 409), result.model_dump(
        mode="json"
    )

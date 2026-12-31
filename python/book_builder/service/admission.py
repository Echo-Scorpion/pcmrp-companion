"""The service's named routes and trusted gateway admission, never legacy IPC."""

import re
from dataclasses import dataclass
from threading import Condition
from uuid import UUID

from book_builder.assertion_replay import MAX_RESERVATIONS, reserve_assertions
from book_builder.bridge_assertions import (
    BOOTSTRAP_SUBJECT,
    Actor,
    AssertionProfile,
    Rejected,
    RequestBinding,
    SignedAssertions,
    VerifiedAssertion,
)

from .identity_schema import current_policy, require_match
from .store import ServiceDatabase, ServiceStore, SignedWindows, StoreConflict

CONTRACT = "companion-v1"
MAX_BODY_BYTES = 256 * 1024
ISSUER = "urn:pcmrp:windows-service"
BOOTSTRAP_ROUTES = frozenset(
    {
        "/auth/sign-in",
        "/auth/activate",
        "/auth/request-code",
        "/auth/use-code",
        "/auth/company-policy",
        "/auth/company-start",
        "/auth/company-finish",
        "/posted/current",
        "/posted/matrix",
    }
)
PLANNING_ROUTES = frozenset(
    {
        "/agent-tools/read",
        "/schedule/sources",
        "/schedule/preview",
        "/inventory/query",
        "/inventory/assemblies",
        "/inventory/components",
        "/inventory/work-order-components",
        "/inventory/supply-preview",
        "/inventory/plan-review",
        "/sales-orders/search",
        "/inventory/detail",
        "/inventory/filters",
        "/inventory/where-used",
        "/inventory/count-reviews",
        "/inventory/lot-trace",
        "/inventory/policy-preview",
    }
)
READ_ROUTES = frozenset(
    {
        "/dispatch/sources",
        "/dispatch/preview",
        "/dispatch/queue",
        "/dispatch/job",
        "/dispatch/receipt",
        "/lean/cards",
        "/lean/kanban-desk",
        "/lean/kanban-reorder",
        "/lean/kanban-phone",
        "/lean/procedures",
        "/lean/procedure",
        "/lean/procedure-log",
        "/lean/sop-media",
        "/lean/sop-reviewers",
        "/lean/sop-requests",
        "/lean/sop-word",
        "/lean/sop-insights",
        "/lean/sop-impact",
        "/lean/sop-lifecycle",
        "/lean/sop-approval-pdfs",
        "/lean/sop-protected-pdf",
        "/lean/sop-copy",
        "/lean/sop-copies",
        "/lean/sop-access",
        "/lean/sop-site-team",
        "/lean/sop-posts",
        "/lean/sop-feedback-policy",
        "/lean/sop-brand",
        "/lean/sop-capture",
        "/lean/sop-phone",
        "/lean/sop-staff-manual",
        "/lean/sop-mobile-route",
        "/lean/sop-mobile-source",
        "/lean/sop-my-feedback",
        "/lean/skills",
        "/lean/skill-history",
        "/lean/task-board",
        "/lean/task-alerts",
        "/lean/task-detail",
        "/lean/task-options",
        "/lean/skills-roster",
        "/lean/skills-sessions",
        "/lean/skills-matrices",
        "/lean/skills-library",
        "/lean/skills-register",
        "/lean/skills-courses",
        "/lean/skills-plan",
        "/lean/skills-queue",
        "/lean/skills-mine",
        "/lean/skills-assignment",
        "/lean/skills-passes",
        "/lean/skills-boards",
        "/lean/skills-witness",
        "/lean/skills-witness-desk",
        "/lean/skills-witness-phone",
        "/lean/skills-class",
        "/lean/skills-page",
        "/lean/skills-illustration",
        "/lean/skills-file",
        "/lean/skills-report",
        "/lean/skills-slips",
        "/agent-tools/connections",
        "/schedule/list",
        "/schedule/open",
        "/engineering/bom/open",
        "/engineering/bom/workspace",
        "/engineering/bom/analysis",
        "/quotes/list",
        "/quotes/detail",
        "/purchase-orders/list",
        "/purchase-orders/detail",
        "/purchase-orders/report",
        "/purchase-orders/promise-score",
        "/operations/recovery",
        "/operations/readiness",
        "/operations/trace",
        "/operations/binder-history",
        "/sales/source",
        "/sales/orders",
        "/sales/customers",
        "/sales/parts",
        "/sales/list",
        "/sales/detail",
        "/sales/report",
        "/picking/jobs",
        "/picking/sheet",
        "/lead-times/query",
        "/lead-times/history",
        "/suggestions/list",
        "/suggestions/mine",
        "/users/access",
        "/profile/status",
        "/users/systems",
        "/workspace/lookup",
        "/documents/list",
        "/documents/detail",
        "/documents/content",
        "/forms/list",
        "/forms/detail",
        "/users/list",
        "/users/requests",
        *BOOTSTRAP_ROUTES,
        "/auth/change-password",
        "/auth/sign-out",
        "/users/search-accounts",
        *PLANNING_ROUTES,
        "/library/status",
        "/library/query",
        "/library/content",
        "/reports/status",
        "/reports/job-status",
        "/reports/pdf-content",
        "/work-orders/job-status",
        "/work-orders/pdf-content",
        "/books/job-status",
        "/books/pdf-content",
    }
)
WRITE_ROUTES = frozenset(
    {
        "/dispatch/release",
        "/dispatch/action",
        "/lean/save-cards",
        "/lean/kanban-bulk",
        "/lean/kanban-phone-save",
        "/lean/kanban-review",
        "/lean/kanban-settings",
        "/lean/kanban-reorder-send",
        "/lean/confirm-labels",
        "/lean/refill",
        "/lean/save-procedure",
        "/lean/sop-organize",
        "/lean/review-procedure",
        "/lean/record-procedure",
        "/lean/resolve-record",
        "/lean/sop-upload",
        "/lean/sop-start",
        "/lean/sop-request",
        "/lean/sop-decide",
        "/lean/sop-assign",
        "/lean/sop-set-access",
        "/lean/sop-set-site-team",
        "/lean/sop-set-archived",
        "/lean/sop-post",
        "/lean/sop-set-feedback",
        "/lean/sop-set-brand",
        "/lean/sop-pair",
        "/lean/sop-send",
        "/lean/sop-mobile-upload",
        "/lean/sop-mobile-save",
        "/lean/sop-issue",
        "/lean/sop-placement",
        "/lean/save-target",
        "/lean/assess",
        "/lean/task-assign",
        "/lean/task-set-alerts",
        "/lean/task-change",
        "/lean/task-start",
        "/lean/task-submit",
        "/lean/skills-people",
        "/lean/skills-course",
        "/lean/skills-assign",
        "/lean/skills-group",
        "/lean/skills-matrix",
        "/lean/skills-definition",
        "/lean/skills-record",
        "/lean/skills-pass",
        "/lean/skills-board",
        "/lean/skills-item",
        "/lean/skills-session",
        "/lean/skills-signoff",
        "/lean/skills-pair",
        "/lean/skills-sign",
        "/lean/skills-answer",
        "/lean/skills-upload",
        "/lean/skills-observation",
        "/lean/skills-submit",
        "/lean/skills-check",
        "/lean/skills-goal",
        "/agent-tools/connect",
        "/agent-tools/revoke",
        "/schedule/command",
        "/engineering/bom/save",
        "/engineering/bom/command",
        "/quotes/create",
        "/quotes/create-batch",
        "/quotes/reply",
        "/quotes/reply-batch",
        "/purchase-orders/save",
        "/purchase-orders/command",
        "/sales/change",
        "/sales/save-customer",
        "/picking/command",
        "/lead-times/review",
        "/suggestions/submit",
        "/inventory/plan-action",
        "/inventory/recount",
        "/operations/binder-check",
        "/users/save",
        "/users/decide-request",
        "/users/configure-systems",
        "/users/configure-catalog",
        "/suggestions/review",
        "/users/navigation",
        "/profile/change",
        "/profile/require-mfa",
        "/users/language",
        "/documents/upload",
        "/documents/approve",
        "/documents/withdraw",
        "/documents/pin",
        "/forms/approve",
        "/forms/withdraw",
        "/forms/issue",
        "/forms/respond",
        "/users/create-managed",
        "/users/reset-password",
        "/policy/classifications",
        "/policy/part-lead",
        "/policy/type-default",
        "/policy/part-types/create",
        "/policy/part-types/update",
        "/policy/part-types/delete",
        "/reports/prepare",
        "/reports/table",
        "/reports/generate",
        "/work-orders/prepare",
        "/work-orders/bom",
        "/work-orders/generate",
        "/books/prepare",
        "/books/generate",
        "/books/print-claim",
    }
)


class ServiceRequest(RequestBinding):
    def validate(self):
        if not all(
            type(value) is str
            for value in (self.method, self.path, self.content_type, self.contract, self.cursor, self.command_id)
        ):
            raise Rejected("request_fields")
        if self.contract != CONTRACT:
            raise Rejected("request_contract")
        if type(self.body) is not bytes or len(self.body) > MAX_BODY_BYTES:
            raise Rejected("request_body")
        if self.method == "POST" and self.path in READ_ROUTES | WRITE_ROUTES:
            if not self.body or self.content_type != "application/json" or self.cursor:
                raise Rejected("request_fields")
            if self.path in WRITE_ROUTES:
                try:
                    if str(UUID(self.command_id)) != self.command_id:
                        raise ValueError
                except ValueError as error:
                    raise Rejected("request_command") from error
            elif self.command_id:
                raise Rejected("request_command")
        elif self.method == "GET" and self.path in ("/policy", "/events", "/events/poll"):
            if self.body or self.content_type or self.command_id:
                raise Rejected("request_fields")
            if self.cursor and (
                self.path not in ("/events", "/events/poll")
                or not re.fullmatch(r"0|[1-9][0-9]{0,18}", self.cursor)
                or int(self.cursor) > 0x7FFFFFFFFFFFFFFF
            ):
                raise Rejected("request_cursor")
        else:
            raise Rejected("request_route")


@dataclass
class _Reservation:
    assertion: VerifiedAssertion
    result: Actor | str | None = None
    failed: bool = False


class ServiceAdmission:
    def __init__(self, public_key, database: ServiceDatabase, *, source_instance: UUID):
        self._store = ServiceStore(database, source_instance=source_instance)
        self.company_identity = None
        self.instance_id = database.instance_id
        self.audience = f"urn:pcmrp:companion:{database.instance_id.hex}"
        self._signatures = SignedAssertions(
            public_key, AssertionProfile(ISSUER, self.audience, "pcmrp-service+jwt", "service-rsa-1")
        )
        self._turn = Condition()
        self._writing = False
        self._waiting: list[_Reservation] = []

    def admit(self, token: str, request: ServiceRequest) -> Actor:
        if not isinstance(request, ServiceRequest):
            raise Rejected("request_fields")
        request.validate()
        verified = self._signatures.verify(token, request.bindings())
        if (request.path in BOOTSTRAP_ROUTES) != (verified.sid == BOOTSTRAP_SUBJECT):
            raise Rejected("assertion_identity")
        if request.path in {"/auth/change-password", "/auth/sign-out"} and not verified.sid.startswith("session:"):
            raise Rejected("assertion_identity")
        ticket = _Reservation(verified)
        self._commit(ticket)
        if isinstance(ticket.result, str):
            raise Rejected(ticket.result)
        if ticket.failed or ticket.result is None:
            raise StoreConflict("Signed request reservation was not confirmed")
        return ticket.result

    def _commit(self, ticket):
        # The database guard serializes writes across processes. While a
        # durable commit is outstanding, let other callers wait here without
        # taking pool connections. The next writer reserves everyone already
        # waiting in one transaction. Never delay a lone caller to form a group.
        with self._turn:
            if len(self._waiting) >= MAX_RESERVATIONS:
                raise Rejected("assertion_capacity")
            self._waiting.append(ticket)
            self._turn.wait_for(lambda: not self._writing or ticket.result is not None or ticket.failed)
            if ticket.result is not None or ticket.failed:
                return
            self._writing = True
            group, self._waiting = self._waiting, []
        committed = None
        try:
            with self._store.transaction(write=True) as connection:
                self._store.state(connection)
                policy = current_policy(connection)
                require_match(policy, self.company_identity, self.instance_id)
                # Checkout and validation may take longer than a commit. Include
                # arrivals up to this point without making a solo caller wait.
                # The first group owns its receipts even if checkout fails.
                with self._turn:
                    room = MAX_RESERVATIONS - len(group)
                    if room and self._waiting:
                        group.extend(self._waiting[:room])
                        del self._waiting[:room]
                assertions = [item.assertion for item in group]
                errors = reserve_assertions(connection, "companion_service", ISSUER, assertions)
                decisions = [
                    error if error else self._actor(connection, assertion, policy)
                    for error, assertion in zip(errors, assertions, strict=True)
                ]
            committed = decisions
        finally:
            # No request proceeds on an uncommitted receipt. Wake all followers
            # on failure as well, including a failed COMMIT or a host drain.
            with self._turn:
                for index, item in enumerate(group):
                    if committed is None:
                        item.failed = True
                    else:
                        item.result = committed[index]
                self._writing = False
                self._turn.notify_all()

    @staticmethod
    def _actor(connection, verified, policy):
        assertion_id = UUID(hex=verified.assertion_id)
        if verified.sid.startswith("session:"):
            digest = verified.sid[8:]
            rows = connection.execute(
                "SELECT sid FROM companion_service.live_sessions WHERE digest=%s",
                (digest,),
            ).fetchall()
            # Even an expired session consumes its reservation. Each business
            # operation independently rechecks the session, employee and role.
            return Actor(rows[0]["sid"], assertion_id, digest) if len(rows) == 1 else "assertion_session"
        if verified.sid == BOOTSTRAP_SUBJECT:
            return Actor(verified.sid, assertion_id)
        if policy["mode"] == "required_mfa":
            return "assertion_identity"
        return SignedWindows(verified.sid, assertion_id, policy_revision=policy["revision"])

"""Typed service requests, receipts and employee-only review. Only projected answers leave Companion."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from book_builder.agent_protocol import AgentAnswer, AgentCall, AgentId, AgentShopAnswer, ToolName

from .api_contract import Cursor, Digest, Revision, ServiceContext
from .policy_values import Model

Scopes = Annotated[tuple[ToolName, ...], Field(min_length=1, max_length=4)]
AuditOperation = Literal[ToolName, "connect", "revoke", "review", "invalid"]
AuditOutcome = Literal[
    "started", "released", "denied", "changed", "replayed", "limited", "not_found", "unavailable", "invalid"
]


class AgentReviewQuery(Model):
    expected_context: ServiceContext
    team: bool = False
    after_connection_id: AgentId | None = Field(
        default=None, description="Team approvals only. Supply the last ID from the previous page."
    )

    @model_validator(mode="after")
    def team_page(self):
        if self.after_connection_id is not None and not self.team:
            raise ValueError("Only a team review can request another page")
        return self


class AgentConnect(Model):
    expected_context: ServiceContext
    expected_revision: Cursor
    expected_access_revision: Revision
    expected_system_revision: Revision
    scopes: Scopes

    @model_validator(mode="after")
    def unique_scopes(self):
        if len(set(self.scopes)) != len(self.scopes):
            raise ValueError("Select each tool once")
        return self


class AgentRevoke(Model):
    expected_context: ServiceContext
    connection_id: AgentId


class AgentRead(AgentCall):
    expected_context: ServiceContext
    connection_id: AgentId


class _AgentResponse(Model):
    contract: Literal["companion-v1"] = "companion-v1"
    context: ServiceContext


class AgentConnection(Model):
    connection_id: AgentId
    employee: str
    scopes: Scopes
    expires_at: str


class AgentAuditEntry(Model):
    event_id: AgentId
    employee: str
    operation: AuditOperation
    outcome: AuditOutcome
    occurred_at: str
    generation_id: Digest | None


class AgentReview(_AgentResponse):
    revision: Cursor
    access_revision: Revision
    system_revision: Revision
    connections: Annotated[tuple[AgentConnection, ...], Field(max_length=20)]
    more_connections: bool
    recent: Annotated[tuple[AgentAuditEntry, ...], Field(max_length=20)]


class AgentReceipt(_AgentResponse):
    connection_id: AgentId
    revision: Revision
    expires_at: str | None


class AgentReadResponse(_AgentResponse):
    request_id: AgentId
    answer: AgentAnswer | AgentShopAnswer


AGENT_ROUTES = (
    ("/agent-tools/connections", "listAgentConnections", AgentReviewQuery, AgentReview),
    ("/agent-tools/connect", "connectAgent", AgentConnect, AgentReceipt),
    ("/agent-tools/revoke", "revokeAgent", AgentRevoke, AgentReceipt),
    ("/agent-tools/read", "readAgentRecords", AgentRead, AgentReadResponse),
)

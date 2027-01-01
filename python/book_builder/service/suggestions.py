"""Shared employee suggestions, with a private administrator inbox."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .personal_schema import has_personal_settings, supports_outcomes
from .policy_values import Model
from .store import ServiceStore, authorize
from .suggestion_reviews import (
    OUTCOME_TO_LEGACY,
    REVIEW_ROUTES,
    SuggestionMessage,
    SuggestionReview,
    admin_reviews,
    list_mine,
    review_suggestion,
)
from .users import AccountName, authorize_permission, current_account_name


class SubmitSuggestionBody(Model):
    expected_context: ServiceContext
    message: SuggestionMessage


class SubmitSuggestionResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    suggestion_id: Revision


class SuggestionsQuery(Model):
    include_outcomes: bool = False
    before_id: Revision | None = None
    limit: Annotated[int, Field(ge=1, le=50)] = 25


class EmployeeSuggestion(Model):
    suggestion_id: Revision
    submitted_by: AccountName
    submitted_at: datetime
    message: SuggestionMessage
    review: SuggestionReview | None = None


class SuggestionsListResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    suggestions: Annotated[tuple[EmployeeSuggestion, ...], Field(max_length=50)]
    next_before_id: Revision | None
    supports_outcomes: bool = False


SUGGESTION_ROUTES = (
    *REVIEW_ROUTES,
    ("/suggestions/submit", "submitServiceSuggestion", SubmitSuggestionBody, SubmitSuggestionResponse),
    ("/suggestions/list", "listServiceSuggestions", SuggestionsQuery, SuggestionsListResponse),
)


class ServiceSuggestions:
    def __init__(self, database, *, source_instance):
        self.store = ServiceStore(database, source_instance=source_instance)

    def _submit(self, actor, command_id, message):
        # Do not hold a database connection for the Windows directory lookup.
        # Recheck the grant under the same lock as a manager changing access.
        with self.store.transaction() as connection:
            self.store.state(connection)
            authorize_permission(connection, actor, "submit_suggestions")
        name = current_account_name(actor.sid, allow_unavailable=True)
        with self.store.transaction(write=True) as connection:
            self.store.state(connection, lock=True)
            authorize_permission(connection, actor, "submit_suggestions")
            prior = connection.execute(
                "SELECT suggestion_id,message FROM companion_service.suggestions WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, command_id),
            ).fetchone()
            if prior:
                return str(prior["suggestion_id"]) if prior["message"] == message else None
            row = connection.execute(
                "INSERT INTO companion_service.suggestions (actor_sid,command_id,submitted_by,message) "
                "SELECT sid,%s,coalesce(%s,account_name,sid),%s FROM companion_service.principals WHERE sid=%s "
                "RETURNING suggestion_id",
                (command_id, name, message, actor.sid),
            ).fetchone()
        return str(row["suggestion_id"])

    def _list(self, actor, query):
        with self.store.transaction() as connection:
            self.store.state(connection)
            authorize(connection, actor, write=True)
            before = int(query.before_id) if query.before_id is not None else None
            rows = connection.execute(
                "SELECT suggestion_id::text AS suggestion_id,submitted_by,submitted_at,message "
                "FROM companion_service.suggestions WHERE (%s::bigint IS NULL OR suggestions.suggestion_id<%s) "
                "ORDER BY suggestions.suggestion_id DESC LIMIT %s",
                (before, before, query.limit + 1),
            ).fetchall()
            items = rows[: query.limit]
            personal = has_personal_settings(connection)
            outcomes = query.include_outcomes and personal and supports_outcomes(connection)
            if items and personal:
                reviews = admin_reviews(connection, [int(row["suggestion_id"]) for row in items])
                for item in items:
                    review = reviews[item["suggestion_id"]]
                    if not query.include_outcomes and review.state in OUTCOME_TO_LEGACY:
                        review = review.model_copy(update={"state": OUTCOME_TO_LEGACY[review.state]})
                    item["review"] = review
        page = tuple(EmployeeSuggestion(**row) for row in items)
        return page, page[-1].suggestion_id if len(rows) > query.limit else None, outcomes

    def execute(self, actor, context, request):
        if request.path == "/suggestions/mine":
            return list_mine(self.store, actor, context, request)
        if request.path == "/suggestions/review":
            return review_suggestion(self.store, actor, context, request)
        envelope = {"contract": "companion-v1", "context": context}
        if request.path == "/suggestions/submit":
            command = parse_body(request.body, SubmitSuggestionBody)
            if command.expected_context != context:
                raise ContextChanged
            identity = self._submit(actor, UUID(request.command_id), command.message)
            if identity is None:
                return 409, {"error": "changed_command"}
            return 200, SubmitSuggestionResponse(**envelope, suggestion_id=identity).model_dump(mode="json")
        query = parse_body(request.body, SuggestionsQuery)
        rows, before, outcomes = self._list(actor, query)
        result = SuggestionsListResponse(
            **envelope, suggestions=rows, next_before_id=before, supports_outcomes=outcomes
        )
        return 200, result.model_dump(mode="json", exclude=None if query.include_outcomes else {"supports_outcomes"})

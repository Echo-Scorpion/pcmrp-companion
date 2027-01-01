"""Private suggestion status. Only the administrator projection includes links and notes."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import AfterValidator, Field, StringConstraints, model_validator

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .personal_schema import has_personal_settings, supports_outcomes
from .policy_values import Model
from .store import authorize
from .users import authorize_permission


def _plain_text(message):
    if any(ord(char) < 32 and char not in "\t\r\n" for char in message):
        raise ValueError("Suggestion contains unsupported control characters")
    return message


SuggestionMessage = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000), AfterValidator(_plain_text)
]
ReviewText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=800), AfterValidator(_plain_text)
]
ReviewState = Literal["received", "reviewing", "resolved", "in_progress", "complete", "not_doing"]
# Earlier inboxes and sender histories discard the entire page on an unknown state.
OUTCOME_TO_LEGACY = {"in_progress": "reviewing", "complete": "resolved", "not_doing": "resolved"}


class SuggestionReview(Model):
    revision: Revision | None
    updated_at: datetime | None
    state: ReviewState
    linked_to: Revision | None
    linked_count: Annotated[int, Field(ge=0)]
    internal_note: ReviewText | None
    reply: ReviewText | None


class ReviewSuggestionBody(Model):
    expected_context: ServiceContext
    suggestion_id: Revision
    expected_revision: Revision | None
    # Keep stored commands replayable when the original request had no state guard.
    expected_state: ReviewState | None = Field(default=None, exclude_if=lambda state: state is None)
    state: Literal[ReviewState, "linked"]
    linked_to: Revision | None = None
    internal_note: ReviewText | None = None
    reply: ReviewText | None = None

    @model_validator(mode="after")
    def valid_link(self):
        if (self.state == "linked") != (self.linked_to is not None) or self.suggestion_id == self.linked_to:
            raise ValueError("A link requires another suggestion")
        return self


class ReviewSuggestionResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


class MySuggestionsQuery(Model):
    expected_context: ServiceContext
    include_outcomes: bool = False
    before_id: Revision | None = None
    limit: Annotated[int, Field(ge=1, le=25)] = 10


class SuggestionStatus(Model):
    state: ReviewState
    updated_at: datetime
    reply: ReviewText | None


class MySuggestion(Model):
    suggestion_id: Revision
    submitted_at: datetime
    message: SuggestionMessage
    history: Annotated[tuple[SuggestionStatus, ...], Field(max_length=10)]


class MySuggestionsResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    suggestions: Annotated[tuple[MySuggestion, ...], Field(max_length=25)]
    next_before_id: Revision | None


REVIEW_ROUTES = (
    ("/suggestions/mine", "listMySuggestions", MySuggestionsQuery, MySuggestionsResponse),
    ("/suggestions/review", "reviewServiceSuggestion", ReviewSuggestionBody, ReviewSuggestionResponse),
)


def _mine(connection, actor, query):
    before = int(query.before_id) if query.before_id else None
    rows = connection.execute(
        "SELECT suggestion_id, submitted_at, message FROM companion_service.suggestions "
        "WHERE actor_sid=%s AND (%s::bigint IS NULL OR suggestion_id<%s) "
        "ORDER BY suggestion_id DESC LIMIT %s",
        (actor.sid, before, before, query.limit + 1),
    ).fetchall()
    page = rows[: query.limit]
    histories = {row["suggestion_id"]: [] for row in page}
    # Never join another suggestion, principal or private note into the sender projection.
    events = connection.execute(
        "SELECT id, state, updated_at, reply FROM unnest(%s::bigint[]) ids(id) "
        "CROSS JOIN LATERAL (SELECT state, updated_at, reply, revision FROM companion_service.suggestion_reviews "
        "WHERE suggestion_id=id AND sender_visible ORDER BY revision DESC LIMIT 10) recent "
        "ORDER BY recent.revision DESC",
        (list(histories),),
    )
    for event in events:
        if not query.include_outcomes:
            event["state"] = OUTCOME_TO_LEGACY.get(event["state"], event["state"])
        histories[event.pop("id")].append(SuggestionStatus(**event))
    items = tuple(
        MySuggestion(
            suggestion_id=str(row["suggestion_id"]),
            submitted_at=row["submitted_at"],
            message=row["message"],
            history=tuple(histories[row["suggestion_id"]]),
        )
        for row in page
    )
    return items, items[-1].suggestion_id if len(rows) > query.limit else None


def list_mine(store, actor, context, request):
    query = parse_body(request.body, MySuggestionsQuery)
    if query.expected_context != context:
        raise ContextChanged
    with store.transaction() as connection:
        store.state(connection)
        authorize_permission(connection, actor, "submit_suggestions")
        if not has_personal_settings(connection):
            return 503, {"error": "unavailable"}
        items, before = _mine(connection, actor, query)
    result = MySuggestionsResponse(contract="companion-v1", context=context, suggestions=items, next_before_id=before)
    return 200, result.model_dump(mode="json")


def admin_reviews(connection, ids):
    rows = connection.execute(
        """
        SELECT s.suggestion_id::text AS id, latest.revision::text, latest.updated_at,
               coalesce(latest.state,'received') AS state, latest.linked_to::text,
               manual.internal_note, previous.reply,
               (SELECT count(*) FROM companion_service.suggestion_reviews link
                WHERE link.linked_to=s.suggestion_id AND NOT EXISTS
                    (SELECT 1 FROM companion_service.suggestion_reviews newer
                     WHERE newer.suggestion_id=link.suggestion_id AND newer.revision>link.revision)) AS linked_count
        FROM companion_service.suggestions s
        LEFT JOIN LATERAL (
            SELECT revision, updated_at, state, linked_to FROM companion_service.suggestion_reviews
            WHERE suggestion_id=s.suggestion_id ORDER BY revision DESC LIMIT 1
        ) latest ON true
        LEFT JOIN LATERAL (
            SELECT internal_note FROM companion_service.suggestion_reviews
            WHERE suggestion_id=s.suggestion_id AND command_id IS NOT NULL ORDER BY revision DESC LIMIT 1
        ) manual ON true
        LEFT JOIN LATERAL (
            SELECT reply FROM companion_service.suggestion_reviews
            WHERE suggestion_id=s.suggestion_id AND reply IS NOT NULL ORDER BY revision DESC LIMIT 1
        ) previous ON true
        WHERE s.suggestion_id=ANY(%s::bigint[])
        """,
        (ids,),
    )
    return {row.pop("id"): SuggestionReview(**row) for row in rows}


def _record(connection, actor, key, command):
    body = command.model_dump(mode="json")
    prior = connection.execute(
        "SELECT revision, request FROM companion_service.suggestion_reviews WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, key),
    ).fetchone()
    if prior:
        return (prior["revision"], None) if prior["request"] == body else (None, "changed_command")
    identity = int(command.suggestion_id)
    target = int(command.linked_to) if command.linked_to else None
    rows = admin_reviews(connection, [identity, target] if target else [identity])
    current = rows.get(command.suggestion_id)
    if not current:
        return None, "not_found"
    if current.revision != command.expected_revision:
        return None, "stale_suggestion"
    # Legacy editors echo the displayed status even for a note-only change.
    # Require the actual outcome before replacing it with a legacy status or a link.
    if command.expected_state is not None:
        if command.expected_state != current.state:
            return None, "stale_suggestion"
    elif current.state in OUTCOME_TO_LEGACY and command.state not in OUTCOME_TO_LEGACY:
        return None, "stale_suggestion"
    state = command.state
    if target:
        parent = rows.get(command.linked_to)
        if not parent or parent.linked_to or current.linked_count:
            return None, "invalid_suggestion_link"
        state = parent.state
    # A private edit must not change the sender's timeline, even its count or timestamps.
    visible = current.state != state or command.reply is not None
    result = connection.execute(
        "INSERT INTO companion_service.suggestion_reviews "
        "(suggestion_id, actor_sid, command_id, request, state, linked_to, internal_note, reply, sender_visible) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING revision",
        (identity, actor.sid, key, Jsonb(body), state, target, command.internal_note, command.reply, visible),
    ).fetchone()
    # A duplicate follows only changes in state. Never propagate a reply, note or source text.
    if current.linked_count and current.state != state:
        connection.execute(
            "INSERT INTO companion_service.suggestion_reviews "
            "(suggestion_id, actor_sid, state, linked_to, sender_visible) "
            "SELECT link.suggestion_id,%s,%s,%s,true FROM companion_service.suggestion_reviews link "
            "WHERE link.linked_to=%s AND NOT EXISTS (SELECT 1 FROM companion_service.suggestion_reviews newer "
            "WHERE newer.suggestion_id=link.suggestion_id AND newer.revision>link.revision)",
            (actor.sid, state, identity, identity),
        )
    return result["revision"], None


def review_suggestion(store, actor, context, request):
    command = parse_body(request.body, ReviewSuggestionBody)
    if command.expected_context != context:
        raise ContextChanged
    with store.transaction(write=True) as connection:
        store.state(connection, lock=True)
        authorize(connection, actor, write=True)
        if not has_personal_settings(connection):
            return 503, {"error": "unavailable"}
        if command.state in OUTCOME_TO_LEGACY and not supports_outcomes(connection):
            return 409, {"error": "outcome_unavailable"}
        revision, error = _record(connection, actor, UUID(request.command_id), command)
    if error:
        return 409, {"error": error}
    result = ReviewSuggestionResponse(contract="companion-v1", context=context, revision=str(revision))
    return 200, result.model_dump(mode="json")

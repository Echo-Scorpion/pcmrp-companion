"""Current Kanban rules. Only an Administrator can change them, even on a supervisor's device."""

from psycopg.types.json import Jsonb

from . import shared_tags
from .company_catalog import require_tags
from .kanban_links import authorize_links
from .kanban_values import KanbanAccess, KanbanBulk, KanbanPolicy, KanbanReview, KanbanSettingsChange
from .lean_kanban import RefillCommand, SaveCards
from .lean_values import LeanConflict, stored
from .sop_access import tag_policy
from .store import Forbidden, authorize
from .systems import require_system
from .users import authorize_permission


def policy(connection):
    row = connection.execute(
        "SELECT revision,policy FROM companion_service.kanban_settings ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    return (str(row["revision"]), stored(KanbanPolicy, row["policy"])) if row else ("0", KanbanPolicy())


def card_visibility(connection, sid):
    revision, settings = policy(connection)
    shared_revision, groups = tag_policy(connection)
    return shared_tags.visibility(
        connection,
        denied=shared_tags.denied_tags(groups, settings.private_tags, sid),
        policy_version=revision,
        shared_version=shared_revision,
    )


def access(connection, actor, role):
    revision, settings = policy(connection)
    try:
        require_system(connection, actor, "kanban", supervise=True)
        supervisor = True
    except Forbidden:
        supervisor = False
    try:
        authorize_permission(connection, actor, "purchasing")
        purchasing = supervisor
    except Forbidden:
        purchasing = False
    _, groups = tag_policy(connection)
    private = [] if supervisor else shared_tags.denied_tags(groups, settings.private_tags, actor.sid)
    return (
        KanbanAccess(
            revision=revision,
            can_request=supervisor or settings.operator_actions != "view",
            can_confirm=supervisor or settings.operator_actions == "confirm",
            can_configure=role == "Administrator",
            policy=settings if supervisor else None,
            restricted_tags=shared_tags.labels(groups, kanban=True, private=settings.private_tags)
            if supervisor
            else (),
        ),
        purchasing,
        private,
    )


def authorize_command(connection, actor, role, body):
    """Check current grants before looking up even an old command receipt."""
    if isinstance(body, KanbanSettingsChange):
        authorize(connection, actor, write=True)
    elif isinstance(body, RefillCommand):
        rights, _, private = access(connection, actor, role)
        if (body.action == "request" and not rights.can_request) or (
            body.action == "refill" and not rights.can_confirm
        ):
            raise Forbidden("The employee can only view this refill")
        if (
            private
            and connection.execute(
                "SELECT 1 FROM (" + shared_tags.HIDDEN + ") AS hidden WHERE card_id=%s",
                (private, body.card_id),
            ).fetchone()
        ):
            raise Forbidden("The card requires supervision")
        if body.line:
            authorize_permission(connection, actor, "purchasing")
    elif isinstance(body, SaveCards) and any(change.card.supplier for change in body.rows):
        authorize_permission(connection, actor, "purchasing")
    elif isinstance(body, KanbanBulk) and body.patch.supplier:
        authorize_permission(connection, actor, "purchasing")
    elif isinstance(body, KanbanReview):
        if connection.execute(
            "SELECT 1 FROM companion_service.kanban_submissions s LEFT JOIN companion_service.lean_cards c "
            "ON (s.card_id,s.base_version)=(c.card_id,c.version) WHERE s.submission=%s "
            "AND (s.card ? 'supplier' OR c.card ? 'supplier')",
            (int(body.submission),),
        ).fetchone():
            authorize_permission(connection, actor, "purchasing")
    authorize_links(connection, actor, body)


def configure(connection, actor, body):
    revision, prior = policy(connection)
    if body.expected_revision != revision:
        raise LeanConflict("kanban_policy")
    require_tags(connection, body.policy.private_tags, prior.private_tags)
    version = int(revision) + 1
    connection.execute(
        "INSERT INTO companion_service.kanban_settings(revision,policy,actor_sid) VALUES (%s,%s,%s)",
        (version, Jsonb(body.policy.model_dump(mode="json")), actor.sid),
    )
    return "kanban_configured", version, "Kanban"

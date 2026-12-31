"""Exact-card authoring for signed Windows supervisors at the staff capture origin."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from . import kanban_access, kanban_catalog, lean_cards
from .api_contract import Cursor, Revision
from .company_catalog import TagSettings, shared_tag_settings
from .kanban_values import KanbanHeadings, KanbanTag
from .lean_kanban import CardChange, KanbanCard, SaveCards
from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, LeanResponse, scan_grid
from .skills_station import training_origin
from .store import Forbidden
from .systems import require_system
from .users import authorize_permission


class KanbanPhoneQuery(LeanBody):
    card_id: LeanId
    intent: Literal["new", "edit"]
    label_version: Revision | None = None

    @model_validator(mode="after")
    def printed_card(self):
        if self.intent == "new" and self.label_version:
            raise ValueError("A printed version can only open an existing card")
        return self


class KanbanPhoneView(LeanResponse):
    tag_settings: TagSettings | None = Field(default=None, exclude_if=lambda value: value is None)
    card_id: LeanId
    version: Cursor
    card: KanbanCard | None
    policy_revision: Cursor
    approval_required: bool
    purchasing: bool
    procedures: bool
    headings: KanbanHeadings
    restricted_tags: tuple[KanbanTag, ...]


class KanbanPhoneSave(SaveCards):
    """Preserve SaveCards authorization and bind each phone confirmation to the displayed policy."""

    rows: Annotated[tuple[CardChange, ...], Field(min_length=1, max_length=1)]
    note: LeanLabel
    expected_policy: Cursor
    expected_review: bool

    @model_validator(mode="after")
    def active_only(self):
        if self.rows[0].card.retired:
            raise ValueError("Retire cards at a workstation")
        return self


def _url():
    origin = training_origin("PCMRP_CAPTURE_ORIGIN")
    return origin + "/capture/#kanban" if origin and len(origin) <= 120 else None


def launch():
    url = _url()
    return {"phone_url": url, "phone_grid": scan_grid(url)} if url else {}


def authorize(connection, actor, body):
    # This applies before replay as well as fresh reads and writes. A procedure
    # pairing ticket and the employee session mechanism confer no card access.
    if actor.session_digest is not None or not _url():
        raise Forbidden("Use a Windows identity on the configured staff site")
    if isinstance(body, KanbanPhoneSave):
        change = body.rows[0]
        if change.expected_version != "0":
            # Removing buyer information also requires the original permission
            # on a retry, even after another version has replaced this card.
            prior = connection.execute(
                "SELECT retired,card ? 'supplier' AS protected FROM companion_service.lean_cards "
                "WHERE card_id=%s AND version=%s",
                (change.card.card_id, int(change.expected_version)),
            ).fetchone()
            if prior and prior["retired"]:
                raise LeanConflict("stale_lean")
            if prior and prior["protected"] and not change.card.supplier:
                authorize_permission(connection, actor, "purchasing")


def read(connection, actor, query, role):
    rights, purchasing, _ = kanban_access.access(connection, actor, role)
    if not rights.policy:
        raise Forbidden("Kanban supervision is required")
    latest = kanban_catalog.current(connection, query.card_id)
    if not latest and query.intent == "edit":
        raise LeanConflict("lean_missing")
    if latest and (query.intent == "new" or latest["retired"]):
        raise LeanConflict("stale_lean")
    version = str(latest["version"]) if latest else "0"
    if query.label_version and query.label_version != version:
        raise LeanConflict("stale_lean")
    if latest and latest["card"].get("supplier") and not purchasing:
        raise Forbidden("Purchasing permission is required to edit supplier terms")
    if latest and latest["state"] in ("requested", "reordered"):
        raise LeanConflict("lean_open_pull")
    pending = (
        latest["pending"]
        if latest
        else connection.execute(
            "SELECT 1 FROM companion_service.kanban_submissions s LEFT JOIN companion_service.kanban_decisions d "
            "USING(submission) WHERE card_id=%s AND d.submission IS NULL",
            (query.card_id,),
        ).fetchone()
    )
    if pending:
        raise LeanConflict("kanban_pending")
    try:
        require_system(connection, actor, "procedures")
        procedures = True
    except Forbidden:
        procedures = False
    return dict(
        card_id=query.card_id,
        version=version,
        card=kanban_catalog.visible_card(latest["card"], purchasing) if latest else None,
        policy_revision=rights.revision,
        approval_required=rights.policy.approval_required,
        headings=rights.policy.headings,
        restricted_tags=rights.restricted_tags,
        tag_settings=shared_tag_settings(connection),
        purchasing=purchasing,
        procedures=procedures,
    )


def save(connection, actor, command):
    # The single-card receipt already carries the exact ID, version or review
    # submission. Bulk results require a positive prior version and cannot
    # describe a newly created card.
    _, settings = kanban_access.policy(connection)
    if settings.approval_required != command.expected_review:
        raise LeanConflict("kanban_policy")
    return lean_cards.save(connection, actor, command)

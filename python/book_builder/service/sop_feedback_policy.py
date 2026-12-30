"""Supervisor feedback choices follow an instruction ID across every paper revision."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor
from .lean_values import LeanBody, LeanConflict, LeanId, LeanResponse, LeanText
from .sop_feedback_schema import has_sop_feedback
from .sop_sites import hidden_for

Count = Annotated[int, Field(ge=0)]


class SopFeedbackQuery(LeanBody):
    procedure_id: LeanId | None = None


class SopFeedbackPolicy(LeanResponse):
    revision: Cursor
    procedure_id: LeanId | None
    enabled: bool | None
    future_enabled: bool
    existing_total: Count
    existing_enabled: Count


class SopFeedbackChange(LeanBody):
    expected_revision: Cursor
    scope: Literal["procedure", "existing", "future", "all"]
    procedure_id: LeanId | None = None
    expected_total: Count | None = None
    enabled: bool
    note: LeanText

    @model_validator(mode="after")
    def target(self):
        if (self.scope == "procedure") != bool(self.procedure_id):
            raise ValueError("Choose an instruction ID only for an individual change")
        if (self.scope in ("existing", "all")) != (self.expected_total is not None):
            raise ValueError("Check the instruction count before replacing existing settings")
        return self


def feedback_enabled(db, key):
    if not has_sop_feedback(db):
        return True
    return db.execute(
        "SELECT coalesce((SELECT enabled FROM companion_service.sop_feedback_targets "
        "WHERE procedure_id=%s ORDER BY revision DESC LIMIT 1),"
        "(SELECT future_enabled FROM companion_service.sop_feedback_changes ORDER BY revision DESC LIMIT 1),"
        "true) AS enabled",
        (key,),
    ).fetchone()["enabled"]


def _settings(db, key, actor):
    if not has_sop_feedback(db):
        raise LeanConflict("sop_feedback_settings")
    data = db.execute(
        """
        WITH latest AS (
          SELECT revision,future_enabled FROM companion_service.sop_feedback_changes ORDER BY revision DESC LIMIT 1
        ), defaults AS (
          SELECT coalesce((SELECT revision FROM latest),0)::text AS revision,
                 coalesce((SELECT future_enabled FROM latest),true) AS future_enabled
        ), choices AS (
          SELECT p.procedure_id,coalesce(t.enabled,d.future_enabled) AS enabled
          FROM companion_service.lean_procedures p CROSS JOIN defaults d
          LEFT JOIN LATERAL (SELECT enabled FROM companion_service.sop_feedback_targets
                            WHERE procedure_id=p.procedure_id ORDER BY revision DESC LIMIT 1) t ON true
          WHERE p.revision=1 AND NOT p.procedure_id=ANY(%s::text[])
        )
        SELECT d.revision,d.future_enabled,(SELECT count(*) FROM choices) AS existing_total,
               (SELECT count(*) FROM choices WHERE enabled) AS existing_enabled,
               (SELECT enabled FROM choices WHERE procedure_id=%s) AS enabled
        FROM defaults d
        """,
        (hidden_for(db, actor) if key else [], key),
    ).fetchone()
    if key and data["enabled"] is None:
        raise LeanConflict("lean_missing")
    return {**data, "procedure_id": key}


def report(db, actor, query, _role):
    return _settings(db, query.procedure_id, actor)


def configure(db, actor, command):
    # The signed Lean command holds the state lock across the count, log and target rows.
    key = command.procedure_id
    before = _settings(db, key, actor)
    if command.expected_revision != before["revision"] or (
        command.expected_total is not None and command.expected_total != before["existing_total"]
    ):
        raise LeanConflict("stale_lean")
    revision = int(before["revision"]) + 1
    future = command.enabled if command.scope in ("all", "future") else before["future_enabled"]
    db.execute(
        "INSERT INTO companion_service.sop_feedback_changes"
        "(revision,scope,procedure_id,enabled,future_enabled,existing_total,note,actor_sid) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (revision, command.scope, key, command.enabled, future, before["existing_total"], command.note, actor.sid),
    )
    if command.scope == "future":
        # Only unbound IDs still inherit the previous default. Freeze it once, even for
        # drafts, so later revisions and historical printouts keep the same behavior.
        if future != before["future_enabled"]:
            db.execute(
                "INSERT INTO companion_service.sop_feedback_targets(procedure_id,revision,enabled) "
                "SELECT p.procedure_id,%s,%s FROM companion_service.lean_procedures p WHERE p.revision=1 "
                "AND NOT EXISTS (SELECT 1 FROM companion_service.sop_feedback_targets t WHERE t.procedure_id=p.procedure_id)",
                (revision, before["future_enabled"]),
            )
    else:
        db.execute(
            "INSERT INTO companion_service.sop_feedback_targets(procedure_id,revision,enabled) "
            "SELECT procedure_id,%s,%s FROM companion_service.lean_procedures "
            "WHERE revision=1 AND (%s::text IS NULL OR procedure_id=%s)",
            (revision, command.enabled, key, key),
        )
    return "sop_configured", revision, key or "Feedback"

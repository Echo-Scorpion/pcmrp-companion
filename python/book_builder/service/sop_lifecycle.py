"""Retire a current approval without deleting its number or its run evidence."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from pcmrp.search import SearchQuery

from . import sop_access, sop_review, sop_sources
from .api_contract import Cursor, Revision
from .history_names import history_names
from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, LeanQuery, LeanResponse, LeanText
from .policy_values import Model

Blocker = Literal[
    "review", "run", "hold", "task", "parent", "card", "copy", "post", "course", "matrix", "target", "links", "source"
]
Reason = Annotated[LeanText, Field(max_length=160)]


class SopLifecycleQuery(LeanQuery):
    procedure_id: LeanId | None = None

    @model_validator(mode="after")
    def exact_or_list(self):
        if self.procedure_id and (self.search or self.offset):
            raise ValueError("Use an exact reference or search the archive")
        return self


class SopSetArchived(LeanBody):
    procedure_id: LeanId
    revision: Revision
    expected_version: Cursor
    archived: bool
    reason: Reason


class SopLifecycleItem(Model):
    procedure_id: LeanId
    title: LeanLabel
    station: LeanLabel
    revision: Revision
    version: Cursor
    archived: bool
    reason: Reason | None
    decided_by: LeanLabel | None
    decided_at: datetime | None
    blockers: tuple[Blocker, ...]


class SopLifecycle(LeanResponse):
    items: tuple[SopLifecycleItem, ...]
    next_offset: int | None


def is_archived(db, key):
    return bool(
        db.execute("SELECT 1 FROM companion_service.archived_procedures WHERE procedure_id=%s", (key,)).fetchone()
    )


def active(db, key):
    if is_archived(db, key):
        raise LeanConflict("lean_missing")


_LIST = """
    SELECT p.procedure_id,p.revision::text AS revision,p.summary->>'title' AS title,p.summary->>'station' AS station,
           coalesce(l.version,0)::text AS version,coalesce(l.archived,false) AS archived,
           l.reason,l.actor_sid,l.decided_at
    FROM companion_service.lean_procedures p
    LEFT JOIN LATERAL (
        SELECT * FROM companion_service.sop_lifecycle h
        WHERE h.procedure_id=p.procedure_id ORDER BY h.version DESC LIMIT 1
    ) l ON true
    WHERE p.revision=(SELECT max(a.revision) FROM companion_service.lean_reviews a
                      WHERE a.procedure_id=p.procedure_id AND a.outcome='approved')
      AND NOT p.procedure_id=ANY(%(hidden)s::text[])
"""


def _blockers(db, row):
    from . import lean_instructions
    from .sop_lifecycle_uses import ACTIVE_USES

    key = row["procedure_id"]
    revision = row["revision"]
    issues = []
    if lean_instructions._library_held(db, key):
        issues.append("hold")
    if row["archived"]:
        content = lean_instructions._content(db, key, revision)
        try:
            # Linked procedures must first come back into service. If a newer
            # child exists, its ordinary warning / work-pause policy still applies.
            sop_review.changed_links(db, content)
        except LeanConflict:
            issues.append("links")
        try:
            sop_sources.check_approval(db, content)
        except LeanConflict:
            issues.append("source")
        return tuple(issues)
    uses = db.execute(ACTIVE_USES, {"key": key, "revision": int(revision)}).fetchone()
    return tuple(issues + [name for name, value in uses.items() if value])


def _lookup(db, actor, query):
    params = {"hidden": sop_access.blocked_ids(db, actor.sid, True)}
    if query.procedure_id:
        rows = db.execute(_LIST + " AND p.procedure_id=%(key)s", params | {"key": query.procedure_id}).fetchall()
        if not rows:
            raise LeanConflict("lean_missing")
        return rows
    where = " AND l.archived"
    for i, pattern in enumerate(SearchQuery(query.search.casefold()).patterns):
        params[f"term{i}"] = pattern
        where += rf" AND p.search_key LIKE %(term{i})s ESCAPE E'\\'"
    return db.execute(
        _LIST + where + " ORDER BY l.decided_at DESC,p.procedure_id LIMIT 31 OFFSET %(offset)s",
        params | {"offset": query.offset},
    ).fetchall()


def browse(db, actor, query, _role):
    rows = _lookup(db, actor, query)
    names = history_names(db, [r["actor_sid"] for r in rows if r["actor_sid"]])
    for row in rows[:30]:
        who = row.pop("actor_sid")
        row["decided_by"] = names.get(who, "Employee") if who else None
        row["blockers"] = _blockers(db, row)
    return {"items": tuple(rows[:30]), "next_offset": query.offset + 30 if len(rows) > 30 else None}


def decide(db, actor, body):
    # execute_lean serializes this check and insertion with edits, new links
    # and tasks. It also replays the original command ID without toggling again.
    [row] = _lookup(db, actor, body)
    if (
        row["version"] != body.expected_version
        or row["revision"] != body.revision
        or row["archived"] == body.archived
        or _blockers(db, row)
    ):
        raise LeanConflict("stale_lean")
    version = int(body.expected_version) + 1
    db.execute(
        "INSERT INTO companion_service.sop_lifecycle(procedure_id,version,revision,archived,reason,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (body.procedure_id, version, int(body.revision), body.archived, body.reason, actor.sid),
    )
    return "recorded", version, body.procedure_id

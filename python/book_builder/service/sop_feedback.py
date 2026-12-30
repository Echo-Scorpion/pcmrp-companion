"""Separate feedback I submitted from open corrections on approved revisions I wrote."""

from datetime import datetime

from pydantic import model_validator

from .api_contract import Revision
from .lean_procedures import Language, StepNumber
from .lean_values import LeanBody, LeanId, LeanLabel, LeanOffset, LeanResponse, LeanText
from .policy_values import Model
from .sop_access import RECORD_VISIBLE, blocked_ids, dispatch_scope
from .store import Forbidden
from .systems import employee_systems


def feedback_code(key: LeanId, revision: Revision):
    return f"FEEDBACK/{key}/{revision}"


# A printed sheet can be older than the latest approval. Check its actual
# writer, never the current editor, owner, reviewer or feedback sender.
# Keep the same live scope before counting, paging or reserving a notice.
_AUTHOR_FEEDBACK = f"""
    FROM companion_service.lean_records r
    JOIN companion_service.lean_procedures p ON p.procedure_id=r.procedure_id AND p.revision=r.revision
    LEFT JOIN companion_service.lean_resolutions s ON s.record_id=r.record_id
    WHERE p.actor_sid=%(sid)s AND r.action='feedback' AND s.record_id IS NULL
      AND r.procedure_id<>ALL(%(hidden)s::text[])
      AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=r.procedure_id)
      AND EXISTS (SELECT 1 FROM companion_service.lean_reviews v WHERE v.procedure_id=r.procedure_id
                  AND v.revision=r.revision AND v.outcome='approved')
      AND (%(documents)s OR NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(p.content->'steps') step WHERE step ? 'document_source'))
      AND {RECORD_VISIBLE}
"""


def _author_scope(db, actor, access, hidden=None):
    if "procedures" not in access.supervised:
        raise Forbidden("Procedure supervision required")
    return dispatch_scope(actor, access) | {
        "hidden": blocked_ids(db, actor.sid, True) if hidden is None else hidden,
        "documents": "documents" in access.enabled,
    }


def author_count(db, actor, access, hidden=None):
    params = _author_scope(db, actor, access, hidden)
    return db.execute("SELECT count(*) AS total " + _AUTHOR_FEEDBACK, params).fetchone()["total"]


def author_alerts(db, actor, access):
    return db.execute(
        "SELECT r.record_id,(r.recorded_at AT TIME ZONE 'UTC')::date AS day " + _AUTHOR_FEEDBACK,
        _author_scope(db, actor, access),
    )


def author_inbox(db, actor, access, offset):
    return db.execute(
        "SELECT f.*,a.assignee,a.version FROM ("
        "SELECT r.*,p.summary->>'title' AS procedure_title,s.resolution,s.actor_sid AS resolved_by,s.resolved_at "
        + _AUTHOR_FEEDBACK
        + " ORDER BY r.recorded_at DESC,r.record_id LIMIT 21 OFFSET %(offset)s) f "
        "LEFT JOIN LATERAL (SELECT assignee,version FROM companion_service.sop_assignments a "
        "WHERE a.record_id=f.record_id ORDER BY version DESC LIMIT 1) a ON true "
        "ORDER BY f.recorded_at DESC,f.record_id",
        _author_scope(db, actor, access) | {"offset": offset},
    ).fetchall()


class SopMyFeedbackQuery(LeanBody):
    procedure_id: LeanId | None = None
    revision: Revision | None = None
    open_only: bool = False
    offset: LeanOffset = 0

    @model_validator(mode="after")
    def linked(self):
        if self.revision and not self.procedure_id:
            raise ValueError("A revision needs an instruction ID")
        return self


class SopMyFeedbackItem(Model):
    record_id: LeanId
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    station: LeanLabel
    recorded_at: datetime
    language: Language
    step: StepNumber | None
    note: LeanText
    job: LeanLabel | None
    resolution: LeanText | None
    resolved_at: datetime | None


class SopMyFeedback(LeanResponse):
    items: tuple[SopMyFeedbackItem, ...]
    next_offset: LeanOffset | None


def mine(db, actor, query, role):
    access = employee_systems(db, actor, role)
    # Apply both access filters before paging. An excluded instruction cannot
    # leak a title, a linked subject, an extra page or another employee's note.
    # verify_operation checked the name against the immutable released route
    # at submission. Recheck current job membership and the same numbered
    # position. Only timers and runs require the worker assigned to that step.
    rows = db.execute(
        """
        SELECT r.record_id,r.procedure_id,r.revision::text AS revision,
               p.summary->>'title' AS title,p.summary->>'station' AS station,r.recorded_at,
               r.details->>'language' AS language,(r.details->>'step')::integer AS step,
               r.details->>'note' AS note,r.details->>'job' AS job,s.resolution,s.resolved_at
        FROM companion_service.lean_records r
        JOIN companion_service.lean_procedures p ON p.procedure_id=r.procedure_id AND p.revision=r.revision
        LEFT JOIN companion_service.lean_resolutions s ON s.record_id=r.record_id
        WHERE r.actor_sid=%(sid)s AND r.action='feedback'
          AND r.procedure_id<>ALL(%(hidden)s::text[])
          AND (%(key)s::text IS NULL OR r.procedure_id=%(key)s)
          AND (%(revision)s::bigint IS NULL OR r.revision=%(revision)s)
          AND (NOT %(open_only)s OR s.record_id IS NULL)
          AND ((r.details->>'operation_id' IS NULL AND coalesce(upper(r.job),'') !~ '^WO-[0-9A-F]{16}$')
               OR (%(dispatch)s AND EXISTS (
                   SELECT 1 FROM companion_service.dispatch_current j WHERE j.job_id=upper(r.job)
                   AND (%(dispatch_supervisor)s OR %(sid)s=ANY(j.assigned_sids))
                   AND (r.operation IS NULL OR
                        jsonb_array_length(j.snapshot#>'{route,operations}')=jsonb_array_length(j.progress->'operations'))
                   AND (r.details->>'operation_id' IS NULL OR
                        j.progress->'operations'->((r.details->>'operation_id')::int-1)->'operation_id'=r.details->'operation_id')
               )))
        ORDER BY r.recorded_at DESC,r.record_id LIMIT 21 OFFSET %(offset)s
        """,
        {
            "sid": actor.sid,
            "hidden": blocked_ids(db, actor.sid, "procedures" in access.supervised),
            "dispatch": "dispatch" in access.enabled,
            "dispatch_supervisor": "dispatch" in access.supervised,
            "key": query.procedure_id,
            "revision": int(query.revision) if query.revision else None,
            "open_only": query.open_only,
            "offset": query.offset,
        },
    ).fetchall()
    return {
        "items": tuple(SopMyFeedbackItem(**row) for row in rows[:20]),
        "next_offset": query.offset + 20 if len(rows) > 20 else None,
    }

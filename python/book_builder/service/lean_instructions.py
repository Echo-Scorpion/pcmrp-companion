"""Release and use of an exact instruction revision. Job references do not release or change a Work Order."""

from datetime import date
from typing import NamedTuple
from uuid import uuid4

from psycopg.types.json import Jsonb
from pydantic import TypeAdapter, ValidationError

from . import (
    sop_feedback,
    sop_finder,
    sop_handoff,
    sop_link_pause,
    sop_order,
    sop_organize,
    sop_ownership,
    sop_site_copy,
    sop_sites,
    sop_sources,
    sop_tracking,
)
from .company_catalog import require_tags
from .dispatch_values import JobId
from .history_names import history_names
from .lean_procedures import (
    ProcedureContent,
    ProcedureLogEntry,
    ProcedureSummary,
    ReviewEvidence,
    SopStart,
    evaluate_record,
    review_outcome,
)
from .lean_values import LeanConflict, scan_grid, stored
from .sop_access import RECORD_VISIBLE, approval_policy, blocked_ids, dispatch_scope, reader_print
from .sop_approval_queue import outstanding
from .sop_feedback import feedback_code
from .sop_feedback_policy import feedback_enabled
from .sop_media import bind_media, thumbnail
from .sop_review import changed_links, routing
from .sop_routing import enforce, snapshot
from .sop_routing import for_save as approval_for_save
from .sop_routing import plan as approval_plan
from .sop_scope import normalized, publish_scope
from .systems import employee_systems, require_system

_JOB = TypeAdapter(JobId)

_SUMMARY_FROM = """
    FROM companion_service.lean_procedures p
    LEFT JOIN companion_service.lean_reviews r ON r.procedure_id=p.procedure_id AND r.revision=p.revision
        AND r.ordinal=(SELECT max(ordinal) FROM companion_service.lean_reviews s
                       WHERE s.procedure_id=p.procedure_id AND s.revision=p.revision)
    WHERE true
"""


def _summary_fields(thumbnails=True):
    summary = "p.summary" if thumbnails else "p.summary - 'thumbnail'"
    return (
        "p.procedure_id,p.revision,p.summary->>'_owner_sid' AS owner_sid,"
        + "("
        + summary
        + " - '_approval' - '_site_copy' - '_owner_sid' - '_owner_action' - '_tracking') AS summary"
        + ",p.actor_sid,p.changed_at,r.outcome,r.ordinal,r.reviewed_at"
        + _SUMMARY_FROM
    )


_SUMMARIES = "SELECT " + _summary_fields()


class ApprovedVersion(NamedTuple):
    current: str
    reverify_since: str | None
    reverify_on: date | None


def approved_versions(connection, keys):
    """Call only after checking Procedures access. Include intervening training changes."""
    rows = connection.execute(
        """
        WITH approvals AS (
            SELECT p.procedure_id,max(p.revision) AS current_revision,
                   max(CASE WHEN p.reverify THEN p.revision END) AS training_revision
            FROM companion_service.lean_procedures p JOIN companion_service.lean_reviews r
              ON p.procedure_id=r.procedure_id AND p.revision=r.revision
            WHERE r.outcome='approved' AND p.procedure_id=ANY(%s::text[])
              AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x
                              WHERE x.procedure_id=p.procedure_id)
            GROUP BY p.procedure_id
        )
        SELECT a.*, r.reviewed_at AS training_approved_at FROM approvals a
        LEFT JOIN companion_service.lean_reviews r ON r.procedure_id=a.procedure_id
             AND r.revision=a.training_revision AND r.outcome='approved'
        """,
        (list(keys),),
    ).fetchall()
    return {
        row["procedure_id"]: ApprovedVersion(
            str(row["current_revision"]),
            str(row["training_revision"]) if row["training_revision"] else None,
            # Use the service host's local calendar, as for date.today(), independent of the DB session zone.
            row["training_approved_at"].astimezone().date() if row["training_approved_at"] else None,
        )
        for row in rows
    }


def _summary(row, *, thumbnails=False, writer=None, owner_name=None):
    if not row:
        return None
    return stored(
        ProcedureSummary,
        row["summary"]
        | {
            "procedure_id": row["procedure_id"],
            "revision": str(row["revision"]),
            "raised_on": row["raised_on"].isoformat() if row.get("raised_on") else None,
            "status": row["outcome"] or "draft",
            "approvals": (row["ordinal"] or 0) - int(row["outcome"] == "returned"),
            "changed_at": (row["reviewed_at"] or row["changed_at"]).isoformat(),
            "open_issues": row.get("open_issues"),
            "writer": writer,
            "owner_name": owner_name,
            "return_note": row.get("return_note"),
            "thumbnail": row["summary"].get("thumbnail") if thumbnails else None,
        },
    )


def _latest(connection, key, *, approved=False):
    where = " AND r.outcome='approved'" if approved else ""
    if approved:
        where += " AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=p.procedure_id)"
    return _summary(
        connection.execute(
            _SUMMARIES + " AND p.procedure_id=%s" + where + " ORDER BY p.revision DESC LIMIT 1", (key,)
        ).fetchone()
    )


def matches_approved_instruction(connection, actor, key, revision, operation, parts):
    """Verify a BOM pick without revealing whether an inaccessible procedure exists."""
    from .sop_access import require_reader
    from .store import Forbidden

    try:
        role = require_system(connection, actor, "procedures")
        require_reader(connection, actor, role, key)
    except (Forbidden, LeanConflict):
        return False
    current = _latest(connection, key, approved=True)
    return bool(
        current
        and current.revision == revision
        and (not current.part_number or current.part_number in parts)
        and (not current.operation or current.operation.strip().casefold() == operation.strip().casefold())
    )


def _selected(connection, key, revision, supervise=False):
    row = connection.execute(_SUMMARIES + " AND p.procedure_id=%s AND p.revision=%s", (key, int(revision))).fetchone()
    if not row or (not supervise and row["outcome"] != "approved"):
        raise LeanConflict("lean_missing")
    return _summary(row), row["actor_sid"] if supervise else None


def _content(connection, key, revision):
    row = connection.execute(
        "SELECT content FROM companion_service.lean_procedures WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()
    return stored(ProcedureContent, row["content"])


def _directory(items, code):
    """Resolve short scanner keys only for folders in this caller's approved result."""
    folders = {}
    for item in items:
        folders.update(sop_order.folders(item.folder))
    grid = scan_grid(code) if code and (code == "REQUEST/SOP" or code in folders) else None
    return {"folder_codes": folders, "label_grid": grid}


def catalog(connection, actor, query, role):
    access = employee_systems(connection, actor, role)
    supervise = "procedures" in access.supervised
    if not supervise and query.show not in ("all", "approved"):
        raise LeanConflict("lean_missing")
    if supervise and query.show not in ("approved", "linked", "due"):
        where = (
            " AND p.revision=(SELECT max(revision) FROM companion_service.lean_procedures h "
            "WHERE h.procedure_id=p.procedure_id)"
        )
    else:
        where = (
            " AND p.revision=(SELECT max(revision) FROM companion_service.lean_reviews h "
            "WHERE h.procedure_id=p.procedure_id AND h.outcome='approved')"
        )
    where += (
        " AND NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x WHERE x.procedure_id=p.procedure_id)"
    )
    params = dispatch_scope(actor, access)
    sites = sop_sites.load(connection)
    places = sites.names(actor.sid, supervise) if sites else None
    restricted = sorted(sites.blocked(actor.sid, supervise)) if sites else blocked_ids(connection, actor.sid, supervise)
    if query.site:
        site = normalized(query.site)
        if not sites or site not in sites.allowed(actor.sid, supervise):
            raise LeanConflict("lean_missing")
        where += " AND p.procedure_id=ANY(%(site_keys)s::text[])"
        params["site_keys"] = [key for key in sites.roots if sites.site(key) == site]
    params["restricted"] = restricted
    if restricted:
        where += " AND NOT p.procedure_id=ANY(%(restricted)s::text[])"
    if query.suggest:
        from .sop_suggestions import authoring_choices

        return authoring_choices(connection, actor, query, supervise, _SUMMARY_FROM + where, params)
    issues = (
        "(SELECT count(*) FROM companion_service.lean_records r WHERE r.procedure_id=p.procedure_id "
        "AND (r.held OR r.action='feedback') AND NOT EXISTS "
        "(SELECT 1 FROM companion_service.lean_resolutions x WHERE x.record_id=r.record_id) "
        f"AND {RECORD_VISIBLE})"
    )
    if query.show == "issues":
        where += " AND " + issues + ">0"
    if query.show == "due":
        where += " AND (p.summary->>'review_on')::date<=%(today)s"
        params["today"] = date.today()
    if query.show == "linked":
        where += (
            " AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.content->'steps') step WHERE "
            "EXISTS (SELECT 1 FROM companion_service.lean_reviews a WHERE a.outcome='approved' "
            "AND a.procedure_id=step->'link'->>'procedure_id' AND a.revision>(step->'link'->>'revision')::bigint))"
        )
    if query.show == "returned":
        where += " AND r.outcome='returned'"
    if query.show == "returned_to_me":
        where += " AND r.outcome='returned' AND p.actor_sid=%(sid)s AND r.actor_sid<>%(sid)s"
    if query.show in ("pending", "mine", "contributing", "unassigned"):
        where += " AND (r.outcome IS NULL OR r.outcome='reviewing')"
    if query.show == "unassigned":
        where += (
            " AND NOT EXISTS (SELECT 1 FROM companion_service.sop_reviewers t "
            "WHERE t.procedure_id=p.procedure_id AND t.revision=p.revision)"
        )
    if query.show == "contributing":
        where += sop_handoff.queue_condition(connection, True)
    awaiting = {}
    if (
        supervise
        and not query.directory
        and (query.show == "mine" or (not query.offset and query.show in ("all", "returned_to_me")))
    ):
        awaiting = outstanding(connection, actor.sid)
        for key in restricted:
            awaiting.pop(key, None)
    if query.show == "mine":
        params["ready_ids"] = list(awaiting)
        params["ready_versions"] = list(awaiting.values())
        where += " AND (p.procedure_id,p.revision) IN (SELECT * FROM unnest(%(ready_ids)s::text[],%(ready_versions)s::bigint[]))"
    selection, ordering = sop_finder.filters(query, params, supervise)
    where += selection
    if query.part_number:
        where += " AND p.part_number=%(part)s"
        params["part"] = query.part_number
    if query.operation:
        where += " AND lower(btrim(p.operation))=lower(btrim(%(operation)s))"
        params["operation"] = query.operation.strip()
    if query.archive_check is not None:
        return _archive_snapshot(connection, query, access, where, params)
    size = 200 if query.directory else 30
    # A directory request can span many pages. Keep photo bytes in PostgreSQL.
    returned = 0
    feedback = 0
    note = ""
    if supervise and not query.directory:
        note = "CASE WHEN r.outcome='returned' AND p.actor_sid=%(sid)s AND r.actor_sid<>%(sid)s THEN r.note END AS return_note,"
        if not query.offset and query.show in ("all", "mine", "returned_to_me"):
            feedback = sop_feedback.author_count(connection, actor, access, restricted)
            returned = connection.execute(
                "SELECT count(*) AS total FROM companion_service.lean_procedures p "
                "JOIN companion_service.lean_reviews r USING(procedure_id,revision) "
                "WHERE p.actor_sid=%(sid)s AND r.outcome='returned' AND r.actor_sid<>%(sid)s "
                "AND NOT p.procedure_id=ANY(%(restricted)s::text[]) "
                "AND NOT EXISTS(SELECT 1 FROM companion_service.lean_procedures h "
                "WHERE h.procedure_id=p.procedure_id AND h.revision>p.revision)",
                params,
            ).fetchone()["total"]
    fields = sop_finder.columns(supervise, finder=query.finder, include_created=query.include_created)
    summaries = (
        "SELECT "
        + note
        + fields
        + (issues + " AS open_issues," if supervise else "")
        + _summary_fields(query.thumbnails)
    )
    rows = connection.execute(
        summaries + where + " ORDER BY " + ordering + " LIMIT %(limit)s OFFSET %(offset)s",
        params | {"limit": size + 1, "offset": query.offset},
    ).fetchall()
    page = rows[:size]
    names = sop_finder.describe(connection, page, supervise) if query.finder else {}
    items = tuple(
        _summary(
            row, thumbnails=query.thumbnails, writer=names.get(row["actor_sid"]), owner_name=names.get(row["owner_sid"])
        )
        for row in page
    )
    return {
        "items": items,
        "sites": places,
        "managed_sites": sites.managed(actor.sid) if sites and supervise else (),
        "awaiting_me": len(awaiting),
        "returned_to_me": returned,
        "feedback_for_me": feedback,
        "manage_access": role == "Administrator",
        "reader_print": reader_print(connection, supervise),
        "next_offset": query.offset + size if len(rows) > size else None,
        **(
            sop_organize.projection(
                connection, restricted, sites is not None, supervise, _directory(items, query.label_code), items
            )
            if query.directory
            else {}
        ),
    }


def _operation_name(label):
    return label.strip().casefold()


def _matches_step(release, operation, operation_id, worker):
    """Step numbers are positions in the immutable route. Assignments come from its current progress."""
    plans = release["plans"]
    progress = release["progress"]
    if len(plans) != len(progress):
        return False
    for number, (plan, current) in enumerate(zip(plans, progress, strict=True), 1):
        if current["operation_id"] != number or (operation_id is not None and operation_id != number):
            continue
        if _operation_name(plan["name"]) == _operation_name(operation) and (
            worker is None or worker in current["worker_sids"]
        ):
            return True
    return False


def verify_operation(connection, actor, body):
    """Only a released job can supply an operation number. External jobs retain name-only checks."""
    if not body.job:
        return
    try:
        job = _JOB.validate_python(body.job.upper())
    except ValidationError:
        if body.operation_id is not None:
            raise LeanConflict("lean_operation") from None
        return
    role = require_system(connection, actor, "dispatch")
    supervisor = "dispatch" in employee_systems(connection, actor, role).supervised
    release = connection.execute(
        "SELECT snapshot#>'{route,operations}' AS plans,progress->'operations' AS progress "
        "FROM companion_service.dispatch_current WHERE job_id=%s AND (%s OR %s=ANY(assigned_sids))",
        (job, supervisor, actor.sid),
    ).fetchone()
    # Job visibility permits reviewing an instruction. Recording a run also requires
    # the current step assignment or dispatch supervision, including after reassignment.
    worker = (
        actor.sid if not supervisor and (isinstance(body, SopStart) or getattr(body, "action", None) == "run") else None
    )
    if not release or (body.operation and not _matches_step(release, body.operation, body.operation_id, worker)):
        raise LeanConflict("lean_operation")


# Used in the register, the signed download snapshot and the placement check.
# Substitute a SQL column or placeholder only. Procedure IDs remain parameters.
LIBRARY_HOLD = """EXISTS (
    SELECT 1 FROM companion_service.lean_records e
    WHERE e.procedure_id={procedure} AND e.held AND NOT EXISTS
        (SELECT 1 FROM companion_service.lean_resolutions s WHERE s.record_id=e.record_id)
)"""


def _archive_snapshot(connection, query, access, where, params):
    # Use the directory's exact visibility and search conditions. The client
    # compares the resulting identities as well as the decisions. A concurrent
    # insertion that shifts a selected position cannot substitute another job.
    if "procedures" not in access.supervised:
        raise LeanConflict("lean_missing")
    positions = None if query.archive_check == "all" else list(query.archive_check)
    rows = connection.execute(
        f"""
        WITH visible AS (
            SELECT p.procedure_id,p.revision,
                   row_number() OVER (ORDER BY p.procedure_id) - 1 AS pos
            {_SUMMARY_FROM} {where}
            ORDER BY p.procedure_id LIMIT %(until)s
        )
        SELECT v.procedure_id,v.revision::text AS revision,
               {LIBRARY_HOLD.format(procedure="v.procedure_id")} AS held,
               (SELECT jsonb_agg(jsonb_build_array(s.n,s.step->'document_source') ORDER BY s.n)
                FROM jsonb_array_elements(p.content->'steps') WITH ORDINALITY s(step,n)
                WHERE jsonb_typeof(s.step->'document_source')='object') AS sources
        FROM visible v
        JOIN companion_service.lean_procedures p USING(procedure_id,revision)
        WHERE %(positions)s::bigint[] IS NULL OR v.pos = ANY(%(positions)s::bigint[])
        ORDER BY v.procedure_id COLLATE "C"
        """,
        params | {"positions": positions, "until": positions[-1] + 1 if positions else 10_001},
    ).fetchall()
    if not rows or len(rows) > 10_000 or (positions and len(rows) != len(positions)):
        raise LeanConflict("lean_missing")
    return {
        "items": (),
        "next_offset": None,
        "archive_snapshot": sop_sources.archive_snapshot(connection, rows, access),
    }


def _library_held(connection, key):
    # A library copy can be used across operations. Expose only the stop flag to
    # Procedures supervisors, never the identity or details of a protected job.
    return connection.execute("SELECT " + LIBRARY_HOLD.format(procedure="%s") + " AS held", (key,)).fetchone()["held"]


def require_approved_media(connection, query):
    """The business record and attachment must still be usable in the same read snapshot."""
    current = _latest(connection, query.procedure_id, approved=True)
    if not current or current.revision != query.revision or _library_held(connection, query.procedure_id):
        raise LeanConflict("lean_not_approved")
    content = _content(connection, query.procedure_id, query.revision)
    if any(step.document_source for step in content.steps) or changed_links(connection, content):
        raise LeanConflict("lean_not_approved")


def _held(connection, key, job, operation, operation_id):
    if not job or not operation:
        return False
    # Two numbered operations compare by ID, even when the label changes. If either
    # side predates numbered links or was entered by hand, keep the full-name hold.
    return bool(
        connection.execute(
            "SELECT 1 FROM companion_service.lean_records e WHERE e.procedure_id=%s AND e.job=%s "
            "AND COALESCE((e.details->>'operation_id')=%s, btrim(e.operation)=%s) "
            "AND e.held AND NOT EXISTS (SELECT 1 FROM companion_service.lean_resolutions s WHERE s.record_id=e.record_id) LIMIT 1",
            (
                key,
                job.casefold(),
                str(operation_id) if operation_id is not None else None,
                _operation_name(operation),
            ),
        ).fetchone()
    )


def detail(connection, actor, query, role):
    access = employee_systems(connection, actor, role)
    supervise = "procedures" in access.supervised
    if query.check_library_holds and not supervise:
        raise LeanConflict("lean_missing")
    key = query.procedure_id
    current = _latest(connection, key, approved=True)
    latest = _latest(connection, key) if supervise else current
    if not latest:
        raise LeanConflict("lean_missing")
    # A station lookup always selects approved content even for a supervisor with a draft in progress.
    revision = query.revision or (current or latest).revision
    selected, author = _selected(connection, key, revision, supervise)
    dates = connection.execute(
        "SELECT (original.changed_at AT TIME ZONE 'UTC')::date AS raised_on,"
        "(edition.changed_at AT TIME ZONE 'UTC')::date AS saved_on,"
        "edition.summary->>'_owner_sid' AS owner_sid,edition.summary->>'_owner_action' AS owner_action, "
        "edition.summary->'_tracking' AS tracking "
        "FROM companion_service.lean_procedures edition "
        "JOIN companion_service.lean_procedures original USING(procedure_id) "
        "WHERE original.revision=1 AND edition.procedure_id=%s AND edition.revision=%s",
        (key, int(revision)),
    ).fetchone()
    owner_sid = dates.pop("owner_sid")
    owner_action = dates.pop("owner_action")
    tracking = dates.pop("tracking")
    where = "" if supervise else " AND r.outcome='approved'"
    rows = connection.execute(
        _SUMMARIES + " AND p.procedure_id=%s" + where + " ORDER BY p.revision DESC LIMIT 21 OFFSET %s",
        (key, query.history_offset),
    ).fetchall()
    reviews = ()
    names = {}
    assigned, handoff = (), None
    saved = None
    if supervise:
        saved = snapshot(connection, key, revision)
        assigned, handoff = sop_handoff.for_review(connection, key, revision, routing(connection, key, revision))
        decisions = connection.execute(
            "SELECT * FROM companion_service.lean_reviews WHERE procedure_id=%s AND revision=%s ORDER BY ordinal",
            (key, int(revision)),
        ).fetchall()
        names = history_names(
            connection,
            [
                author,
                owner_sid,
                *(item["actor_sid"] for item in decisions),
                *(r["actor_sid"] for r in rows),
                *(r["owner_sid"] for r in rows),
            ],
        )
        reviews = tuple(
            ReviewEvidence(
                decision=item["outcome"],
                reviewer=item["actor_sid"],
                reviewer_name=names.get(item["actor_sid"]),
                reviewed_at=item["reviewed_at"].isoformat(),
                note=item["note"],
            )
            for item in decisions
        )
    content = _content(connection, key, revision)
    # A step can point to the same child several times. Label each approved
    # target once, with its own revision, distinct from the station lookup.
    link_grids = {}
    if selected.status == "approved":
        for step in content.steps:
            if step.link:
                source = f"{step.link.procedure_id}/{step.link.revision}"
                if source not in link_grids:
                    link_grids[source] = scan_grid("REV/" + source)
    printable = reader_print(connection, supervise)
    feedback = feedback_enabled(connection, key)
    held = (
        _library_held(connection, key)
        if query.check_library_holds
        else _held(connection, key, query.job, query.operation or content.operation, query.operation_id)
    )
    sites = sop_sites.load(connection) if supervise else None
    changes = changed_links(connection, content)
    return {
        **dates,
        "allow_blank_approval": supervise,
        "accountable_owner": {"sid": owner_sid, "name": names.get(owner_sid)} if supervise and owner_sid else None,
        "owner_action": owner_action if supervise else None,
        "tracking": sop_tracking.preview(connection, key, revision, tracking) if supervise else None,
        "sites": sites.names(actor.sid, True) if sites else None,
        "site_copy": sop_site_copy.origin(connection, sites, actor, key) if supervise else None,
        "approvers": assigned,
        "handoff": handoff,
        "review_pool": bool(saved and saved.pool_preview),
        "approval_plan": approval_plan(
            connection,
            approval_policy(connection),
            content,
            author,
            saved=saved,
            assigned=tuple(p.sid for p in assigned),
            signed=tuple(item.reviewer for item in reviews),
        )
        if supervise and selected.status in ("draft", "reviewing")
        else None,
        "reader_print": printable,
        "link_grids": link_grids,
        "history_grid": scan_grid("HISTORY/" + key) if selected.status == "approved" and printable else None,
        "links_changed": changes,
        "link_review_required": bool(
            changes and selected.status == "approved" and approval_policy(connection).pause_changed_links
        ),
        **sop_sources.for_read(
            connection, content, selected, access, current_revision=current.revision if current else None, held=held
        ),
        "selected": selected,
        "current": current,
        "latest": latest,
        "author": author,
        "author_name": names.get(author),
        "reviews": reviews,
        "grid": scan_grid("SOP/" + key),
        "feedback_enabled": feedback,
        "feedback_grid": scan_grid(feedback_code(key, revision))
        if feedback and printable and selected.status == "approved"
        else None,
        "history": tuple(
            _summary(row, writer=names.get(row["actor_sid"]), owner_name=names.get(row["owner_sid"]))
            for row in rows[:20]
        ),
        "next_offset": query.history_offset + 20 if len(rows) > 20 else None,
        "held": held,
    }


def _step_words(steps):
    for step in steps:
        yield from (step.title, step.instruction, step.expected, step.warning, *step.captions, *step.choices)
        for field in step.fields:
            yield from (field.label, field.text)


def save(connection, actor, command):
    data = command.content
    latest = _latest(connection, data.procedure_id)
    if command.expected_revision != (latest.revision if latest else "0") or command.expected_status != (
        latest.status if latest else None
    ):
        raise LeanConflict("stale_lean")
    revision = int(command.expected_revision) + 1
    if command.expect_no_holds and _library_held(connection, data.procedure_id):
        raise LeanConflict("lean_hold")
    previous = _content(connection, data.procedure_id, latest.revision) if latest else None
    data = sop_sources.for_save(connection, command, previous)
    require_tags(connection, data.tags, previous.tags if previous else (), area="procedures", folder=data.folder)
    ownership = sop_ownership.for_save(connection, command, data)
    assigned, frozen = approval_for_save(connection, approval_policy(connection), data, command, actor.sid)
    if changed_links(connection, data):
        raise LeanConflict("sop_link")
    inherited = set()
    origin = None
    if command.site_copy:
        inherited, origin = sop_site_copy.verify(connection, actor, command)
    if previous and any(step.media for step in data.steps):
        inherited = {item.sha256 for step in previous.steps for item in step.media}
    bind_media(
        connection,
        actor,
        (item for step in data.steps for item in step.media),
        purpose="instruction",
        inherited=inherited,
    )
    summary = data.model_dump(
        mode="json",
        include={
            "title",
            "station",
            "part_number",
            "operation",
            "revision_note",
            "requires_reverification",
            "signoffs",
            "review_on",
            "folder",
            "tags",
        },
    )
    summary["languages"] = list(data.languages())
    summary.update(ownership)
    if tracking := sop_tracking.for_save(connection, command, data):
        summary["_tracking"] = tracking
    if frozen:
        summary["_approval"] = frozen.model_dump(mode="json")
    if origin:
        summary["_site_copy"] = origin.model_dump(mode="json")
    if preview := thumbnail(connection, data.steps, data.thumbnail_sha256):
        summary["thumbnail"] = preview
    summary["step_count"] = len(data.steps)
    summary["planned_seconds"] = sum(step.planned_seconds or 0 for step in data.steps)
    summary["seconds_per_part"] = sum(step.seconds_per_part or 0 for step in data.steps)
    search = " ".join(
        filter(
            None,
            (
                data.procedure_id,
                data.title,
                data.station,
                data.part_number,
                data.operation,
                data.occurrence,
                data.folder,
                *data.tags,
                *_step_words(data.steps),
                *(step.photo.alt for step in data.steps if step.photo),
                *(item.alt for step in data.steps for item in step.media),
                *(step.link.procedure_id for step in data.steps if step.link),
                *(option for step in data.steps if step.check for option in step.check.options),
                *(translation.title for translation in data.translations),
                *(word for translation in data.translations for word in _step_words(translation.steps)),
            ),
        )
    )
    connection.execute(
        "INSERT INTO companion_service.lean_procedures(procedure_id,revision,search_key,part_number,operation,"
        "content,summary,reverify,actor_sid) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            data.procedure_id,
            revision,
            search.casefold(),
            data.part_number,
            data.operation,
            Jsonb(data.model_dump(mode="json")),
            Jsonb(summary),
            data.requires_reverification,
            actor.sid,
        ),
    )
    sop_handoff.record(connection, command, revision)
    for sid in assigned:
        connection.execute(
            "INSERT INTO companion_service.sop_reviewers(procedure_id,revision,sid) VALUES (%s,%s,%s)",
            (data.procedure_id, revision, sid),
        )
    return "draft", revision, data.procedure_id


def review_details(connection, actor, command):
    key = command.procedure_id
    latest = _latest(connection, key)
    if not latest or command.revision != latest.revision or latest.status not in ("draft", "reviewing"):
        raise LeanConflict("stale_lean")
    assigned = routing(connection, key, command.revision)
    _, author = _selected(connection, key, command.revision, True)
    withdrawing = command.decision == "withdraw"
    if withdrawing and (actor.sid != author or command.reviewed_languages):
        raise LeanConflict("sop_author_only")
    if not withdrawing and assigned and actor.sid not in {person.sid for person in assigned}:
        raise LeanConflict("sop_approver")
    content = _content(connection, key, command.revision)
    if command.decision == "approve":
        if command.reviewed_tracking and _library_held(connection, key):
            raise LeanConflict("lean_hold")
        sop_tracking.confirmed(connection, command, content)
        sop_sources.check_approval(connection, content)
        sop_ownership.check(connection, content, sop_ownership.owner(connection, key, command.revision))
    if command.decision == "approve" and changed_links(connection, content):
        raise LeanConflict("sop_link")
    reviewers = connection.execute(
        "SELECT actor_sid FROM companion_service.lean_reviews WHERE procedure_id=%s AND revision=%s ORDER BY ordinal",
        (key, int(command.revision)),
    ).fetchall()
    signed = [row["actor_sid"] for row in reviewers]
    if not withdrawing:
        sop_handoff.check_turn(connection, key, command.revision, assigned, signed, actor.sid)
    if command.decision == "approve":
        enforce(
            connection,
            approval_policy(connection),
            content,
            command.revision,
            [person.sid for person in assigned],
            author,
            [*signed, actor.sid],
        )
    outcome = review_outcome(content, command, signed, actor.sid)
    note = command.note
    if withdrawing:
        note = "Withdrawn by author. " + note
        if len(note) > 1200:
            raise LeanConflict("sop_withdraw")
    return content, outcome, note, len(reviewers) + 1


def review(connection, actor, command, prepared=None):
    from .sop_approval_pdfs import retain

    key = command.procedure_id
    content, outcome, note, ordinal = review_details(connection, actor, command)
    connection.execute(
        "INSERT INTO companion_service.lean_reviews(procedure_id,revision,ordinal,outcome,note,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (key, int(command.revision), ordinal, outcome, note, actor.sid),
    )
    if outcome == "approved":
        publish_scope(connection, content, command.revision)
        sop_tracking.activate(connection, actor, command, content)
        retain(connection, content, command.revision, ordinal, prepared)
    return outcome, command.revision, key


def _work(command):
    return {
        key: getattr(command, key)
        for key in (
            "procedure_id",
            "revision",
            "language",
            "job",
            "operation",
            "operation_id",
            "serial",
            "operator_name",
            "quantity",
        )
    }


def start(connection, actor, command):
    key = command.procedure_id
    selected, _ = _selected(connection, key, command.revision)
    current = _latest(connection, key, approved=True)
    if command.expected_current != current.revision or command.language not in selected.languages:
        raise LeanConflict("stale_lean")
    if _held(connection, key, command.job, command.operation, command.operation_id):
        raise LeanConflict("lean_hold")
    sop_link_pause.require_current(connection, key, command.revision)
    start_id = "T" + uuid4().hex[:30].upper()
    connection.execute(
        "INSERT INTO companion_service.sop_starts(start_id,actor_sid,procedure_id,revision,work) VALUES (%s,%s,%s,%s,%s)",
        (start_id, actor.sid, key, int(command.revision), Jsonb(_work(command))),
    )
    return "recorded", command.revision, start_id


def _started_at(connection, actor, command):
    row = connection.execute(
        "SELECT work,started_at FROM companion_service.sop_starts WHERE actor_sid=%s AND start_id=%s "
        "AND NOT EXISTS (SELECT 1 FROM companion_service.lean_records WHERE details ? 'start_id' AND details->>'start_id'=%s)",
        (actor.sid, command.start_id, command.start_id),
    ).fetchone()
    if not row or row["work"] != _work(command):
        raise LeanConflict("sop_start")
    return row["started_at"].isoformat()


def record(connection, actor, command):
    key = command.procedure_id
    _selected(connection, key, command.revision)
    if command.action == "feedback" and not feedback_enabled(connection, key):
        raise LeanConflict("sop_feedback_disabled")
    current = _latest(connection, key, approved=True)
    content = _content(connection, key, command.revision)
    failed = evaluate_record(content, command, current.revision)
    if command.action == "run" and _held(connection, key, command.job, command.operation, command.operation_id):
        raise LeanConflict("lean_hold")
    if command.action == "run" and any(step.link for step in content.steps):
        sop_link_pause.require_current(connection, key, command.revision)
    record_id = "R" + uuid4().hex[:30].upper()
    details = command.model_dump(mode="json", exclude={"expected_context", "procedure_id", "revision", "action"})
    details["failed"] = list(failed)
    details["critical_failed"] = [n for n in failed if content.steps[n - 1].critical]
    if command.start_id:
        details["started_at"] = _started_at(connection, actor, command)
    bind_media(connection, actor, (a.evidence for a in command.answers if a.evidence), purpose="evidence")
    connection.execute(
        "INSERT INTO companion_service.lean_records(record_id,procedure_id,revision,action,job,operation,"
        "details,held,actor_sid) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            record_id,
            key,
            int(command.revision),
            command.action,
            command.job.casefold() if command.job else None,
            _operation_name(command.operation) if command.operation else None,
            Jsonb(details),
            bool(failed),
            actor.sid,
        ),
    )
    return "held" if failed else "recorded", command.revision, record_id


def log(connection, actor, query, role):
    access = employee_systems(connection, actor, role)
    if query.show == "feedback_for_me":
        rows = sop_feedback.author_inbox(connection, actor, access, query.offset)
        return _log_entries(connection, rows, query.offset)
    where = " AND (r.held OR r.action='feedback') AND s.record_id IS NULL" if query.open_only else ""
    params = dispatch_scope(actor, access)
    if query.show == "failed":
        where += " AND r.held"
    elif query.show == "critical":
        where += " AND jsonb_array_length(r.details->'critical_failed')>0"
    elif query.show != "all":
        where += " AND r.action=%(show)s"
        params["show"] = query.show
    if query.start_date:
        where += " AND (r.recorded_at AT TIME ZONE 'UTC')::date>=%(start)s"
        params["start"] = query.start_date
    if query.end_date:
        where += " AND (r.recorded_at AT TIME ZONE 'UTC')::date<=%(end)s"
        params["end"] = query.end_date
    if query.search:
        where += (
            " AND strpos(lower(concat_ws(' ',r.record_id,r.job,r.operation,r.details->>'serial',"
            "r.details->>'operator_name',r.details->>'note',s.resolution)),lower(%(search)s))>0"
        )
        params["search"] = query.search
    rows = connection.execute(
        "SELECT r.*,s.resolution,s.actor_sid AS resolved_by,s.resolved_at,a.assignee,a.version "
        "FROM companion_service.lean_records r "
        "LEFT JOIN LATERAL (SELECT assignee,version FROM companion_service.sop_assignments a "
        "WHERE a.record_id=r.record_id ORDER BY version DESC LIMIT 1) a ON true "
        "LEFT JOIN companion_service.lean_resolutions s ON r.record_id=s.record_id "
        f"WHERE r.procedure_id=%(key)s AND {RECORD_VISIBLE}"
        + where
        + " ORDER BY r.recorded_at DESC,r.record_id LIMIT 21 OFFSET %(offset)s",
        params | {"key": query.procedure_id, "offset": query.offset},
    ).fetchall()
    return _log_entries(connection, rows, query.offset)


def _log_entries(connection, rows, offset):
    names = history_names(
        connection, (sid for row in rows[:20] for sid in (row["actor_sid"], row["resolved_by"], row["assignee"]))
    )
    entries = []
    for row in rows[:20]:
        details = row["details"]
        entries.append(
            stored(
                ProcedureLogEntry,
                {
                    "procedure_id": row["procedure_id"] if "procedure_title" in row else None,
                    "procedure_title": row.get("procedure_title"),
                    "record_id": row["record_id"],
                    "revision": str(row["revision"]),
                    "action": row["action"],
                    "operation_id": details.get("operation_id"),
                    "actor": row["actor_sid"],
                    "actor_name": names.get(row["actor_sid"]),
                    "recorded_at": row["recorded_at"].isoformat(),
                    "resolution": row["resolution"],
                    "resolved_by": row["resolved_by"],
                    "resolved_by_name": names.get(row["resolved_by"]),
                    "resolved_at": row["resolved_at"].isoformat() if row["resolved_at"] else None,
                    "assignee": {"sid": row["assignee"], "name": names.get(row["assignee"])}
                    if row["assignee"]
                    else None,
                    "assignment_version": str(row["version"] or 0),
                    **{
                        key: details[key]
                        for key in ("critical_failed", "started_at", "operator_name", "quantity", "stopped")
                        if key in details
                    },
                    **{
                        key: details[key]
                        for key in ("answers", "failed", "language", "step", "note", "job", "operation", "serial")
                    },
                },
            )
        )
    return {"entries": tuple(entries), "next_offset": offset + 20 if len(rows) > 20 else None}


def resolve(connection, actor, command):
    row = connection.execute(
        "SELECT 1 FROM companion_service.lean_records e WHERE record_id=%s AND procedure_id=%s AND revision=%s "
        "AND (held OR action='feedback') AND NOT EXISTS "
        "(SELECT 1 FROM companion_service.lean_resolutions s WHERE s.record_id=e.record_id)",
        (command.record_id, command.procedure_id, int(command.revision)),
    ).fetchone()
    if not row:
        raise LeanConflict("stale_lean")
    connection.execute(
        "INSERT INTO companion_service.lean_resolutions(record_id,resolution,actor_sid) VALUES (%s,%s,%s)",
        (command.record_id, command.resolution, actor.sid),
    )
    return "resolved", command.revision, command.record_id

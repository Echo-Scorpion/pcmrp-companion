"""Supervisor issuance of one reviewed station master. A PDF alone never proves its location."""

import base64
from hashlib import sha256

from psycopg.types.json import Jsonb

from .controlled_content import validate_original
from .controlled_values import ControlledConflict, ControlledFile
from .history_names import history_names
from .lean_instructions import LIBRARY_HOLD, _content, _library_held, approved_versions
from .lean_values import LeanConflict
from .sop_access import blocked_ids
from .sop_copy_schema import has_copy_schema
from .sop_review import changed_links
from .systems import require_system


def _available(db):
    if not has_copy_schema(db):
        raise LeanConflict("sop_copy_install")


def _live(db, body):
    key = body.procedure_id
    version = approved_versions(db, [key]).get(key)
    if not version or version.current != body.revision:
        raise LeanConflict("stale_lean")
    if _library_held(db, key):
        raise LeanConflict("lean_hold")
    content = _content(db, key, body.revision)
    if changed_links(db, content):
        raise LeanConflict("sop_link")
    return content


def _staged_pdf(db, sid, body):
    # Same temporary chunk store and actor quota as the instruction author.
    # Bytes cannot become an instruction attachment through this operation.
    rows = db.execute(
        "SELECT part,bytes FROM companion_service.sop_staging WHERE actor_sid=%s AND sha256=%s "
        "AND purpose='instruction' ORDER BY part",
        (sid, body.sha256),
    ).fetchall()
    if not rows or any(n != item["part"] for n, item in enumerate(rows)):
        return None
    data = b"".join(item["bytes"] for item in rows)
    if len(data) != body.size or sha256(data).hexdigest() != body.sha256:
        return None
    return data


def prepare_issue(store, actor, command):
    # Keep the existing bounded, passive PDF decoder outside the service state lock.
    # The save checks access, receipt, revision, holds and exact bytes under that lock.
    with store.transaction(write=False) as db:
        require_system(db, actor, "procedures", supervise=True)
        _available(db)
        data = _staged_pdf(db, actor.sid, command)
    if data is None:
        return None  # A retry after a lost reply will find its previous receipt.
    file = ControlledFile(sha256=command.sha256, byte_length=command.size, media_type="application/pdf")
    try:
        pages = validate_original(file, data)
    except ControlledConflict as exc:
        raise LeanConflict("sop_copy_busy" if str(exc) == "upload_limit" else "sop_copy_pdf") from None
    if pages != command.pages:
        raise LeanConflict("sop_copy_pdf")
    return data


def _event(db, actor, body, version, action, note=None):
    db.execute(
        "INSERT INTO companion_service.sop_copy_events(copy_id,version,action,actor_sid,note) VALUES (%s,%s,%s,%s,%s)",
        (body.copy_id, version, action, actor.sid, note),
    )
    return "sop_" + action, version, body.copy_id


def issue(db, actor, command, prepared):
    _available(db)
    content = _live(db, command)
    if command.language not in content.languages():
        raise LeanConflict("lean_check")
    if not prepared or _staged_pdf(db, actor.sid, command) != prepared:
        raise LeanConflict("sop_copy_pdf")
    inserted = db.execute(
        "INSERT INTO companion_service.sop_copies "
        "(copy_id,procedure_id,revision,language,paper,location,sha256,pages,bytes) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING copy_id",
        (
            command.copy_id,
            command.procedure_id,
            int(command.revision),
            command.language,
            Jsonb(command.paper.model_dump(mode="json")),
            command.location,
            command.sha256,
            command.pages,
            prepared,
        ),
    ).fetchone()
    if not inserted:
        raise LeanConflict("sop_copy_changed")
    db.execute(
        "DELETE FROM companion_service.sop_staging WHERE actor_sid=%s AND sha256=%s AND purpose='instruction'",
        (actor.sid, command.sha256),
    )
    return _event(db, actor, command, 1, "issued")


def _key(body):
    return body.copy_id, body.procedure_id, int(body.revision)


def place(db, actor, command):
    _available(db)
    last = db.execute(
        "SELECT e.version,e.action FROM companion_service.sop_copy_events e JOIN companion_service.sop_copies c "
        "USING(copy_id) WHERE copy_id=%s AND c.procedure_id=%s AND c.revision=%s ORDER BY e.version DESC LIMIT 1",
        _key(command),
    ).fetchone()
    if (
        not last
        or str(last["version"]) != command.expected_version
        or last["action"] == "withdrawn"
        or (command.action == "placed" and last["action"] != "issued")
    ):
        raise LeanConflict("sop_copy_changed")
    if command.action == "placed":
        _live(db, command)
    return _event(db, actor, command, last["version"] + 1, command.action, command.note)


def read(db, actor, query, role):
    _available(db)
    # A picker can stay open for minutes. Bind the retained file and the
    # live disposition to one signed read, on the same database snapshot.
    row = db.execute(
        _HISTORY + "SELECT h.sha256,h.version,h.current,h.status,h.held,h.replace,c.bytes "
        "FROM history h JOIN companion_service.sop_copies c USING(copy_id) "
        "WHERE h.copy_id=%(copy_id)s AND h.revision=%(revision)s",
        dict(
            procedure=query.procedure_id,
            retired=True,
            copy_id=query.copy_id,
            revision=query.revision,
            hidden=blocked_ids(db, actor.sid, True),
        ),
    ).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    data = row["bytes"]
    if sha256(data).hexdigest() != row["sha256"]:
        raise LeanConflict("sop_copy_pdf")
    return dict(
        copy_id=query.copy_id,
        state={field: row[field] for field in ("version", "current", "status", "held", "replace")},
        procedure_id=query.procedure_id,
        revision=query.revision,
        sha256=row["sha256"],
        size=len(data),
        data=base64.b64encode(data).decode("ascii"),
    )


def _events(db, rows):
    history = {row["copy_id"]: [] for row in rows}
    if not history:
        return history
    events = db.execute(
        "SELECT * FROM companion_service.sop_copy_events WHERE copy_id=ANY(%s::text[]) ORDER BY version",
        (list(history),),
    ).fetchall()
    names = history_names(db, (item["actor_sid"] for item in events))
    for event in events:
        history[event["copy_id"]].append(
            dict(
                version=str(event["version"]),
                action=event["action"],
                actor=names.get(event["actor_sid"]) or "Supervisor",
                at=event["recorded_at"],
                note=event["note"],
            )
        )
    return history


# Index approved versions once. No PDF or job details cross the boundary when listing copies.
_HISTORY = f"""
WITH approved AS (
    SELECT procedure_id, max(revision) AS rev FROM companion_service.lean_reviews
    WHERE outcome='approved' GROUP BY procedure_id
), history AS (
    SELECT c.copy_id,c.procedure_id,c.revision::text AS revision,c.location,c.language,c.sha256,
        octet_length(c.bytes) AS size,c.pages,c.paper,c.issued_at,p.summary->>'title' AS title,
        a.rev::text AS current, e.action AS status,e.version::text AS version,
        e.action<>'withdrawn' AND (a.rev<>c.revision OR EXISTS(
          SELECT 1 FROM jsonb_array_elements(p.content->'steps') AS line
          JOIN approved child ON child.procedure_id=line->'link'->>'procedure_id'
          WHERE child.rev::text<>line->'link'->>'revision'
        )) AS replace,
        {LIBRARY_HOLD.format(procedure="c.procedure_id")} AS held
    FROM companion_service.sop_copies c
    JOIN companion_service.lean_procedures p USING(procedure_id,revision)
    JOIN approved a USING(procedure_id)
    JOIN LATERAL (SELECT action,version FROM companion_service.sop_copy_events
                  WHERE copy_id=c.copy_id ORDER BY version DESC LIMIT 1) e ON true
    WHERE (%(procedure)s::text IS NULL OR c.procedure_id=%(procedure)s)
          AND NOT c.procedure_id=ANY(%(hidden)s::text[])
          AND (%(retired)s OR e.action<>'withdrawn')
)
"""
_LIST = (
    _HISTORY
    + """
SELECT copy_id,procedure_id,revision,location,language,sha256,size,pages,paper,title,current,status,version,replace,held
FROM history WHERE (%(all)s OR replace)
    AND strpos(lower(concat_ws(' ',copy_id,procedure_id,title,location)),lower(%(text)s))>0
ORDER BY replace DESC, issued_at DESC, copy_id LIMIT 26 OFFSET %(offset)s
"""
)


def copies(db, actor, query, role):
    _available(db)
    params = {
        "procedure": query.procedure_id,
        "hidden": blocked_ids(db, actor.sid, True),
        "retired": query.include_withdrawn,
        "all": not query.replacements,
        "text": query.search,
        "offset": query.offset,
    }
    rows = db.execute(_LIST, params).fetchall()
    history = _events(db, rows[:25])
    return dict(
        items=tuple(row | {"events": tuple(history[row["copy_id"]])} for row in rows[:25]),
        next_offset=query.offset + 25 if len(rows) > 25 else None,
    )

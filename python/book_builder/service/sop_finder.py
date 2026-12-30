"""Bound filters on a single authorized procedure revision, before ordering and paging."""

from datetime import UTC, datetime

from pcmrp.search import SearchQuery

from .history_names import history_names
from .lean_task_store import VISIBLE_TASK_REVISIONS
from .lean_values import LeanConflict
from .sop_access import RECORD_VISIBLE

# Same effective background as instructionPaper.pageColours, including old
# revisions with no paper overrides. Borders and footer colours are independent.
_HEADER = """lower(coalesce(p.content->'paper'->>'header_colour',
    CASE p.content->'paper'->>'colour' WHEN 'teal' THEN '#135d59'
        WHEN 'graphite' THEN '#333c42' WHEN 'burgundy' THEN '#792d3b' ELSE '#143955' END))"""
_CREATOR = """(SELECT first.actor_sid FROM companion_service.lean_procedures first
                WHERE first.procedure_id=p.procedure_id AND first.revision=1)"""
_CHANGED = "coalesce(r.reviewed_at,p.changed_at)"
_CREATED = """(SELECT (first.changed_at AT TIME ZONE 'UTC')::date
                FROM companion_service.lean_procedures first
                WHERE first.procedure_id=p.procedure_id AND first.revision=1)"""
_DUE = "(p.summary->>'review_on')::date"

_ORDER = {
    "id": "p.procedure_id",
    "id_desc": "p.procedure_id DESC",
    "title": "lower(p.summary->>'title'),p.procedure_id",
    "title_desc": "lower(p.summary->>'title') DESC,p.procedure_id",
    "recent": _CHANGED + " DESC,p.procedure_id",
    "oldest": _CHANGED + ",p.procedure_id",
    "due": _DUE + " NULLS LAST,p.procedure_id",
    "due_desc": _DUE + " DESC NULLS LAST,p.procedure_id",
}

_STEPS = """
    SELECT value AS step FROM jsonb_array_elements(p.content->'steps')
    UNION ALL
    SELECT s.value FROM jsonb_array_elements(p.content->'translations') tr
        CROSS JOIN LATERAL jsonb_array_elements(tr->'steps') s
"""
# Extract only text that an authorized reader can see, including legacy steps
# whose saved search_key predates field labels, choices and translated captions.
_WORDS = """
    VALUES (step->>'title'),(step->>'instruction'),(step->>'expected'),(step->>'warning'),
           (step->'photo'->>'alt'),(step->'link'->>'procedure_id')
    UNION ALL SELECT m->>'alt' FROM jsonb_array_elements(step->'media') m
    UNION ALL SELECT f->>'label' FROM jsonb_array_elements(step->'fields') f
    UNION ALL SELECT f->>'text' FROM jsonb_array_elements(step->'fields') f
    UNION ALL SELECT value FROM jsonb_array_elements_text(step->'check'->'options')
    UNION ALL SELECT value FROM jsonb_array_elements_text(step->'choices')
    UNION ALL SELECT value FROM jsonb_array_elements_text(step->'captions')
"""
_STEP_KIND = {
    "video": "EXISTS (SELECT 1 FROM jsonb_array_elements(step->'media') m WHERE m->>'duration_ms' IS NOT NULL)",
    "critical": "step->>'critical'='true'",
    "checklist": "step->'check'->>'kind' IS NOT NULL",
    "manual": "step->'document_source'->>'manual'='true'",
    "advanced": """jsonb_array_length(step->'fields')>0 OR jsonb_array_length(step->'instruction_marks')>0
        OR jsonb_array_length(step->'expected_marks')>0 OR jsonb_array_length(step->'media')>1
        OR (step->'photo'->>'data' IS NOT NULL AND jsonb_array_length(step->'media')>0)""",
}


def _words(query, params):
    clauses = []
    for index, pattern in enumerate(SearchQuery(query.search.casefold()).patterns):
        params[f"search_{index}"] = pattern
        like = rf"LIKE %(search_{index})s ESCAPE E'\\'"
        content = f"""EXISTS (SELECT 1 FROM ({_STEPS}) steps
            CROSS JOIN LATERAL ({_WORDS}) words(word) WHERE lower(word) {like})"""
        if query.steps_only:
            clauses.append(content)
        else:
            # Modern saves already index every step. Keep the common lookup on
            # that small column and inspect legacy content only when necessary.
            clauses.append(f"(p.search_key {like} OR (NOT p.summary ? 'step_count' AND {content}))")
    return clauses


def _by_name(field, identity, params, value):
    # Match the same current display labels as history_names. A changed login,
    # security identifier or prior approver must never act like a writer name.
    params[field] = value
    return f"""EXISTS (
        SELECT 1 FROM companion_service.principals u
        LEFT JOIN companion_service.employee_credentials e ON e.sid=u.sid
        WHERE u.sid={identity} AND strpos(lower((
            SELECT label FROM (VALUES (1,btrim(e.display_name)),(2,btrim(split_part(u.account_name,chr(92),-1))))
            names(position_in_list,label)
            WHERE label<>'' AND label<>u.sid AND upper(label) NOT LIKE 'S-1-%%'
            ORDER BY position_in_list LIMIT 1
        )),lower(%({field})s))>0)"""


def _type(kind, params, supervise):
    if kind == "translated":
        return "jsonb_array_length(p.summary->'languages')>1"
    if kind == "photo":
        return "p.summary->'thumbnail'->>'data' IS NOT NULL"
    if kind == "tracked":
        params.update(now=datetime.now(UTC), team=supervise, restricted_procedures=params["restricted"])
        return f"""((p.procedure_id,p.revision) IN ({VISIBLE_TASK_REVISIONS})
            OR EXISTS (SELECT 1 FROM companion_service.lean_records r
                WHERE r.procedure_id=p.procedure_id AND r.revision=p.revision AND r.action='run'
                AND (%(team)s OR r.actor_sid=%(sid)s) AND {RECORD_VISIBLE}))"""
    return "EXISTS (SELECT 1 FROM jsonb_array_elements(p.content->'steps') step WHERE " + _STEP_KIND[kind] + ")"


def filters(query, params, supervise):
    if (query.created_by or query.written_by or query.owned_by) and not supervise:
        raise LeanConflict("lean_missing")
    conditions = _words(query, params)
    # These identify a record. Do not interpret punctuation in the title as search operators.
    if query.exact_id:
        conditions.append("p.procedure_id=%(exact_id)s")
        params["exact_id"] = query.exact_id
    if query.exact_title:
        conditions.append("lower(p.summary->>'title')=lower(%(exact_title)s)")
        params["exact_title"] = query.exact_title
    if query.created_from or query.created_to:
        conditions.append(_CREATED + " BETWEEN %(created_from)s AND %(created_to)s")
        params["created_from"] = query.created_from or datetime.min.date()
        params["created_to"] = query.created_to or datetime.max.date()
    if query.show == "draft":
        conditions.append("r.outcome IS NULL")
    elif query.show == "reviewing":
        conditions.append("r.outcome='reviewing'")
    if query.created_by:
        conditions.append(_by_name("created_by", _CREATOR, params, query.created_by))
    if query.written_by:
        conditions.append(_by_name("written_by", "p.actor_sid", params, query.written_by))
    if query.owned_by:
        conditions.append(_by_name("owned_by", "(p.summary->>'_owner_sid')", params, query.owned_by))
    day = _DUE if query.date_field == "review" else f"({_CHANGED} AT TIME ZONE 'UTC')::date"
    if query.date_from:
        conditions.append(day + ">=%(date_from)s")
        params["date_from"] = query.date_from
    if query.date_to:
        conditions.append(day + "<=%(date_to)s")
        params["date_to"] = query.date_to
    if query.header_colour:
        conditions.append(_HEADER + "=%(header)s")
        params["header"] = query.header_colour.lower()
    if query.station:
        conditions.append("lower(p.summary->>'station')=lower(%(station)s)")
        params["station"] = query.station
    if query.folder_scope == "tree":
        # Access selectors only exist on approval. Match this revision's path
        # directly so a supervisor also finds drafts in a new subfolder.
        conditions.append("""strpos(lower(regexp_replace(btrim(p.summary->>'folder',' /'),
            '[ /]*/[ /]*','/','g'))||'/',lower(%(parent_folder)s)||'/')=1""")
        params["parent_folder"] = "/".join(part.strip() for part in query.folder.split("/") if part.strip())
    elif query.folder_scope == "unfiled":
        conditions.append("btrim(coalesce(p.summary->>'folder',''),' /')=''")
    elif query.folder:
        conditions.append("lower(p.summary->>'folder')=lower(%(folder)s)")
        params["folder"] = query.folder
    if query.tag:
        conditions.append(
            "EXISTS (SELECT 1 FROM jsonb_array_elements_text(p.summary->'tags') t WHERE lower(t)=lower(%(tag)s))"
        )
        params["tag"] = query.tag
    for kind in query.kinds or (() if query.kind == "all" else (query.kind,)):
        conditions.append(_type(kind, params, supervise))
    return "".join(" AND " + clause for clause in conditions), _ORDER[query.sort]


def columns(supervise, *, finder, include_created):
    fields = _CREATED + " AS raised_on," if include_created else ""
    if finder:
        fields += _HEADER + " AS header_colour," + (_CREATOR + " AS creator_sid," if supervise else "")
    return fields


def describe(connection, rows, supervise):
    """Attach names to an explicitly requested supervisor page only, after the limit."""
    names = (
        history_names(
            connection, [sid for row in rows for sid in (row["creator_sid"], row["actor_sid"], row["owner_sid"])]
        )
        if supervise
        else {}
    )
    for row in rows:
        row["summary"]["header_colour"] = row["header_colour"]
        if supervise:
            row["summary"]["creator"] = names.get(row["creator_sid"])
    return names

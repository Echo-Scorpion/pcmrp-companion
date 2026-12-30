"""Bounded, permission-scoped indexes over immutable approvals and work records."""

from psycopg.types.json import Jsonb

from .controlled_media_schema import has_media
from .controlled_values import ControlledSummary

_FACET_LIMIT = 100
_FOLDER = "p.definition #>> '{organization,folder}'"
_TAGS = "p.definition #> '{organization,tags}'"
_REVIEW_ON = "p.definition #>> '{organization,review_on}'"
_CURRENT = "(p.revision=latest.revision AND w.revision IS NULL)"
DUE = f"({_CURRENT} AND ({_REVIEW_ON})::date <= (now() AT TIME ZONE 'UTC')::date)"
# All expressions are constants. Values, including literal '%' and '_', are parameters.
_STATUS = {
    "all": "TRUE",
    "current": _CURRENT,
    "withdrawn": "w.revision IS NOT NULL",
    "superseded": "(p.revision<>latest.revision AND w.revision IS NULL)",
    "due": DUE,
}
_WORK = {
    "review": "(p.revision<>latest.revision OR w.revision IS NOT NULL)",
    "open": "(w.revision IS NULL AND (e.stage IS NULL OR e.stage='draft'))",
    "finished": "e.stage IN ('complete','correct')",
    "exception": "cardinality(e.exceptions)>0",
}
_ACTIVITY = "coalesce(e.recorded_at,l.recorded_at)"
# Search the operator's words rather than the JSON property names. In particular
# a search for 'required' should not match every form with a required flag.
_RECORD_TEXT = """
    p.code,p.title,p.label,p.kind,p.reason,p.actor_name,w.actor_name,w.reason,
    (SELECT string_agg(value,' ') FROM jsonb_each_text(p.scope)),
    p.definition->>'source',p.definition->>'reference',p.definition->>'source_version',
    p.definition->>'instructions',p.definition #>> '{organization,folder}',
    p.definition #>> '{organization,document_type,name}',
    (SELECT string_agg(tag,' ') FROM jsonb_array_elements_text(p.definition #> '{organization,tags}') tag),
    (SELECT string_agg(concat_ws(' ',field->>'label',field->>'hint',field->>'unit',
        field->>'minimum',field->>'maximum',field->>'choices'),' ')
        FROM jsonb_array_elements(p.definition->'fields') field)
"""
_WORK_TEXT = """
    ,l.link_id,l.note,l.actor_name,e.actor_name,e.note,e.reason,
    (SELECT string_agg(value,' ') FROM jsonb_each_text(l.scope)),
    (SELECT string_agg(answer->>'value',' ') FROM jsonb_array_elements(e.answers) answer)
"""


def _scope(filters, params, scope, linked):
    values = scope.keys_only()
    if not values:
        return
    if linked:
        # An incoming work reference can be richer than the issued one. It must
        # contain the exact identity and every restriction recorded at issue.
        identity = scope.operation_identity()
        if identity:
            filters.append("l.scope @> %s AND l.scope <@ %s")
            params.append(Jsonb(identity))
        else:
            filters.append("l.scope=%s")
    else:
        filters.append(
            "NOT EXISTS (SELECT 1 FROM jsonb_each_text(%s) AS k WHERE p.scope ? k.key AND p.scope->>k.key <> k.value)"
        )
    params.append(Jsonb(values))


def conditions(system, query):
    linked = query.view == "links"
    filters, params = ["p.system_id=%s"], [system]
    activity = _ACTIVITY if linked else "p.recorded_at"
    for column, value in (
        ("p.code", query.code),
        ("p.kind", query.kind),
        ("coalesce(p.definition #>> '{organization,document_type,id}',p.kind)", query.type_id),
        ("p.revision", int(query.revision) if query.revision else None),
        ("p.definition->>'source'", query.source),
        (f"coalesce({_FOLDER},'')", query.folder),
    ):
        if value is not None:
            filters.append(f"{column}=%s")
            params.append(value)
    if query.media_types:
        filters.append("(p.definition #>> '{file,media_type}')=ANY(%s)")
        params.append(list(query.media_types))
    if query.tag:
        filters.append(f"({_TAGS}) ? %s")
        params.append(query.tag)
    if query.stage == "issued":
        filters.append("e.stage IS NULL")
    elif query.stage:
        filters.append("e.stage=%s")
        params.append(query.stage)
    if query.view == "catalog" and not query.all_revisions:
        filters.append("p.revision=latest.revision")
    if query.search:
        text = _RECORD_TEXT + (_WORK_TEXT if linked else "")
        filters.append(
            f"NOT EXISTS (SELECT FROM unnest(%s::text[]) word WHERE strpos(lower(concat_ws(' ',{text})),lower(word))=0)"
        )
        params.append(list(dict.fromkeys(query.search.split())))
    for operator, value in ((">=", query.after), ("<=", query.before)):
        if value:
            filters.append(f"({activity} AT TIME ZONE 'UTC')::date {operator} %s::date")
            params.append(value)
    _scope(filters, params, query.scope, linked)
    return " WHERE " + " AND ".join(filters), params


def selected_status(query):
    return (_WORK | _STATUS)[query.state or query.status]


def ordering(query):
    linked = query.view == "links"
    activity = _ACTIVITY if linked else "p.recorded_at"
    first = {
        "recent": "p.revision DESC" if query.view == "history" else activity + " DESC",
        "oldest": activity,
        "number": "p.code",
        "title": "lower(p.title)",
        "review": f"({_REVIEW_ON}) ASC NULLS LAST",
    }[query.order]
    return first + ",p.code,p.revision DESC" + (",l.link_id" if linked else "")


def _categories(connection, system, folder_search):
    # Search every historical folder in this system before limiting the suggestions.
    return connection.execute(
        f"""
        WITH names AS (
            SELECT {_FOLDER} AS folder, {_TAGS} AS tags
            FROM companion_service.controlled_publications p WHERE p.system_id=%s
        )
        SELECT ARRAY(SELECT DISTINCT folder FROM names WHERE folder IS NOT NULL
                     AND strpos(lower(folder),lower(%s))>0 ORDER BY folder LIMIT %s) AS folders,
               ARRAY(SELECT DISTINCT tag FROM names, jsonb_array_elements_text(tags) tag
                     ORDER BY tag LIMIT %s) AS tags
        """,
        (system, folder_search, _FACET_LIMIT + 1, _FACET_LIMIT + 1),
    ).fetchone()


def next_document_number(connection):
    # A read-only suggestion never consumes numbers on cancellation. The locked
    # expected_revision=0 check at approval prevents collisions with other authors.
    row = connection.execute(
        "SELECT max(substring(code FROM 5)::numeric) AS last FROM companion_service.controlled_publications "
        "WHERE system_id='documents' AND code ~ '^DOC-([0-9]{6}|[1-9][0-9]{6,35})$'"
    ).fetchone()
    number = int(row["last"] or 0) + 1
    return f"DOC-{number:06d}" if number < 10**36 else None


def _snapshot(connection, system):
    # All four facts are append-only. Their combined count advances on every
    # relevant write, including a correction or withdrawal on an earlier page.
    # Midnight UTC can also change the review-due column without a write.
    row = connection.execute(
        """
            SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') AS day,
                   (SELECT count(*) FROM companion_service.controlled_publications WHERE system_id=%s)
                 + (SELECT count(*) FROM companion_service.controlled_withdrawals WHERE system_id=%s)
                 + (SELECT count(*) FROM companion_service.controlled_links WHERE system_id=%s)
                 + (SELECT count(*) FROM companion_service.controlled_entries e
                    JOIN companion_service.controlled_links l USING (link_id) WHERE l.system_id=%s) AS n
            """,
        (system,) * 4,
    ).fetchone()
    return row["day"] + str(row["n"])


def summary(connection, system, query, source, params):
    # Count across every matching page before applying the one status button.
    # All statements use the same authorized repeatable-read transaction.
    statuses = _STATUS | _WORK if query.view == "links" else _STATUS
    columns = [f'count(*) FILTER (WHERE {expression}) AS "{name}"' for name, expression in statuses.items()]
    counts = connection.execute("SELECT " + ",".join(columns) + source, params).fetchone()
    names = _categories(connection, system, query.folder_search)
    return ControlledSummary(
        next_code=next_document_number(connection) if system == "documents" else None,
        allow_blank_reason=system == "documents",
        media_uploads=system == "documents" and has_media(connection),
        total=counts[query.state or query.status],
        counts=counts,
        folders=tuple(names["folders"][:_FACET_LIMIT]),
        tags=tuple(names["tags"][:_FACET_LIMIT]),
        more_folders=len(names["folders"]) > _FACET_LIMIT,
        more_tags=len(names["tags"]) > _FACET_LIMIT,
        snapshot=_snapshot(connection, system),
    )

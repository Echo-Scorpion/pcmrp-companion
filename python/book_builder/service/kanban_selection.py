"""Add supervisor filters before paging. Preserve the fast, ordinary floor view."""

from .kanban_search import matching_page
from .kanban_values import KanbanOrigin

# The first released version records the proposing employee, even if a different
# supervisor approved it. Use the same public employee labels as history_names.
_ORIGIN = r"""
    JOIN companion_service.lean_cards initial ON initial.card_id=c.card_id AND initial.version=1
    JOIN companion_service.principals maker ON maker.sid=initial.actor_sid
    LEFT JOIN companion_service.employee_credentials cred ON cred.sid=maker.sid
    LEFT JOIN LATERAL (
        SELECT label FROM (VALUES (1,btrim(cred.display_name)),
                                 (2,btrim(split_part(maker.account_name,chr(92),-1)))) names(priority,label)
        WHERE label<>'' AND label<>maker.sid AND upper(label) NOT LIKE 'S-1-%%'
        ORDER BY priority LIMIT 1
    ) creator ON true
"""
_SORTS = {
    "name": "lower(nullif(c.card->>'description',''))",
    "company_part_number": "lower(c.card->>'part_number')",
    "supplier_part_number": "lower(nullif(c.card->'design'->>'item_code',''))",
    "created_at": "initial.changed_at",
    "updated_at": "c.changed_at",
    "created_by": "lower(creator.label)",
    "card_id": "c.card_id",
}


def _order(options, show):
    searching = any(
        (
            options.part_description,
            options.created_by,
            options.created_from,
            options.created_to,
            options.updated_from,
            options.updated_to,
        )
    )
    recent = "updated_at" if show == "retired" else "created_at"
    field = options.sort or ("card_id" if searching else recent)
    descending = options.direction == "desc" if options.direction else field in ("updated_at", "created_at")
    direction = " DESC" if descending else " ASC"
    suffix = "" if field == "card_id" else ",c.card_id" + direction
    return _SORTS[field] + direction + " NULLS LAST" + suffix


def _criteria(options, params):
    conditions = ["true"]
    for value, predicate in (
        (options.created_from, "(initial.changed_at AT TIME ZONE 'UTC')::date>=%s"),
        (options.created_to, "(initial.changed_at AT TIME ZONE 'UTC')::date<=%s"),
        (options.updated_from, "(c.changed_at AT TIME ZONE 'UTC')::date>=%s"),
        (options.updated_to, "(c.changed_at AT TIME ZONE 'UTC')::date<=%s"),
    ):
        if value:
            conditions.append(predicate)
            params.append(value)
    return " AND ".join(conditions)


def catalog_rows(connection, query, statement, params):
    options = query.catalog
    source = " FROM (" + statement + ") c " + _ORIGIN + " WHERE " + _criteria(options, params)
    order = " ORDER BY " + _order(options, query.show)
    select = "SELECT c.*,initial.changed_at AS created_at,creator.label AS created_by"
    if options.part_description or options.created_by:
        # Both reads share the same repeatable-read lease. Find candidates using
        # scoped, visible text only, without fetching photos or buyer terms.
        fields = """SELECT c.card_id, creator.label AS created_by, c.card->>'description' AS description,
               c.card->>'used_for' AS used_for, c.card->>'part_number' AS part_number,
               c.card->'design'->>'item_code' AS item_code"""
        candidates = connection.execute(fields + source + order, params)
        keys, count = matching_page(candidates, options, query.offset)
        if not keys:
            return [], count
        selected = " AND c.card_id=ANY(%s::text[]) ORDER BY array_position(%s::text[], c.card_id)"
        return connection.execute(select + source + selected, (*params, keys, keys)).fetchall(), count
    rows = connection.execute(
        select + ",count(*) OVER() AS total" + source + order + " LIMIT %s OFFSET %s",
        (*params, options.per_page + 1, query.offset),
    ).fetchall()
    if not rows and query.offset:
        # An out-of-range cursor still reports the number of matching records.
        return rows, connection.execute("SELECT count(*) AS total" + source, params).fetchone()["total"]
    return rows, rows[0]["total"] if rows else 0


def origin(row):
    return KanbanOrigin(created_at=row["created_at"].isoformat(), created_by=row["created_by"])

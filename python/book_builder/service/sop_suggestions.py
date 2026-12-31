"""Scoped authoring hints. A suggestion never assigns an operation or grants access."""

from pydantic import TypeAdapter, ValidationError

from .lean_values import LeanLabel
from .store import Forbidden

_STATION = TypeAdapter(LeanLabel)
_PAGE = 30


def _routes(db, actor, query):
    if query.suggest != "operation" or not query.part_number:
        return []
    from .bom_dispatch_evidence import visible_jobs

    # Only show actual routing names from recent releases visible in My Work.
    # Do not return customer orders, workers, job numbers or quantities.
    jobs = visible_jobs(db, actor, query.part_number, limit=50) or []
    rows = {}
    for job in jobs:
        if job["status"] == "cancelled":
            continue
        for step in job["route"]["operations"]:
            value = step["name"].strip()
            if not value or query.search.casefold() not in value.casefold():
                continue
            try:
                station = _STATION.validate_python(step["work_center"])
            except ValidationError:
                station = None
            key = value.casefold(), (station or "").casefold()
            rows.setdefault(key, dict(value=value, part_number=query.part_number, station=station, source="routing"))
    return list(rows.values())


def authoring_choices(db, actor, query, supervise, scope, params):
    if not supervise:
        raise Forbidden("Procedure supervision required")
    # scope is the same approved-revision, archive, site and access predicate
    # used by the Procedures catalog. Filter before distinct values or paging.
    key = {"station": "p.summary->>'station'", "folder": "p.summary->>'folder'", "operation": "p.operation"}[
        query.suggest
    ]
    related = ",p.part_number,p.summary->>'station' AS station" if query.suggest == "operation" else ""
    if query.part_number:
        scope += " AND (p.part_number IS NULL OR p.part_number=%(part)s)"
    routes = _routes(db, actor, query)
    menu = routes[query.offset : query.offset + _PAGE + 1]
    if len(menu) <= _PAGE:
        result = db.execute(
            "SELECT DISTINCT btrim("
            + key
            + ") AS value"
            + related
            + scope
            + " AND btrim("
            + key
            + ")<>'' AND strpos(lower("
            + key
            + "),lower(%(term)s))>0"
            " ORDER BY value" + (",part_number,station" if related else "") + " LIMIT %(limit)s OFFSET %(offset)s",
            params
            | dict(
                part=query.part_number,
                term=query.search,
                limit=_PAGE + 1 - len(menu),
                offset=max(query.offset - len(routes), 0),
            ),
        )
        menu.extend(dict(source="procedure", **row) for row in result)
    return dict(
        items=(), suggestions=tuple(menu[:_PAGE]), next_offset=query.offset + _PAGE if len(menu) > _PAGE else None
    )

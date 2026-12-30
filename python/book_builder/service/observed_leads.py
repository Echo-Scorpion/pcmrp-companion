"""Authenticated historical review. A decision only publishes a scenario input."""

import json
from collections import defaultdict
from datetime import UTC, datetime
from hashlib import sha256
from uuid import UUID

from psycopg.types.json import Jsonb

from .api_contract import ContextChanged, parse_body
from .observed_lead_calculation import assess, build_samples, day, source_line
from .observed_lead_links import LATEST
from .observed_lead_purchases import purchase_samples
from .observed_lead_values import (
    LEAD_ROUTES,
    LeadDecision,
    LeadGroup,
    LeadPage,
    LeadReceipt,
    LeadReport,
    LeadReview,
    LeadSourceReport,
)
from .purchase_read import BuyerReportQuery
from .purchase_repository import employee_name
from .systems import require_system
from .users import authorize_permission

_REQUESTS = {path: body for path, _, body, _ in LEAD_ROUTES}


def _authorize(connection, actor, kind, *, write=False):
    require_system(connection, actor, "lead-times", supervise=write)
    authorize_permission(connection, actor, "purchasing")
    if kind == "make":
        # The link exposes all jobs, not just those assigned to the current employee.
        require_system(connection, actor, "dispatch", supervise=True)


def _sources(connection, kind, basis=None):
    now = datetime.now(UTC)
    today = day(now)
    if kind == "buy":
        return today, purchase_samples(connection, today, basis)
    try:
        from .dispatch_links import released_jobs_for_system
    except ModuleNotFoundError as error:
        if error.name != f"{__package__}.dispatch_links":
            raise
        return today, None
    return today, build_samples(released_jobs_for_system(connection), now)


def _decision(row):
    return LeadDecision.model_validate_json(
        json.dumps(
            dict(
                basis=row["basis"],
                estimate=row["estimate"],
                evidence=row["evidence"],
                action=row["action"],
                revision=str(row["revision"]),
                days=row["days"],
                reason=row["reason"],
                reviewer=row["actor_name"],
                changed_at=row["changed_at"].isoformat(),
            )
        )
    )


def _history(connection, basis):
    return tuple(
        _decision(row)
        for row in connection.execute(
            "SELECT * FROM companion_service.observed_lead_reviews "
            "WHERE kind=%s AND part_number=%s AND supplier_id=%s ORDER BY revision DESC LIMIT 10",
            basis.target,
        )
    )


def _group(basis, samples, latest):
    live = {item.observation.reference: item.live_version for item in samples if item.live_version is not None}
    estimate, observations, digest = assess(basis, [item.observation for item in samples], live_versions=live)
    names = {item.supplier_name for item in samples if item.supplier_name}
    return LeadGroup(
        basis=basis,
        supplier_name=next(iter(names)) if len(names) == 1 else None,
        estimate=estimate,
        evidence=digest,
        latest=latest,
    ), observations


def _matches(basis, samples, search):
    if not search:
        return True
    text = " ".join(
        str(value)
        for value in (
            *basis.model_dump().values(),
            *(item.supplier_name for item in samples),
            *(item.observation.reference for item in samples),
        )
        if value
    ).casefold()
    return all(word in text for word in search.casefold().split())


def _report(connection, context, query):
    today, sources = _sources(connection, query.kind, query.basis)
    groups = defaultdict(list)
    latest = {}
    reviews = ()
    if sources is not None:
        for item in sources:
            if query.basis is None or item.basis == query.basis:
                groups[item.basis].append(item)
        if query.basis:
            reviews = _history(connection, query.basis)
            if reviews:
                latest[query.basis.target] = reviews[0]
        else:
            for row in connection.execute(LATEST.format(where="WHERE kind=%s"), (query.kind,)):
                decision = _decision(row)
                latest[decision.basis.target] = decision
        # Keep withdrawal possible when the source has since lost every comparable row.
        for record in latest.values():
            if record.action == "publish" and query.basis in (None, record.basis):
                groups.setdefault(record.basis, [])

    selected = sorted(
        (key for key in groups if _matches(key, groups[key], query.search)),
        key=lambda key: (
            key.part_number,
            key.supplier_id or "",
            key.site or "",
            key.revision or "",
            key.unit or "",
            key.lot,
        ),
    )
    window = slice(query.offset, query.offset + query.limit)
    summaries = []
    observations = ()
    for basis in selected if query.basis else selected[window]:
        summary, rows = _group(basis, groups[basis], latest.get(basis.target))
        summaries.append(summary)
        if query.basis:
            observations = rows[window]
    return LeadReport(
        contract="companion-v1",
        context=context,
        as_of=today,
        kind=query.kind,
        available=sources is not None,
        total=len(selected),
        groups=tuple(summaries),
        observations=observations,
        reviews=reviews if summaries else (),
    )


def _record(connection, actor, key, command):
    digest = sha256(command.model_dump_json().encode()).hexdigest()
    previous = connection.execute(
        "SELECT * FROM companion_service.observed_lead_reviews WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, key),
    ).fetchone()
    if previous:
        if previous["input_sha256"] != digest:
            return None, "changed_command"
        return _decision(previous), None
    basis = command.basis
    history = _history(connection, basis)
    latest = history[0] if history else None
    if command.expected_revision != (latest.revision if latest else "0"):
        return None, "stale_lead"
    _, sources = _sources(connection, basis.kind, basis)
    if sources is None:
        return None, "stale_lead"
    group, _ = _group(basis, [item for item in sources if item.basis == basis], latest)
    if group.evidence != command.expected_evidence:
        return None, "stale_lead"
    days = None
    published = latest and latest.action == "publish"
    if command.action == "publish":
        days = group.estimate.days
        if days is None or days > 3650:
            return None, "no_lead_sample"
        if published and latest.evidence == group.evidence:
            return None, "stale_lead"
    elif not published or latest.basis != basis:
        return None, "stale_lead"
    row = connection.execute(
        """INSERT INTO companion_service.observed_lead_reviews
            (kind,part_number,supplier_id,revision,basis,estimate,evidence,action,days,reason,
             actor_sid,actor_name,command_id,input_sha256)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
        (
            *basis.target,
            int(command.expected_revision) + 1,
            Jsonb(basis.model_dump(mode="json")),
            Jsonb(group.estimate.model_dump(mode="json")),
            group.evidence,
            command.action,
            days,
            command.reason,
            actor.sid,
            employee_name(connection, actor),
            key,
            digest,
        ),
    ).fetchone()
    return _decision(row), None


def _source_history(store, inventory, actor, context, query):
    # Keep slow immutable Inventory work outside the service state lock. Recheck
    # grants and the selected generation before returning any historical fields.
    with store.transaction() as connection:
        store.state(connection)
        _authorize(connection, actor, "buy")
    source = inventory.buyer_report(
        actor,
        BuyerReportQuery(
            scope="performance", search=query.search, limit=query.limit, offset=query.offset, supplier_limit=1
        ),
    )
    page = source["result"]
    today = day((page.get("performance") or {}).get("as_of"))
    report = LeadSourceReport(
        contract="companion-v1",
        context=context,
        generation_id=source["generation_id"],
        captured=page["captured"],
        as_of=today,
        total=page["total"],
        lines=tuple(source_line(row, today) for row in page["items"]),
    )
    with store.transaction() as connection:
        state = store.state(connection)
        _authorize(connection, actor, "buy")
        if state["active_generation"] != source["generation_id"]:
            return 409, {"error": "stale_lead"}
    return 200, report.model_dump(mode="json")


def execute_observed_leads(store, inventory, actor, context, request):
    query = parse_body(request.body, _REQUESTS[request.path])
    if query.expected_context != context:
        raise ContextChanged
    if type(query) is LeadPage:
        return _source_history(store, inventory, actor, context, query)
    write = isinstance(query, LeadReview)
    with store.transaction(write=write) as connection:
        store.state(connection, lock=write)
        _authorize(connection, actor, query.basis.kind if write else query.kind, write=write)
        if write:
            decision, error = _record(connection, actor, UUID(request.command_id), query)
            if error:
                return 409, {"error": error}
            result = LeadReceipt(contract="companion-v1", context=context, decision=decision)
        else:
            result = _report(connection, context, query)
    return 200, result.model_dump(mode="json")

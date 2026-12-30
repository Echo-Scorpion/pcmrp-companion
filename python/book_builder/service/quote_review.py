"""Private supplier conversations. Only a supplier reply can change an order price."""

from collections import defaultdict
from datetime import date
from decimal import Decimal

from psycopg.types.json import Jsonb

from .quote_values import (
    QuoteActionLine,
    QuoteActivity,
    QuoteHistory,
    QuoteHistoryEntry,
    QuoteReplyBatch,
    QuoteTerms,
)


def active_events(connection, request_ids):
    """A later supplier reply resolves the previous decline or buyer proposal."""
    result = defaultdict(dict)
    for row in connection.execute(
        """SELECT DISTINCT ON (request_id,part_number,supplier_id)
               request_id,part_number,supplier_id,event_id,reply_revision,kind,counter_price
           FROM companion_service.quote_events e
           WHERE request_id=ANY(%s::bigint[]) AND NOT EXISTS (
               SELECT FROM companion_service.quote_replies r
               WHERE (r.request_id,r.part_number,r.supplier_id)=(e.request_id,e.part_number,e.supplier_id)
                 AND r.revision>COALESCE(e.reply_revision,0)
           ) ORDER BY request_id,part_number,supplier_id,event_id DESC""",
        (list(request_ids),),
    ):
        result[row["request_id"]][row["part_number"], row["supplier_id"]] = QuoteActivity(
            part_number=row["part_number"],
            supplier_id=row["supplier_id"],
            event_id=str(row["event_id"]),
            reply_revision=str(row["reply_revision"]) if row["reply_revision"] else None,
            kind=row["kind"],
            counter_price=row["counter_price"],
        )
    return result


def declined(events, offer):
    event = events.get((offer["part_number"], offer["supplier_id"]))
    return event is not None and event.kind == "decline"


def response_counts(connection, page):
    """Count suppliers with outstanding lines, even if a few parts are already priced."""
    ids = [row["request_id"] for row in page]
    events = active_events(connection, ids)
    offers = defaultdict(dict)
    for row in connection.execute(
        """SELECT DISTINCT ON (request_id,part_number,supplier_id)
               request_id,part_number,supplier_id,terms->'specification' AS specification
           FROM companion_service.quote_replies WHERE request_id=ANY(%s::bigint[])
           ORDER BY request_id,part_number,supplier_id,revision DESC""",
        (ids,),
    ):
        if not declined(events[row["request_id"]], row):
            offers[row["request_id"]][row["part_number"], row["supplier_id"]] = row["specification"]
    for row in page:
        request_id = row["request_id"]
        replies = offers[request_id]
        open_suppliers = set()
        for supplier in row["suppliers"]:
            code = supplier["supplier_id"]
            for line in row["lines"]:
                key = line["part_number"], code
                event = events[request_id].get(key)
                if event and event.kind == "decline":
                    continue
                if event or key not in replies or (line.get("specification") and replies[key] != line["specification"]):
                    open_suppliers.add(code)
                    break
        row["reply_count"] = len(replies)
        row["follow_up_count"] = len(open_suppliers)


def history_page(connection, request_id, query):
    """Show only this supplier and part. Keep private evidence off every supplier sheet."""
    rows = connection.execute(
        """WITH entries AS (
               SELECT 'reply' AS kind, revision, recorded_at, actor_sid, terms::text,
                      NULL AS evidence, NULL AS counter_price, 0 AS event_id
               FROM companion_service.quote_replies
               WHERE (request_id,part_number,supplier_id)=(%(id)s,%(part)s,%(vendor)s)
               UNION ALL
               SELECT e.kind,e.reply_revision,e.recorded_at,e.actor_sid,r.terms::text,
                      e.evidence,e.counter_price,e.event_id
               FROM companion_service.quote_events e LEFT JOIN companion_service.quote_replies r
                 ON (r.request_id,r.part_number,r.supplier_id,r.revision)=
                    (e.request_id,e.part_number,e.supplier_id,e.reply_revision)
               WHERE (e.request_id,e.part_number,e.supplier_id)=(%(id)s,%(part)s,%(vendor)s)
           )
           SELECT entries.*, COALESCE(c.display_name,p.account_name,p.role) AS name
           FROM entries JOIN companion_service.principals p ON p.sid=entries.actor_sid
           LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid
           ORDER BY revision DESC NULLS LAST,event_id DESC LIMIT 21 OFFSET %(offset)s""",
        {"id": int(request_id), "part": query.part_number, "vendor": query.supplier_id, "offset": query.offset},
    ).fetchall()
    return QuoteHistory(
        entries=tuple(
            QuoteHistoryEntry(
                kind=row["kind"],
                reply_revision=str(row["revision"]) if row["revision"] else None,
                recorded_at=row["recorded_at"],
                recorded_by=row["name"].split("\\")[-1],
                terms=QuoteTerms.model_validate_json(row["terms"]) if row["terms"] else None,
                evidence=row["evidence"],
                counter_price=row["counter_price"],
            )
            for row in rows[:20]
        ),
        next_offset=query.offset + 20 if len(rows) > 20 else None,
    )


def _material(terms):
    fields = terms.model_dump(mode="json", include=set(QuoteTerms.model_fields))
    for key in ("price", "units_per_pack", "minimum_units", "freight", "lot_charge", "discount_percent", "tax_percent"):
        if fields.get(key) is not None:
            fields[key] = Decimal(fields[key])
    return fields


def _can_counter(previous, event, requested, proposed):
    return (
        previous
        and (not event or event.kind != "decline")
        and (not previous.valid_until or previous.valid_until >= date.today())
        and (
            not requested.get("specification")
            or (previous.specification and previous.specification.model_dump() == requested["specification"])
        )
        and Decimal(previous.price) != Decimal(proposed)
    )


def append_replies(connection, actor, command):
    """Check the whole batch under the service write lock before appending any changes."""
    lines = command.lines if isinstance(command, QuoteReplyBatch) else (command,)
    number, vendor = int(command.request_id), command.supplier_id
    source = connection.execute(
        "SELECT lines FROM companion_service.quote_requests WHERE request_id=%s AND suppliers @> %s",
        (number, Jsonb([{"supplier_id": vendor}])),
    ).fetchone()
    if not source:
        return 404, {"error": "not_found"}
    parts = {item["part_number"]: item for item in source["lines"]}
    versions = {
        row["part_number"]: row
        for row in connection.execute(
            "SELECT DISTINCT ON (part_number) part_number,revision,terms::text FROM companion_service.quote_replies "
            "WHERE request_id=%s AND supplier_id=%s ORDER BY part_number,revision DESC",
            (number, vendor),
        )
    }
    current = active_events(connection, [number])[number]
    events, prices = [], []
    for line in lines:
        part = line.part_number
        if part not in parts:
            return 404, {"error": "not_found"}
        old = versions.get(part)
        event = current.get((part, vendor))
        if line.expected_revision != (str(old["revision"]) if old else None) or line.expected_activity != (
            event.event_id if event else None
        ):
            return 409, {"error": "stale_quote"}
        previous = QuoteTerms.model_validate_json(old["terms"]) if old else None
        if isinstance(line, QuoteActionLine):
            if line.kind == "counter":
                if not _can_counter(previous, event, parts[part], line.counter_price):
                    return 409, {"error": "stale_quote"}
                if event and Decimal(event.counter_price) == Decimal(line.counter_price):
                    continue
            elif event and event.kind == "decline":
                continue
            events.append(
                (number, part, vendor, old and old["revision"], actor.sid, line.kind, line.evidence, line.counter_price)
            )
        elif not previous or (event and event.kind == "decline") or _material(line) != _material(previous):
            # Reopening a declined line is a material change. Merely re-saving
            # a prior price cannot resolve a pending buyer proposal.
            terms = line.model_dump(mode="json", include=set(QuoteTerms.model_fields))
            prices.append((number, part, vendor, old["revision"] + 1 if old else 1, actor.sid, Jsonb(terms)))
    with connection.cursor() as cursor:
        if prices:
            cursor.executemany(
                "INSERT INTO companion_service.quote_replies (request_id,part_number,supplier_id,revision,actor_sid,terms) "
                "VALUES (%s,%s,%s,%s,%s,%s)",
                prices,
            )
        if events:
            cursor.executemany(
                "INSERT INTO companion_service.quote_events "
                "(request_id,part_number,supplier_id,reply_revision,actor_sid,kind,evidence,counter_price) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                events,
            )
    return None

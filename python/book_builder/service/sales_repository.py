"""Append-only sales history, access checked by the caller under the shared service state lock."""

import json
import re
from decimal import Decimal

from psycopg.types.json import Jsonb

from pcmrp.search import SearchQuery

from .api_contract import DocumentNotFound
from .sales_copy import duplicate_companion, duplicate_native
from .sales_domain import balances, deliveries, filled_quantity, sum_money, transition
from .sales_links import order_number, record_check
from .sales_reports import blocks_for, matches, sales_report, snapshot_of, summary
from .sales_source import order_keys, serial_keys
from .sales_values import SalesConflict, SalesDetail, SalesEvent, SalesListPage, SalesReceipt


def _current(connection, order_id):
    return connection.execute(
        "SELECT * FROM companion_service.sales_revisions WHERE order_id=%s ORDER BY revision DESC LIMIT 1",
        (int(order_id),),
    ).fetchone()


def _receipt(envelope, row):
    return SalesReceipt(**envelope, order_id=str(row["order_id"]), revision=str(row["revision"]), status=row["status"])


def replay(connection, actor, key, digest, envelope):
    row = connection.execute(
        "SELECT order_id,revision,status,input_sha256 FROM companion_service.sales_revisions "
        "WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, key),
    ).fetchone()
    if row and row["input_sha256"] != digest:
        raise SalesConflict("changed_command")
    return _receipt(envelope, row) if row else None


def _duplicate(connection, change, catalog, today):
    template = change.template
    if template.source == "pcmrp":
        return duplicate_native(template, catalog, change.expected_generation, today)
    match = re.fullmatch(r"CS-([0-9]{6,19})", template.order_number)
    if not match or int(match[1]) > 0x7FFFFFFFFFFFFFFF or order_number(match[1]) != template.order_number:
        raise SalesConflict("sales_copy")
    row = _current(connection, match[1])
    if not row or str(row["revision"]) != template.revision:
        raise SalesConflict("sales_stale")
    return duplicate_companion(template, snapshot_of(row).document, today)


def _reference_keys(document, *, delivered=None):
    if delivered is None:
        po, serials = order_keys(document)
    else:
        # Cancelling the remainder releases the PO and unused serials, never a delivered unit.
        po = set()
        serials = {
            key
            for line in document.lines
            if filled_quantity(line, delivered) > 0
            for key in serial_keys(line.part_number, line.serial)
        }
    return sorted(json.dumps(key, ensure_ascii=False) for key in po | {("serial", value) for value in serials})


def _check_other_orders(connection, order_id, references):
    # Probe the GIN index first. Only the latest revision reserves keys.
    conflict = connection.execute(
        """SELECT 1 FROM companion_service.sales_revisions r
           WHERE r.reference_keys && %s::text[] AND r.order_id<>%s
             AND NOT EXISTS (SELECT FROM companion_service.sales_revisions later
                             WHERE later.order_id=r.order_id AND later.revision>r.revision)
           LIMIT 1""",
        (references, order_id),
    ).fetchone()
    if conflict:
        raise SalesConflict("sales_duplicate")


def _validate_projection(change, catalog, snapshot, prior=None):
    # Always publish every current block. Only the deliveries affected by this action can veto it.
    blocked = catalog.blocked(snapshot.document)
    if not blocked:
        return blocked
    lines = snapshot.document.lines
    if change.fulfillment:
        # Validate the target even if this fulfillment takes its remaining quantity to zero.
        target = change.fulfillment.line_id
        affected = {line.line_id for line in lines if any(item.line_id == target for item in deliveries(line))}
    elif change.action == "amend" and prior is not None:
        previous = {line.line_id: line for line in prior.document.lines}
        affected = {line.line_id for line in lines if line != previous.get(line.line_id)}
    elif change.action == "resume":
        # A blanket cap can have an unscheduled balance and no deliveries to resume.
        affected = {
            line.line_id
            for line in lines
            for item in deliveries(line)
            if Decimal(snapshot.fulfilled.get(item.line_id, "0")) < Decimal(item.quantity)
        }
    else:
        affected = set(blocked)
    reasons = {reason for key, reason in blocked.items() if key in affected}
    if "native_order" in blocked.values() or "native_serial" in reasons:
        raise SalesConflict("sales_duplicate")
    if {"part_missing", "stock_unit"} & reasons or (change.fulfillment and reasons):
        raise SalesConflict("sales_part")
    return blocked


def apply_change(connection, actor, envelope, change, key, digest, catalog, today):
    previous = _current(connection, change.order_id) if change.order_id else None
    if change.order_id and (not previous or str(previous["revision"]) != change.expected_revision):
        raise SalesConflict("sales_stale")
    prior = snapshot_of(previous) if previous else None
    if change.action == "duplicate":
        status, snapshot = "draft", _duplicate(connection, change, catalog, today)
    else:
        status, snapshot = transition(
            change,
            prior,
            previous["status"] if previous else None,
            today,
        )
    references = []
    if status == "cancelled":
        references = _reference_keys(snapshot.document, delivered=snapshot.fulfilled)
    elif status != "draft":
        references = _reference_keys(snapshot.document)
    if change.action in ("confirm", "amend", "resume", "fulfill"):
        _check_other_orders(connection, int(change.order_id), references)
        blocked = _validate_projection(change, catalog, snapshot, prior)
    if previous:
        order_id, revision = previous["order_id"], previous["revision"] + 1
    else:
        order_id = connection.execute(
            "INSERT INTO companion_service.sales_orders(actor_sid) VALUES (%s) RETURNING order_id", (actor.sid,)
        ).fetchone()["order_id"]
        revision = 1
    row = connection.execute(
        """INSERT INTO companion_service.sales_revisions
           (order_id,revision,actor_sid,actor_name,assertion_id,command_id,input_sha256,action,reason,status,
            reference_keys,snapshot)
           SELECT %s,%s,p.sid,COALESCE(e.display_name,p.account_name,p.sid),%s,%s,%s,%s,%s,%s,%s::text[],%s
           FROM companion_service.principals p
           LEFT JOIN companion_service.employee_credentials e ON e.sid=p.sid WHERE p.sid=%s
           RETURNING order_id,revision,status""",
        (
            order_id,
            revision,
            actor.assertion_id,
            key,
            digest,
            change.action,
            change.reason,
            status,
            references,
            Jsonb(snapshot.model_dump(mode="json")),
            actor.sid,
        ),
    ).fetchone()
    if status == "open":
        record_check(connection, order_id, revision, change.expected_generation, blocked)
    return _receipt(envelope, row)


def order_list(connection, envelope, query):
    matcher = SearchQuery(query.query)
    items = []
    count = 0
    for row in connection.execute(
        "SELECT * FROM companion_service.sales_current WHERE (%s::text IS NULL OR status=%s) ORDER BY order_id DESC",
        (query.status, query.status),
    ):
        if matches(row, matcher):
            if query.offset <= count < query.offset + query.limit:
                items.append(summary(row, snapshot_of(row)))
            count += 1
    return SalesListPage(**envelope, total=count, items=tuple(items))


def order_detail(connection, envelope, query, active_generation):
    latest = _current(connection, query.order_id)
    if not latest:
        raise DocumentNotFound
    row = latest
    if query.revision and query.revision != str(latest["revision"]):
        row = connection.execute(
            "SELECT * FROM companion_service.sales_revisions WHERE order_id=%s AND revision=%s",
            (int(query.order_id), int(query.revision)),
        ).fetchone()
        if not row:
            raise DocumentNotFound
    snapshot = snapshot_of(row)
    generation_id = active_generation if row is latest else snapshot.generation_id
    check = connection.execute(
        "SELECT blocked FROM companion_service.sales_checks WHERE order_id=%s AND revision=%s AND generation_id=%s",
        (row["order_id"], row["revision"], generation_id),
    ).fetchone()
    blocked = blocks_for(row | {"blocked": check["blocked"] if check else None}, snapshot)
    values = balances(snapshot, row["status"], blocked)
    events = connection.execute(
        """SELECT revision,status,action,actor_sid,actor_name,recorded_at,reason,snapshot->'fulfillment' AS fulfillment
           FROM companion_service.sales_revisions WHERE order_id=%s ORDER BY revision DESC LIMIT 50 OFFSET %s""",
        (row["order_id"], query.history_offset),
    )
    return SalesDetail(
        **envelope,
        order=summary(row, snapshot),
        latest_revision=str(latest["revision"]),
        document=snapshot.document,
        origin=snapshot.origin,
        balances=values,
        totals=sum_money(values[line.line_id].amounts for line in snapshot.document.lines),
        generation_id=generation_id,
        history=tuple(
            SalesEvent.model_validate_json(
                json.dumps(
                    event | {"revision": str(event["revision"]), "recorded_at": event["recorded_at"].isoformat()}
                )
            )
            for event in events
        ),
    )


def report(connection, envelope, query, today, generation_id):
    rows = connection.execute(
        """SELECT s.order_id,s.revision,s.status,s.snapshot,c.blocked FROM companion_service.sales_current s
           LEFT JOIN companion_service.sales_checks c ON s.order_id=c.order_id AND s.revision=c.revision
               AND c.generation_id=%s
           WHERE s.status IN ('open','held') ORDER BY s.order_id""",
        (generation_id,),
    )
    return sales_report(envelope, rows, query, today, generation_id)

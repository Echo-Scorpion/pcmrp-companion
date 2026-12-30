"""Requests for supplier pricing never change stock, open supply or pc/MRP."""

import json
from collections import defaultdict
from hashlib import sha256
from uuid import UUID

from psycopg.types.json import Jsonb

from pcmrp.search import SearchQuery

from .api_contract import ContextChanged, parse_body
from .quote_batches import group_keys, related_requests
from .quote_recommendations import original_need
from .quote_review import active_events, append_replies, declined, history_page, response_counts
from .quote_values import (
    QUOTE_ROUTES,
    CreateQuoteBatch,
    CreateQuoteRequest,
    QuoteBatchResponse,
    QuoteComparison,
    QuoteDetail,
    QuoteDetailQuery,
    QuoteDetailResponse,
    QuoteFollowUp,
    QuoteLine,
    QuoteListQuery,
    QuoteListResponse,
    QuoteReplyBatch,
    QuoteReplyBody,
    QuoteSummary,
    QuoteSupplier,
    RequestedQuoteLine,
    priced_reply,
    supplier_totals,
)
from .store import ServiceStore
from .users import authorize_permission

REQUEST_MODELS = {path: body for path, _, body, _ in QUOTE_ROUTES}


def _follow_up(row):
    if row["response_due"] is None:
        return None
    return QuoteFollowUp(response_due=row["response_due"], owner=row["owner"])


def _comparisons(connection, request_id, parts):
    sibling_ids = related_requests(connection, [request_id]).get(int(request_id))
    if not sibling_ids:
        return ()
    activities = active_events(connection, sibling_ids)
    shared = connection.execute(
        "SELECT request_id,lines,suppliers FROM companion_service.quote_requests "
        "WHERE request_id=ANY(%s::bigint[]) ORDER BY request_id",
        (sorted(sibling_ids),),
    ).fetchall()
    offers = defaultdict(list)
    for row in connection.execute(
        """SELECT DISTINCT ON (request_id,part_number,supplier_id)
               request_id,part_number,supplier_id,revision,recorded_at,terms::text
           FROM companion_service.quote_replies
           WHERE request_id=ANY(%s::bigint[]) AND part_number=ANY(%s::text[])
           ORDER BY request_id,part_number,supplier_id,revision DESC""",
        (sorted(sibling_ids), sorted(parts)),
    ):
        offers[row["request_id"]].append(row)
    matches = []
    for other in shared:
        lines = tuple(
            QuoteLine.model_validate_json(json.dumps({k: v for k, v in raw.items() if k in QuoteLine.model_fields}))
            for raw in other["lines"]
            if raw["part_number"] in parts
        )
        if not lines:
            continue
        requested = {line.part_number: line for line in lines}
        events = activities[other["request_id"]]
        matches.append(
            QuoteComparison(
                request_id=str(other["request_id"]),
                lines=lines,
                line_count=len(other["lines"]),
                suppliers=tuple(QuoteSupplier(**item) for item in other["suppliers"]),
                activities=tuple(event for event in events.values() if event.part_number in requested),
                replies=tuple(
                    priced_reply(offer, requested[offer["part_number"]])
                    for offer in offers[other["request_id"]]
                    if not declined(events, offer)
                ),
            )
        )
    return tuple(matches)


def quote_detail(connection, request_id, *, compare=False, history=None):
    row = connection.execute(
        "SELECT lines,suppliers,created_at,response_due,owner FROM companion_service.quote_requests "
        "LEFT JOIN companion_service.quote_tracking USING (request_id) WHERE request_id=%s",
        (request_id,),
    ).fetchone()
    if row is None:
        return None
    lines = tuple(RequestedQuoteLine.model_validate_json(json.dumps(item)) for item in row["lines"])
    requested = {line.part_number: line for line in lines}
    offers = connection.execute(
        "SELECT DISTINCT ON (part_number,supplier_id) part_number,supplier_id,revision,recorded_at,terms::text "
        "FROM companion_service.quote_replies WHERE request_id=%s ORDER BY part_number,supplier_id,revision DESC",
        (request_id,),
    ).fetchall()
    events = active_events(connection, [int(request_id)])[int(request_id)]
    replies = tuple(
        priced_reply(offer, requested[offer["part_number"]]) for offer in offers if not declined(events, offer)
    )
    return QuoteDetail(
        request_id=str(request_id),
        created_at=row["created_at"],
        follow_up=_follow_up(row),
        activities=tuple(events.values()),
        history=history_page(connection, request_id, history) if history else None,
        lines=lines,
        suppliers=tuple(QuoteSupplier(**item) for item in row["suppliers"]),
        replies=replies,
        supplier_totals=supplier_totals(replies, len(lines)),
        comparisons=_comparisons(connection, request_id, requested) if compare else (),
    )


def _list(connection, query):
    before = int(query.before_id) if query.before_id is not None else None
    part = Jsonb([{"part_number": query.part_number}]) if query.part_number else None
    # Accept the number as displayed on the request. Keep the exact part
    # constraint and pagination outside the search alternatives.
    number = query.search.casefold().removeprefix("rfq ")
    rows = connection.execute(
        "SELECT request_id,created_at,lines,suppliers,response_due,owner "
        "FROM companion_service.quote_requests r LEFT JOIN companion_service.quote_tracking USING (request_id) "
        "WHERE (%s::bigint IS NULL OR r.request_id<%s) "
        """AND (%s::jsonb IS NULL OR r.lines @> %s::jsonb)
        AND (r.request_id::text = %s OR NOT EXISTS (
            SELECT 1 FROM unnest(%s::text[]) AS terms(pattern)
            WHERE NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(r.lines) AS line
                WHERE lower(line->>'part_number') LIKE pattern OR lower(line->>'description') LIKE pattern
            ) AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(r.suppliers) AS supplier
                WHERE lower(supplier->>'supplier_id') LIKE pattern OR lower(supplier->>'name') LIKE pattern
            )
        )) ORDER BY r.request_id DESC LIMIT %s""",
        (before, before, part, part, number, SearchQuery(query.search).patterns, query.limit + 1),
    ).fetchall()
    response_counts(connection, rows[: query.limit])
    page = tuple(
        QuoteSummary(
            request_id=str(row["request_id"]),
            created_at=row["created_at"],
            follow_up=_follow_up(row),
            reply_count=row["reply_count"],
            follow_up_count=row["follow_up_count"],
            part_numbers=tuple(line["part_number"] for line in row["lines"]),
            supplier_names=tuple(supplier["name"] for supplier in row["suppliers"]),
        )
        for row in rows[: query.limit]
    )
    return page, page[-1].request_id if len(rows) > query.limit else None


def _insert_request(connection, actor, group, origins):
    body = group.model_dump(mode="json")
    for line in body["lines"]:
        if line.get("from_mrp"):
            line["recommendation"] = origins[line["part_number"]]
    request_id = connection.execute(
        "INSERT INTO companion_service.quote_requests (actor_sid,lines,suppliers) VALUES (%s,%s,%s) RETURNING request_id",
        (actor.sid, Jsonb(body["lines"]), Jsonb(body["suppliers"])),
    ).fetchone()["request_id"]
    if group.follow_up:
        connection.execute(
            "INSERT INTO companion_service.quote_tracking (request_id,response_due,owner) VALUES (%s,%s,%s)",
            (request_id, group.follow_up.response_due, group.follow_up.owner),
        )
    return request_id


def _save_batch(connection, actor, key, batch, origins):
    # All groups and receipts commit together. A retry can recover every ID from the original command.
    digest = sha256(batch.model_dump_json().encode("utf-8")).hexdigest()
    keys = group_keys(key, len(batch.requests))
    existing = {
        row["command_id"]: row
        for row in connection.execute(
            "SELECT command_id,request_id,input_sha256 FROM companion_service.quote_commands "
            "WHERE actor_sid=%s AND command_id=ANY(%s::uuid[])",
            (actor.sid, list(keys)),
        ).fetchall()
    }
    if existing:
        if len(existing) != len(keys) or any(row["input_sha256"] != digest for row in existing.values()):
            return 409, {"error": "changed_command"}
        return 200, [existing[item]["request_id"] for item in keys]
    request_ids = []
    for group_key, group in zip(keys, batch.requests, strict=True):
        request_id = _insert_request(connection, actor, group, origins)
        connection.execute(
            "INSERT INTO companion_service.quote_commands (actor_sid,command_id,request_id,input_sha256) "
            "VALUES (%s,%s,%s,%s)",
            (actor.sid, group_key, request_id, digest),
        )
        request_ids.append(request_id)
    return 200, request_ids


class ServiceQuotes:
    def __init__(self, database, *, source_instance, recommendations):
        self.recommendations = recommendations
        self.store = ServiceStore(database, source_instance=source_instance)

    def _capture(self, actor, key, command):
        groups = command.requests if isinstance(command, CreateQuoteBatch) else (command,)
        parts = tuple(sorted({line.part_number for group in groups for line in group.lines if line.from_mrp}))
        if not parts:
            return {}
        # Authorize before reading planning data and again in the short write transaction.
        # A committed key must replay even when its original planning generation has gone.
        with self.store.transaction() as connection:
            authorize_permission(connection, actor, "prepare_purchases")
            if connection.execute(
                "SELECT 1 FROM companion_service.quote_commands WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, key),
            ).fetchone():
                return {}
        return original_need(actor, self.recommendations, parts)

    def execute(self, actor, context, request):
        envelope = {"contract": "companion-v1", "context": context}
        command = parse_body(request.body, REQUEST_MODELS[request.path])
        write = isinstance(command, (CreateQuoteRequest, CreateQuoteBatch, QuoteReplyBody, QuoteReplyBatch))
        if write and command.expected_context != context:
            raise ContextChanged
        origins = (
            self._capture(actor, UUID(request.command_id), command)
            if isinstance(command, (CreateQuoteRequest, CreateQuoteBatch))
            else {}
        )
        with self.store.transaction(write=write) as connection:
            # Serialize the short mutation with access revocation and other buyers' edits.
            self.store.state(connection, lock=write)
            authorize_permission(connection, actor, "prepare_purchases" if write else "purchasing")
            if isinstance(command, QuoteListQuery):
                page, before = _list(connection, command)
                result = QuoteListResponse(**envelope, requests=page, next_before_id=before)
                return 200, result.model_dump(mode="json")
            if isinstance(command, CreateQuoteBatch):
                status, ids = _save_batch(connection, actor, UUID(request.command_id), command, origins)
                if status != 200:
                    return status, ids
                result = QuoteBatchResponse(**envelope, request_ids=tuple(map(str, ids)))
                return 200, result.model_dump(mode="json")
            if write:
                status, value = self._save(connection, actor, UUID(request.command_id), command, origins)
                if status != 200:
                    return status, value
                request_id = value
            else:
                request_id = int(command.request_id)
            compare = isinstance(command, QuoteDetailQuery) and command.include_comparisons
            history = command.history if isinstance(command, QuoteDetailQuery) else None
            detail = quote_detail(connection, request_id, compare=compare, history=history)
            if detail is None:
                return 404, {"error": "not_found"}
            return 200, QuoteDetailResponse(**envelope, request=detail).model_dump(mode="json")

    @staticmethod
    def _save(connection, actor, key, command, origins):
        digest = sha256(command.model_dump_json().encode("utf-8")).hexdigest()
        prior = connection.execute(
            "SELECT request_id,input_sha256 FROM companion_service.quote_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, key),
        ).fetchone()
        if prior:
            if digest != prior["input_sha256"]:
                return 409, {"error": "changed_command"}
            return 200, prior["request_id"]
        if isinstance(command, CreateQuoteRequest):
            request_id = _insert_request(connection, actor, command, origins)
        else:
            request_id = int(command.request_id)
            conflict = append_replies(connection, actor, command)
            if conflict:
                return conflict
        connection.execute(
            "INSERT INTO companion_service.quote_commands (actor_sid,command_id,request_id,input_sha256) VALUES (%s,%s,%s,%s)",
            (actor.sid, key, request_id, digest),
        )
        return 200, request_id

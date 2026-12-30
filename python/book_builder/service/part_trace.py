"""A bounded projection of existing evidence. Never expose audit rows, actors or arbitrary metadata."""

import math
import re
from datetime import UTC, datetime
from typing import Annotated, Literal, get_args

from pydantic import Field

from .api_contract import Revision, ServiceContext
from .part_ecn_values import EcnId
from .policy_values import Model, PartNumber
from .purchase_values import OrderStatus, PurchaseAction

EVENT_LIMIT = 16
_TEXT = re.compile(r"[A-Za-z0-9 ,.'()#&%+-]{1,200}")
_PRIVATE = re.compile(
    r"S-\d+-\d+-|(?:\d{1,3}\.){3}\d{1,3}|\b(?:sid|username|login|password|credential\w*|secret|token|bearer|"
    r"api[ -]?key|account|domain|server|host|https?|www)\b|\w\.\w{2,}\b",
    re.I,
)
_ECN = {
    "part_ecn_save": "Preliminary saved",
    "part_ecn_submit": "Submitted for review",
    "part_ecn_approve": "Approved in Engineering",
    "part_ecn_return": "Returned for changes",
    "part_ecn_decline": "Declined in Engineering",
    "part_ecn_resolve": "Correction resolved",
    "part_ecn_queue": "Release requested",
    "part_ecn_result": "Release unconfirmed",
    "part_ecn_verify": "Release verified",
}
# Literal values can include nested Literals. Only admit known scalar codes.
_ACTIONS = {a for a in get_args(PurchaseAction) if isinstance(a, str)} | {
    "create",
    "edit",
    "issue_po",
    "amend_po",
    "cancel_po",
    "receive_po",
    "accept_receipt",
    "reject_receipt",
    "correct_receipt",
    "unknown",
    "conflict",
    "unavailable",
    "supplier_unavailable",
    "source_unverified",
}
_STOCK = {"onhand": "On hand", "onorder": "On order", "avail": "Available", "area2qty": "Area 2"}
_ID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")


class OperatorTraceQuery(Model):
    expected_context: ServiceContext
    part_number: PartNumber


class OperatorTraceEvent(Model):
    kind: Literal["classification", "part_ecn", "purchase", "publication"]
    occurred_at: str
    revision: Revision
    summary: Annotated[str, Field(max_length=300)]
    reason: Annotated[str, Field(max_length=200)] | None
    order_id: Revision | None
    proposal_id: EcnId | None


class OperatorTraceResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    part_number: PartNumber
    purchasing: bool
    has_more: bool
    events: Annotated[tuple[OperatorTraceEvent, ...], Field(max_length=4 * EVENT_LIMIT)]


def _safe(value):
    if not value:
        return None
    if not isinstance(value, str) or not _TEXT.fullmatch(value) or _PRIVATE.search(value):
        return "Text withheld. Check the original."
    return value.strip() or None


def _event(row, kind, summary, *, reason=None, order=None, proposal=None):
    return OperatorTraceEvent(
        kind=kind,
        occurred_at=row["at"].astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        revision=str(row["revision"]),
        summary=summary,
        reason=reason,
        order_id=order,
        proposal_id=proposal,
    )


def classification(row):
    name = row["part_type"]
    text = "Part Type override cleared" if name is None else "Part Type assigned · " + (_safe(name) or "Unknown")
    return _event(row, "classification", text)


def _resolution(row):
    # A correction event stores the whole ECN, including prior decisions on
    # other proposals. Select only the unique latest resolution of this one.
    latest = reason = None
    if not row["proposal"] or not isinstance(row.get("corrections"), list):
        return None
    for item in row["corrections"]:
        if not isinstance(item, dict) or item.get("open") is not False:
            continue
        decisions = item.get("decisions")
        if not isinstance(decisions, list) or not decisions or not isinstance(decisions[-1], dict):
            return None
        decision = decisions[-1]
        if decision.get("proposal_id") != row["proposal"]:
            continue
        try:
            at = datetime.fromisoformat(decision.get("at"))
        except (TypeError, ValueError):
            return None
        if at.tzinfo is None or at > row["at"]:
            return None
        if latest is None or at > latest:
            latest, reason = at, decision.get("reason")
        elif at == latest:
            reason = None
    return reason


def engineering(row):
    label = _ECN.get(row["action"])
    proposal = row["proposal"] if row.get("link", True) else None
    reason = _resolution(row) if row["action"] == "part_ecn_resolve" else row.get("reason")
    return _event(
        row,
        "part_ecn",
        label or "Unknown engineering event",
        proposal=proposal if label and proposal and _ID.fullmatch(proposal) else None,
        reason=_safe(reason) if label else None,
    )


def purchase(row):
    action, status = row["action"], row["status"]
    known = action in _ACTIONS and status in get_args(OrderStatus)
    if not known:
        label = "Unknown order event"
    elif status in ("sending", "uncertain"):
        label = "Posting unconfirmed · " + action.replace("_", " ")
    else:
        label = action.replace("_", " ").capitalize() + " · " + status.replace("_", " ")
    return _event(row, "purchase", label, order=str(row["order_id"]), reason=_safe(row["reason"]) if known else None)


def publication(row):
    try:
        captured = datetime.fromisoformat(row["captured_at"])
        if not captured.tzinfo:
            raise ValueError
        stamp = captured.astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")
    except (ValueError, TypeError, OverflowError):
        stamp = "time unknown"
    changes = []
    for code, label in _STOCK.items():
        pair = row["observations"].get(code)
        if pair is not None:
            if all(type(n) in (int, float) and math.isfinite(n) for n in pair):
                changes.append(f"{label} {pair[0]} → {pair[1]}")
            else:
                changes.append(f"{label} unknown")
    stock = ", ".join(changes) or "No stock change recorded for this part"
    return _event(row, "publication", f"Company capture {stamp} · {stock}")


def timeline(types, ecns, orders, captures):
    # The ECN queue can open a proposal in these three stages only. Keep
    # earlier events visible when the latest entry records a return to draft.
    latest = {}
    linked = []
    for row in ecns:
        stage = latest.setdefault(row["proposal"], row["status"])
        linked.append(row if stage in ("submitted", "approved", "verified") else row | {"link": False})
    feeds = ((types, classification), (linked, engineering), (orders, purchase), (captures, publication))
    events = [project(row) for rows, project in feeds for row in rows[:EVENT_LIMIT]]
    events.sort(key=lambda event: event.occurred_at, reverse=True)
    return tuple(events), any(len(rows) > EVENT_LIMIT for rows, _ in feeds)

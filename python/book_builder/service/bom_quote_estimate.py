"""Conservative purchase estimates at a quoted quantity. No accounting or order writes."""

import json
from collections import defaultdict
from datetime import UTC, timedelta
from decimal import Decimal, localcontext

from pcmrp.production_planning import net_shortage_quantity
from pcmrp.purchase_sizing import purchase_sizing

from . import quotes
from .bom_workspace import reject
from .quote_values import QuoteReply, RequestedQuoteLine
from .store import Forbidden


def reply_evidence(db, actor, numbers):
    """Check price access in this transaction, before touching supplier records."""
    from .users import authorize_permission

    if actor is None:
        return None
    try:
        authorize_permission(db, actor, "purchasing")
    except Forbidden:
        return None
    rows = db.execute(
        """
        SELECT chosen.request_id,chosen.part_number,chosen.supplier_id,chosen.revision,
               chosen.recorded_at,chosen.terms::text,r.lines,r.suppliers
        FROM (
            SELECT DISTINCT ON (request_id,part_number,supplier_id)
                   request_id,part_number,supplier_id,revision,recorded_at,terms
            FROM companion_service.quote_replies
            WHERE part_number=ANY(%s::text[])
            ORDER BY request_id,part_number,supplier_id,revision DESC
        ) AS chosen
        JOIN companion_service.quote_requests r ON r.request_id=chosen.request_id
        ORDER BY chosen.recorded_at DESC,chosen.request_id DESC,chosen.part_number,chosen.supplier_id
        LIMIT 2501""",
        (sorted(numbers),),
    ).fetchall()
    if len(rows) > 2500:
        reject(400, "bom_analysis_limit")
    # Use the same supplier activity and eligibility checks as quote_detail, batched
    # across the whole comparison. The earlier RFQ schema had no review events.
    activities = (
        quotes.active_events(db, sorted({row["request_id"] for row in rows}))
        if "award_block" in QuoteReply.model_fields and rows
        else None
    )
    index = defaultdict(list)
    for row in rows:
        declined = activities is not None and quotes.declined(activities[row["request_id"]], row)
        index[row["part_number"]].append(row | {"declined": declined})
    return index


def _number(amount):
    plain = format(amount, "f")
    return plain.rstrip("0").rstrip(".") if "." in plain else plain


def _offer(row, stock_unit, quantity, need, day):
    if row["declined"]:
        return None, "The supplier declined this request after replying."
    source = next((line for line in row["lines"] if line["part_number"] == row["part_number"]), None)
    vendor = next((s for s in row["suppliers"] if s["supplier_id"] == row["supplier_id"]), None)
    if not source or not vendor:
        return None, "RFQ identity could not be confirmed."
    if source["stock_unit"].strip().casefold() != stock_unit.strip().casefold():
        return None, "RFQ stock unit differs."
    if Decimal(source["quantity"]) != quantity:
        return None, "RFQ quantity differs. Request a price at this shortage."
    line = RequestedQuoteLine.model_validate_json(json.dumps(source))
    terms = quotes.priced_reply(row, line if "award_block" in QuoteReply.model_fields else line.quantity)
    if getattr(terms, "award_block", None):
        return None, "The reply does not match the requested specification."
    recorded = row["recorded_at"].astimezone(UTC).date()
    if recorded > day:
        return None, "Reply was recorded after the selected date."
    if terms.valid_until is None:
        return None, "Reply has no confirmed validity date."
    if terms.valid_until < day:
        return None, "Reply expired before the selected date."
    with localcontext() as ctx:
        ctx.prec = 60
        count, total = Decimal(terms.order_units), Decimal(terms.quoted_total)
        stock = count * Decimal(terms.units_per_pack)
        extra = stock - quantity
    arrival = None
    if terms.lead_days is not None:
        try:
            arrival = day + timedelta(days=terms.lead_days)
        except OverflowError:
            pass
    return dict(
        request_id=str(row["request_id"]),
        revision=str(row["revision"]),
        supplier_id=row["supplier_id"],
        supplier_name=vendor["name"],
        recorded_date=recorded.isoformat(),
        valid_until=terms.valid_until.isoformat(),
        currency=terms.currency,
        price=terms.price,
        basis=terms.price_basis,
        units_per_pack=terms.units_per_pack,
        minimum_units=terms.minimum_units,
        discount_percent=terms.discount_percent,
        order_units=_number(count),
        stock_quantity=_number(stock),
        extra=_number(extra),
        total=_number(total),
        lead_days=terms.lead_days,
        estimated_date=arrival.isoformat() if arrival else None,
        days_late=(arrival - need).days if arrival and need else None,
    ), None


def estimate_side(position, method, terms, offers, need, day):
    quantity = net_shortage_quantity(position["evidence"]["shortages"])
    if method == "make" or not quantity:
        return dict(quantity=0, offers=[], reasons=[])
    side = dict(quantity=float(quantity), offers=[])
    if method != "buy":
        return side | dict(reasons=["Confirm whether to make or buy this part."])
    if offers is None:
        return side | dict(reasons=["Purchasing access is required to see quotes."])
    if not terms or not terms.stock_unit or terms.unit_conflict:
        return side | dict(reasons=["Check the stock and purchasing units."])
    sizing = purchase_sizing(position, terms, sourcing=method)
    if sizing["status"] in {"review_supply", "review_units"}:
        return side | dict(reasons=["Check current supply and units before pricing this quantity."])
    reasons = set()
    for row in offers:
        price, issue = _offer(row, terms.stock_unit, quantity, need, day)
        if price:
            side["offers"].append(price)
        else:
            reasons.add(issue)
    if not offers:
        reasons.add("No saved supplier reply for this part.")
    return side | dict(reasons=sorted(reasons))

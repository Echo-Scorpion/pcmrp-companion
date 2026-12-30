"""A buyer can change Planning dates for verified supply, never the imported quantities."""

import json
from collections import defaultdict
from decimal import Decimal
from hashlib import sha256

from pydantic import ValidationError

from pcmrp.production_planning import planning_as_of_date
from pcmrp.purchase_supply import purchase_identity

from .policy import _publish_values, _values
from .policy_values import AcceptedArrival, PolicyValues
from .purchase_receipts import balances
from .purchase_review_values import CapacityLine, DatedQuantity, PurchasePlanningReview, PurchaseScenario, ScenarioLine
from .purchase_values import AcceptedSchedule, PurchaseConflict
from .source_check import read_source_check


def accepted_schedule(connection, row, receipts):
    if not row["issued_revision"] or row["status"] == "cancelled":
        return None
    selected = connection.execute(
        """SELECT revision,actor_name,recorded_at,action,evidence FROM companion_service.purchase_revisions
           WHERE order_id=%s AND revision BETWEEN %s AND %s
           AND action IN ('accept_schedule','withdraw_schedule') ORDER BY revision DESC LIMIT 1""",
        (row["order_id"], row["issued_revision"], row["revision"]),
    ).fetchone()
    if not selected or selected["action"] != "accept_schedule":
        return None
    changed = {
        receipt.line_id
        for receipt in receipts
        if receipt.operation in {"receive_po", "correct_receipt"}
        and (not receipt.posted_revision or int(receipt.posted_revision) > selected["revision"])
    }
    return AcceptedSchedule.model_validate_json(
        json.dumps(
            {
                "actor": selected["actor_name"],
                "decision_revision": str(selected["revision"]),
                "proposal_revision": selected["evidence"]["proposal_revision"],
                "confirmation": selected["evidence"]["confirmation"],
                "recorded_at": selected["recorded_at"].isoformat(),
                "review_lines": sorted(map(str, changed)),
            }
        )
    )


def _item_numbers(connection, order):
    # Posting.cs keeps existing item numbers, closes removed items and
    # appends new numbers after the highest *ever* used by this PO.
    rows = connection.execute(
        """SELECT document->'lines' AS lines FROM companion_service.purchase_revisions
           WHERE order_id=%s AND po_number=%s AND revision<=%s AND action IN ('issue_po','amend_po')
           AND evidence->>'status'='verified' ORDER BY revision""",
        (int(order.order_id), order.po_number, int(order.issued_revision)),
    )
    previous = {}
    last = 0
    for row in rows:
        current = {}
        for line in row["lines"]:
            key = line["line_id"]
            if key not in previous:
                last += 1
            current[key] = previous.get(key, f"{last:04d}")
        previous = current
    return previous


def _proposal(order):
    supplier = order.confirmation
    if order.status not in {"open", "partial"} or not order.issued_revision or not supplier or order.split_review_lines:
        raise PurchaseConflict("schedule_review")
    dates = {line.line_id: line.promised_date for line in supplier.lines}
    portions = defaultdict(list)
    for part in supplier.split_promises or ():
        portions[part.line_id].append(DatedQuantity(day=part.promised_date, quantity=part.stock_quantity))
    for line in order.balances:
        day = dates.get(line.line_id, supplier.promised_date)
        if day and line.line_id not in portions and Decimal(line.open_quantity) > 0:
            portions[line.line_id].append(DatedQuantity(day=day, quantity=line.open_quantity))
    if not portions:
        raise PurchaseConflict("schedule_review")
    return portions


def _agreement(order):
    if order.status != "blanket" or not order.agreement or not order.document.delivery_date:
        raise PurchaseConflict("invalid_order_transition")
    units = {line.part_number: line.stock_unit for line in order.document.lines}
    return PurchaseScenario(
        kind="agreement",
        supplier_id=order.document.supplier_id,
        capacities=tuple(
            CapacityLine(
                part_number=row.part_number,
                stock_unit=units[row.part_number],
                issued=row.committed,
                reserved=row.reserved,
                free=row.remaining,
                expires=order.document.delivery_date,
            )
            for row in order.agreement.balances
        ),
    )


def _proposed_balances(order, kind):
    if kind == "cancel":
        if order.status not in {"open", "partial"}:
            raise PurchaseConflict("invalid_order_transition")
        return {}
    if not order.issued_document or order.status not in {"draft", "submitted", "approved"}:
        raise PurchaseConflict("invalid_order_transition")
    if order.document.change == "cancel_po":
        return {}
    if order.document.change != "amend_po":
        raise PurchaseConflict("invalid_order_transition")
    return {row.line_id: row.open_quantity for row in balances(order.document, order.receipts)}


def scenario(connection, order, kind):
    if kind == "agreement":
        return _agreement(order)
    if not order.issued_revision or not order.po_number:
        raise PurchaseConflict("invalid_order_transition")
    original = order.issued_document or order.document
    portions = _proposal(order) if kind == "delivery" else defaultdict(list)
    next_open = _proposed_balances(order, kind) if kind != "delivery" else None
    next_lines = {row.line_id: row for row in order.document.lines}
    numbers = _item_numbers(connection, order)
    open_units = {row.line_id: row.open_quantity for row in order.balances}
    lines = []
    for line in original.lines:
        remaining = next_open.get(line.line_id, "0") if next_open is not None else None
        proposed = next_lines.get(line.line_id)
        if (
            remaining
            and Decimal(remaining)
            and (not proposed or not proposed.expected_date or proposed.stock_unit != line.stock_unit)
        ):
            raise PurchaseConflict("planning_unmatched")
        if not Decimal(open_units[line.line_id]):
            if remaining and Decimal(remaining):
                # There is no imported open item to retime. An empty change
                # requests a manual review bound to the current selection.
                # Do not preview just the other lines or invent a new supply.
                if kind == "change" and order.document.change == "amend_po":
                    return PurchaseScenario(kind=kind, supplier_id=order.document.supplier_id)
                raise PurchaseConflict("planning_unmatched")
            continue
        item = numbers.get(str(line.line_id))
        if not item or not line.expected_date:
            raise PurchaseConflict("planning_unmatched")
        lines.append(
            ScenarioLine(
                line_id=str(line.line_id),
                part_number=line.part_number,
                stock_unit=line.stock_unit,
                purchase_unit=line.purchase_unit,
                supply_id=purchase_identity(order.po_number, item),
                ordered=line.purchase_quantity,
                ordered_stock=line.stock_quantity,
                open_stock=open_units[line.line_id],
                expected=line.expected_date,
                arrivals=tuple(portions[line.line_id]),
                next_open=remaining,
                next_date=proposed.expected_date if proposed and remaining and Decimal(remaining) else None,
            )
        )
    if next_open is not None:
        prior_parts = {line.part_number for line in original.lines}
        for key, remaining in next_open.items():
            if key in open_units:
                continue
            added = next_lines[key]
            if added.part_number in prior_parts or not added.expected_date:
                raise PurchaseConflict("planning_unmatched")
            # New lines exist only inside this hypothetical proposal. Their
            # temporary IDs can never be mistaken for an imported item.
            lines.append(
                ScenarioLine(
                    addition=True,
                    line_id=str(key),
                    part_number=added.part_number,
                    stock_unit=added.stock_unit,
                    purchase_unit=added.purchase_unit,
                    supply_id=f"proposal:{key}",
                    ordered=added.purchase_quantity,
                    ordered_stock=added.stock_quantity,
                    open_stock="0",
                    expected=added.expected_date,
                    arrivals=(),
                    next_open=remaining,
                    next_date=added.expected_date,
                )
            )
    if not lines:
        raise PurchaseConflict("schedule_review" if kind == "delivery" else "planning_unmatched")
    return PurchaseScenario(kind=kind, supplier_id=order.document.supplier_id, lines=tuple(lines))


def check_review_context(review, state):
    if (
        review["generation_id"] != state["active_generation"]
        or str(review["policy_revision"]) != str(state["policy_revision"])
        or review["result"]["business_date"] != planning_as_of_date()
    ):
        raise PurchaseConflict("planning_changed")


def review_result(order, scenario_input, page, state, source_check_file):
    if not page or not page["result"]:
        raise PurchaseConflict("planning_unmatched")
    projection = page["result"]
    if (
        scenario_input.kind == "change"
        and not scenario_input.lines
        and (projection.get("matched") is not False or projection["lines"])
    ):
        raise PurchaseConflict("planning_unmatched")
    if not projection["lines"] and (
        projection.get("matched") is not False or scenario_input.kind not in {"cancel", "change"}
    ):
        raise PurchaseConflict("planning_unmatched")
    check_review_context(page, state)
    observation = read_source_check(
        source_check_file,
        state["instance_id"],
        state["source_instance_id"],
        state["active_generation"],
        str(state["cursor"]),
    )
    approved_input = [
        order.order_id,
        order.revision,
        page["generation_id"],
        page["policy_revision"],
        scenario_input.model_dump(mode="json"),
        projection,
    ]
    token = sha256(json.dumps(approved_input, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return PurchasePlanningReview.model_validate_json(
        json.dumps(
            {
                "kind": scenario_input.kind,
                "generation_id": page["generation_id"],
                "policy_revision": page["policy_revision"],
                "token": token,
                "business_date": projection["business_date"],
                "lines": projection["lines"],
                "matched": projection.get("matched", True),
                "source_current": observation.outcome in {"published", "unchanged"} and not observation.overdue,
            }
        )
    )


def _replace_dates(connection, order_id, arrivals=(), *, line_id=None):
    # The caller already holds the service state lock. Publish the timing input
    # and the matching journal decision in the very same transaction.
    state = connection.execute("SELECT policy_revision,cursor FROM companion_service.state WHERE singleton").fetchone()
    previous = _values(connection, state["policy_revision"])
    retained = tuple(
        p
        for p in previous.accepted_arrivals
        if p.order_id != str(order_id) or (line_id is not None and p.line_id != str(line_id))
    )
    combined = retained + tuple(arrivals)
    if combined == previous.accepted_arrivals:
        return
    if {p.supply_id for p in retained} & {p.supply_id for p in arrivals}:
        raise PurchaseConflict("planning_unmatched")
    try:
        updated = PolicyValues.model_validate(dict(previous) | {"accepted_arrivals": combined})
    except ValidationError as error:
        raise PurchaseConflict("schedule_review") from error
    _publish_values(connection, updated, state["policy_revision"] + 1, state["cursor"] + 1)


def decide(connection, order, command, comparison):
    if order.status not in {"open", "partial"}:
        raise PurchaseConflict("invalid_order_transition")
    if command.action == "withdraw_schedule":
        if not order.accepted_schedule:
            raise PurchaseConflict("schedule_review")
        _replace_dates(connection, order.order_id)
        return {"withdrawn": order.accepted_schedule.decision_revision}
    if not comparison:
        raise PurchaseConflict("planning_changed")
    proposal, review, basis = comparison
    if not review.source_current:
        raise PurchaseConflict("source_unverified")
    if (
        order.accepted_schedule
        and order.accepted_schedule.proposal_revision == order.proposal_revision
        and not order.accepted_schedule.review_lines
    ):
        raise PurchaseConflict("unchanged_confirmation")
    arrivals = tuple(
        AcceptedArrival(
            order_id=order.order_id,
            line_id=line.line_id,
            supply_id=line.supply_id,
            part_number=line.part_number,
            basis=basis[line.supply_id],
            day=portion.day.isoformat(),
            quantity=portion.quantity,
        )
        for line in proposal.lines
        for portion in line.arrivals
    )
    _replace_dates(connection, order.order_id, arrivals)
    return {
        "proposal_revision": order.proposal_revision,
        "confirmation": order.confirmation.model_dump(mode="json"),
        "planning_review": review.model_dump(mode="json"),
    }


def retire_dates(connection, prior, intent):
    operation = intent["operation"]
    if operation not in {"receive_po", "correct_receipt", "amend_po", "cancel_po"}:
        return
    if connection.execute(
        """SELECT 1 FROM companion_service.purchase_revisions
           WHERE order_id=%s AND revision>=%s AND action='accept_schedule' LIMIT 1""",
        (prior["order_id"], prior["issued_revision"]),
    ).fetchone():
        _replace_dates(connection, prior["order_id"], line_id=(intent.get("receipt") or {}).get("line_id"))

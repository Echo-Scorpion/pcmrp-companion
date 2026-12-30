"""Project lot authorizations and retain manual follow-up without dispatching a writer."""

from collections import defaultdict
from datetime import date
from decimal import Decimal
from itertools import pairwise

from .purchase_values import PurchaseConflict
from .receipt_review_values import (
    COUNT_HISTORY_LIMIT,
    INSPECTION_AREAS,
    CountHistory,
    LotBalance,
    OtherPurchaseMovement,
)


def _remaining(lot):
    return Decimal(lot.release_quantity) + Decimal(lot.return_quantity) + Decimal(lot.undecided_quantity)


def _project_hold(hold, decisions, movements):
    if not decisions:
        return hold
    # A count correction invalidates the previous physical sample. Keep the
    # original decisions in history but require inspection of the new count.
    latest_count = max((int(e.posted_revision) for e in movements if e.operation == "correct_receipt"), default=0)
    current = {item.review.lot.casefold(): item for item in decisions if int(item.revision) > latest_count}
    spent = defaultdict(Decimal)
    for event in movements:
        if event.inspection_revision:
            spent[event.inspection_revision, event.operation] += Decimal(event.stock_quantity)
    lots = []
    for item in current.values():
        review = item.review
        release = Decimal(review.release_quantity) - spent[item.revision, "accept_receipt"]
        rejected = Decimal(review.return_quantity) - spent[item.revision, "reject_receipt"]
        lots.append(
            LotBalance(
                revision=item.revision,
                lot=review.lot,
                release_quantity=format(release, "f"),
                return_quantity=format(rejected, "f"),
                undecided_quantity=review.undecided_quantity,
            )
        )
    return hold.model_copy(update={"inspection_required": True, "lots": tuple(lots)})


def inspection_balances(balances, events, reviews):
    """Use verified movements only. A sample by itself cannot release an entire lot."""
    decisions = defaultdict(list)
    for item in reviews:
        if item.review.kind == "inspection":
            decisions[item.review.receiver_number].append(item)
    if not decisions:
        return balances
    movements = defaultdict(list)
    for event in events:
        movements[event.receiver_number].append(event)
    return tuple(
        line.model_copy(
            update={
                "holds": tuple(
                    _project_hold(hold, decisions[hold.receiver_number], movements[hold.receiver_number])
                    for hold in line.holds
                )
            }
        )
        for line in balances
    )


def check_lot_movement(source, command):
    if not source.inspection_required and not command.inspection_revision:
        return
    lot = next((item for item in source.lots if item.revision == command.inspection_revision), None)
    if not lot:
        raise PurchaseConflict("inspection_decision")
    allowed = lot.release_quantity if command.action == "accept_receipt" else lot.return_quantity
    if Decimal(command.receipt.stock_quantity) > Decimal(allowed):
        raise PurchaseConflict("inspection_decision")


def _check_lot(order, source, review):
    balance = next(item for item in order.balances if item.line_id == source.line_id)
    hold = next((item for item in balance.holds if item.receiver_number == review.receiver_number), None)
    if not hold or order.status != "partial":
        raise PurchaseConflict("invalid_inspection")
    current = next((lot for lot in hold.lots if lot.lot.casefold() == review.lot.casefold()), None)
    available = Decimal(hold.quantity) - sum(_remaining(lot) for lot in hold.lots)
    quantities = (review.sample_quantity, review.release_quantity, review.return_quantity, review.undecided_quantity)
    total = Decimal(review.lot_quantity)
    if (
        any(Decimal(value) * 1000 % 1 for value in quantities)
        or Decimal(review.sample_quantity) > total
        or _remaining(review) != total
        or (current and total != _remaining(current))
        or (not current and total > available)
    ):
        raise PurchaseConflict("inspection_decision")


def _check_pickup(previous, debit, review):
    picked_up = sum(Decimal(item.stock_quantity) for item in previous)
    count = Decimal(review.stock_quantity)
    if (
        count * 1000 % 1
        or picked_up + count > Decimal(debit.stock_quantity)
        or not debit.received_date <= review.picked_up_on <= date.today()
        or review.reference.casefold() in {item.reference.casefold() for item in previous}
        or review.reference.casefold() in {debit.debit_number.casefold(), debit.receiver_number.casefold()}
    ):
        raise PurchaseConflict("invalid_pickup")


def _other_movement(arrival, row):
    operation = row["operation"]
    debit = row["debit_number"] if operation == "reject_receipt" else None
    if operation == "receive_po":
        if row["area"] not in {"Hold", "Stores"}:
            raise ValueError
    elif INSPECTION_AREAS.get(operation) != row["area"] or (operation == "reject_receipt" and not debit):
        raise ValueError
    received = date.fromisoformat(row["received_date"])
    confidence = "later_posting"
    if row["stock_unit"] != arrival.terms.stock_unit:
        confidence = "check_unit"
    elif (
        row["recorded_at"] <= arrival.recorded_at
        or received < arrival.received_date
        or row["receiver_number"] == arrival.receiver_number
        or (
            operation in {"receive_po", "reject_receipt"}
            and (debit or row["receiver_number"]) <= arrival.receiver_number
        )
    ):
        confidence = "check_sequence"
    # Explicit allowlist. Never copy another order's document, supplier, pricing,
    # people, packing slip or notes into this Receiver's permanent evidence.
    return OtherPurchaseMovement(
        order_id=row["order_id"],
        po_number=row["po_number"],
        posted_revision=row["posted_revision"],
        receiver_number=row["receiver_number"],
        operation=operation,
        area=row["area"],
        debit_number=debit,
        stock_quantity=row["stock_quantity"],
        stock_unit=row["stock_unit"],
        received_date=received,
        confidence=confidence,
    )


def count_history(order, arrival, rows):
    """Retain only the verified same-part movements visible when the referral is saved."""
    limited = len(rows) > COUNT_HISTORY_LIMIT
    movements = []
    for row in rows[:COUNT_HISTORY_LIMIT]:
        if (
            row["status"] != "verified"
            or row["order_id"] == order.order_id
            or row["part_number"] != arrival.terms.part_number
        ):
            continue
        try:
            movements.append(_other_movement(arrival, row))
        except (TypeError, ValueError):
            limited = True
    return CountHistory(movements=tuple(movements), limited=limited)


def _count_case(order, arrival, events, review):
    recorded = Decimal(arrival.stock_quantity) - sum(
        Decimal(event.stock_quantity) for event in events if event.operation == "correct_receipt"
    )
    if Decimal(review.counted_quantity) == recorded or Decimal(review.counted_quantity) * 1000 % 1:
        raise PurchaseConflict("invalid_correction")
    return {
        "recorded_quantity": format(recorded, "f"),
        # Include later arrivals of the same part on this PO as well as
        # releases, returns and corrections on the selected Receiver.
        "related_revisions": [
            event.posted_revision
            for event in order.receipts
            if event.line_id == arrival.line_id and int(event.posted_revision) > int(arrival.posted_revision)
        ],
    }


def _check_boxes(order, events, labels):
    if order.status not in {"open", "partial", "received"}:
        raise PurchaseConflict("invalid_label_set")
    if not labels.recounted and (
        len(events) > 1
        or any(
            item.review.receiver_number == labels.receiver_number
            and item.review.kind in {"inspection", "count_review", "labels"}
            for item in order.receipt_reviews
        )
    ):
        raise PurchaseConflict("label_recount")
    # Check each destination against this Receiver alone. The PO may have
    # other deliveries for the same component. Returns cannot be labeled.
    arrival = events[0]
    eligible = {"Stores": Decimal(0), "Hold": Decimal(0)}
    if arrival.area not in eligible:
        raise PurchaseConflict("invalid_label_set")
    eligible[arrival.area] = Decimal(arrival.stock_quantity)
    for event in events[1:]:
        count = Decimal(event.stock_quantity)
        eligible["Hold"] -= count
        if eligible["Hold"] < 0:
            raise PurchaseConflict("invalid_label_set")
        if event.operation == "accept_receipt":
            eligible["Stores"] += count
        elif event.operation not in {"reject_receipt", "correct_receipt"}:
            raise PurchaseConflict("invalid_label_set")
    planned = defaultdict(Decimal)
    for box in labels.boxes:
        count = Decimal(box.quantity)
        if count * 1000 % 1:
            raise PurchaseConflict("invalid_label_set")
        planned[box.area] += count
    if any(total != eligible[area] for area, total in planned.items()):
        raise PurchaseConflict("invalid_label_set")


def review_evidence(order, review):
    """Bind the review to the numbered, verified event under the order write lock."""
    if (
        not order.po_number
        or order.pending_operation
        or order.status not in {"partial", "received", "open", "cancelled"}
    ):
        raise PurchaseConflict("invalid_receipt_review")
    events = [item for item in order.receipts if item.receiver_number == review.receiver_number]
    source = next((event for event in events if event.posted_revision == review.posted_revision), None)
    debit = review.kind in {"pickup", "assignment"}
    if (
        not source
        or source.operation != ("reject_receipt" if debit else "receive_po")
        or (debit and not source.debit_number)
        or events[0].operation != "receive_po"
        or not events[0].terms
        or events[0].area not in {"Stores", "Hold"}
        or (events[0].area == "Stores" and len(events) != 1)
        or not events[0].posted_revision
        or any(
            item.area != INSPECTION_AREAS.get(item.operation)
            or item.received_date < events[0].received_date
            or not item.posted_revision
            or int(item.posted_revision) <= int(previous.posted_revision)
            for previous, item in pairwise(events)
        )
        or any(item.line_id != source.line_id or item.packing_slip != source.packing_slip for item in events)
    ):
        raise PurchaseConflict("invalid_receipt_review")
    previous = [
        item.review
        for item in order.receipt_reviews
        if item.review.posted_revision == review.posted_revision and item.review.kind == review.kind
    ]
    evidence = {"review": review.model_dump(mode="json")}
    if review.kind == "inspection":
        _check_lot(order, source, review)
    elif review.kind == "count_review":
        evidence.update(_count_case(order, source, events, review))
    elif review.kind == "pickup":
        _check_pickup(previous, source, review)
    elif review.kind == "labels":
        _check_boxes(order, events, review)
    elif not Decimal(source.unanswered_quantity or "0"):
        raise PurchaseConflict("credit_resolved")
    if previous and previous[-1] == review and review.kind not in {"inspection", "labels"}:
        raise PurchaseConflict("invalid_receipt_review")
    return evidence

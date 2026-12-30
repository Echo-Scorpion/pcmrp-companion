"""Signed Receiver evidence uses synthetic posted history and never dispatches another receipt."""

from datetime import date
from uuid import uuid4

import pytest

from book_builder.service.purchase_delivery import for_practice
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_purchase_replacements import issue  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def _post(send, order, action, **fields):
    status, reply = send("command", _at(order, action=action, **fields))
    assert status == 200, reply
    return reply["order"]


def _arrival(order, count, *, area="Hold", slip="TEST-10", line=0):
    return {
        "packing_slip": slip,
        "line_id": order["document"]["lines"][line]["line_id"],
        "stock_quantity": count,
        "area": area,
        "received_date": date.today().isoformat(),
    }


def test_count_referral_keeps_the_other_po_blocker_without_unrelated_lines_or_later_events(
    queue,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
):
    # The repeat has two parts. Only a verified receipt for the first part belongs in this case.
    result = delivery.result
    delivery.result = lambda intent, state: (
        result(intent, state) | {"po_number": f"{2000 + int(intent['order_id']):06}"}
    )
    issued = _post(orders, queue, "approve_issue")
    draft = orders("save", selection | {"copy_of": issued["order_id"]})[1]["order"]
    second = _post(orders, _post(orders, draft, "submit"), "approve_issue")
    held = _post(orders, issued, "receive_po", receipt=_arrival(issued, "6"))
    arrival = held["receipts"][0]
    second = _post(orders, second, "receive_po", receipt=_arrival(second, "6", area="Stores", slip="UNRELATED", line=1))
    unchanged = orders("detail", {"order_id": held["order_id"]})[1]["order"]
    assert "correction_block" not in unchanged["balances"][0]["holds"][0]
    second = _post(orders, second, "receive_po", receipt=_arrival(second, "6", area="Stores", slip="OTHER-SLIP"))
    blocking = second["receipts"][-1]
    before = orders("detail", {"order_id": held["order_id"]})[1]["order"]
    assert before["balances"][0]["holds"][0]["correction_block"] == "later_receipt"
    count = dict(
        kind="count_review",
        counted_quantity="3",
        reason="Correction blocked by later receipt",
        receiver_number=arrival["receiver_number"],
        posted_revision=arrival["posted_revision"],
    )
    action = _at(before, action="review_receipt", receipt_review=count)
    start = len(delivery.applied)
    key = str(uuid4())
    saved = orders("command", action, key=key)[1]["order"]
    assert orders("command", action, key=key)[1]["order"] == saved
    assert len(delivery.applied) == start and saved["balances"] == before["balances"]
    referral = saved["receipt_reviews"][-1]
    assert not referral.get("related_revisions") and referral["recorded_quantity"] == "6"
    assert referral["other_orders"] == {
        "limited": False,
        "movements": [
            {
                "order_id": second["order_id"],
                "po_number": second["po_number"],
                "receiver_number": blocking["receiver_number"],
                "posted_revision": blocking["posted_revision"],
                "received_date": blocking["received_date"],
                "operation": "receive_po",
                "area": "Stores",
                "stock_quantity": "6",
                "stock_unit": blocking["terms"]["stock_unit"],
                "confidence": "later_posting",
            }
        ],
    }
    _post(orders, second, "receive_po", receipt=_arrival(second, "6", area="Stores", slip="LATER"))
    assert orders("detail", {"order_id": saved["order_id"]})[1]["order"]["receipt_reviews"] == [referral]
    assert orders("detail", {"order_id": saved["order_id"], "revision": saved["revision"]})[1]["order"] == saved
    assert not orders("detail", {"order_id": held["order_id"], "revision": held["revision"]})[1]["order"].get(
        "receipt_reviews"
    )
    assert orders("command", action, key=key)[1]["order"]["receipt_reviews"] == [referral]


def test_slip_count_survives_missed_reply_without_changing_stock_freight_or_writer_input(
    orders,  # noqa: F811
    queue,  # noqa: F811
    delivery,  # noqa: F811
):
    issued = _post(orders, queue, "approve_issue")
    assert issued["balances"][0]["open_quantity"] == "12"
    command = _at(issued, action="receive_po", receipt=_arrival(issued, "9"), slip_quantity="10")
    delivery.outcome = "timeout"
    key = str(uuid4())
    uncertain = orders("command", command, key=key)[1]["order"]
    assert uncertain["status"] == "uncertain" and not uncertain["receipts"]
    assert orders("command", command | {"slip_quantity": "11"}, key=key) == (409, {"error": "changed_command"})
    verified = _post(orders, uncertain, "verify")
    assert len(delivery.applied) == 2 and delivery.checked == delivery.applied[1:]
    assert "slip_quantity" not in delivery.checked[0] and "slip_quantity" not in delivery.checked[0]["receipt"]
    assert verified["receipts"][0]["slip_quantity"] == "10"
    assert verified["balances"][0]["held_quantity"] == "9"
    assert verified["balances"][0]["open_quantity"] == "3"
    assert verified["balances"][0]["rejected_quantity"] == "0"
    detail = {"order_id": issued["order_id"], "receipt_command_id": key}
    receipt = orders("detail", detail)[1]["order"]["receipts"][0]
    assert receipt["slip_quantity"] == "10" and receipt["command_id"] == key
    assert orders("command", command, key=key)[1]["order"] == verified
    assert len(delivery.applied) == 2


def test_inspection_count_case_and_pickup_are_independent_history_with_no_stock_dispatch(
    orders,  # noqa: F811
    issue,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
    operations,  # noqa: F811
):
    issued = issue("20", "2", "QUOTE-A")
    slip = _arrival(issued, "20")
    held = _post(orders, issued, "receive_po", receipt=slip)
    arrival = held["receipts"][0]
    identity = {"receiver_number": arrival["receiver_number"], "posted_revision": arrival["posted_revision"]}
    decision = identity | {
        "kind": "inspection",
        "lot": "LOT-1",
        "plan": "QC-12",
        "authorized": True,
        "lot_quantity": "20",
        "sample_quantity": "5",
        "result": "Two defective",
        "release_quantity": "12",
        "return_quantity": "2",
        "undecided_quantity": "6",
    }
    command = _at(held, action="review_receipt", receipt_review=decision)
    _, save, _ = users
    assert save(purchasing=True, receive_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", command, sid=OTHER)
    key = str(uuid4())
    reviewed = orders("command", command, key=key)[1]["order"]
    assert reviewed["balances"][0]["held_quantity"] == "20"
    assert reviewed["balances"][0]["usable_quantity"] == "0"
    assert reviewed["receipt_reviews"][0]["review"] == decision
    assert orders("command", command, key=key)[1]["order"] == reviewed
    assert orders("command", command) == (409, {"error": "stale_order"})
    move = slip | {"receiver_number": arrival["receiver_number"], "area": "Stores", "stock_quantity": "13"}
    assert orders(
        "command", _at(reviewed, action="accept_receipt", receipt=move, inspection_revision=reviewed["revision"])
    ) == (409, {"error": "inspection_decision"})
    assert len(delivery.applied) == 2
    accepted = _post(
        orders,
        reviewed,
        "accept_receipt",
        receipt=move | {"stock_quantity": "12"},
        inspection_revision=reviewed["revision"],
    )
    assert accepted["receipts"][-1]["inspection_revision"] == reviewed["revision"]
    assert accepted["balances"][0]["holds"][0]["lots"][0]["release_quantity"] == "0"
    returned = _post(
        orders,
        accepted,
        "reject_receipt",
        reason="Finish",
        inspection_revision=reviewed["revision"],
        receipt=move | {"stock_quantity": "2", "area": "Return"},
    )
    assert "inspection_revision" not in delivery.applied[-1]
    assert returned["balances"][0]["held_quantity"] == "6"
    assert returned["balances"][0]["usable_quantity"] == "12"
    assert returned["balances"][0]["open_quantity"] == "0"
    assert len(delivery.applied) == 4
    operations.purchases.delivery = for_practice(None)
    referral = identity | {"kind": "count_review", "counted_quantity": "19", "reason": "Moved after count"}
    referred = _post(orders, returned, "review_receipt", receipt_review=referral)
    assert referred["receipt_reviews"][-1]["related_revisions"] == [accepted["revision"], returned["revision"]]
    pickup = identity | {
        "kind": "pickup",
        "posted_revision": returned["revision"],
        "carrier": "Test carrier",
        "reference": "PRO-02",
        "stock_quantity": "2",
        "picked_up_on": date.today().isoformat(),
    }
    done = _post(orders, referred, "review_receipt", receipt_review=pickup)
    assert done["receipt_reviews"][-1]["review"] == pickup
    assert done["balances"] == returned["balances"] and done["receipts"] == returned["receipts"]
    assert not done["receipts"][-1].get("credit")
    assert len(delivery.applied) == 4
    assert orders("detail", {"order_id": done["order_id"]})[1]["order"] == done
    earlier = {"order_id": done["order_id"], "revision": reviewed["revision"]}
    assert orders("detail", earlier)[1]["order"]["receipt_reviews"] == reviewed["receipt_reviews"]
    labels = identity | {
        "kind": "labels",
        "recounted": False,
        "boxes": [{"area": "Stores", "quantity": "12"}, {"area": "Hold", "quantity": "6"}],
    }
    assert orders("command", _at(done, action="review_receipt", receipt_review=labels)) == (
        409,
        {"error": "label_recount"},
    )
    labels["recounted"] = True
    labeled = _post(orders, done, "review_receipt", receipt_review=labels)
    assert labeled["balances"] == done["balances"] and labeled["receipts"] == done["receipts"]
    assert labeled["receipt_reviews"][-1]["review"] == labels
    assert orders("detail", {"order_id": labeled["order_id"]})[1]["order"] == labeled
    assert len(delivery.applied) == 4

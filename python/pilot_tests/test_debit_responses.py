"""Partial credits, promises and physical delivery links share one serialized order journal."""

from datetime import date
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_purchase_replacements import AGREEMENT, _link, issue  # noqa: F401
from pilot_tests.test_receipt_reviews import _arrival, _post
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def _returned(send, create, count):
    issued = create(count, "2", "QUOTE-A")
    receipt = _arrival(issued, count)
    held = _post(send, issued, "receive_po", receipt=receipt)
    move = receipt | {"receiver_number": held["receipts"][0]["receiver_number"], "area": "Return"}
    return _post(send, held, "reject_receipt", receipt=move, reason="Inspection")


def _resolve(order, count, reply=AGREEMENT):
    return _at(order, action="resolve_credit", debit_number="000911", credit=reply, response_quantity=count)


def test_credit_queue_preserves_assignments_remaining_parts_references_and_original_receipt(
    orders,  # noqa: F811
    issue,  # noqa: F811
    users,  # noqa: F811
    delivery,  # noqa: F811
):
    returned = _returned(orders, issue, "4")
    debit = returned["receipts"][-1]
    owner = dict(
        kind="assignment",
        receiver_number=debit["receiver_number"],
        posted_revision=debit["posted_revision"],
        owner="Fixture buyer",
        due_date="2026-12-24",
    )
    _, save, _ = users
    assert save(purchasing=True, prepare_purchases=False, approve_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", _at(returned, action="review_receipt", receipt_review=owner), sid=OTHER)
    assigned = _post(orders, returned, "review_receipt", receipt_review=owner)
    credit = dict(resolution="credit_received", reference="CN-2")
    with pytest.raises(Forbidden):
        orders("command", _resolve(assigned, "2", credit), sid=OTHER)
    first = orders("command", _resolve(assigned, "2", credit))[1]["order"]
    assert orders("command", _resolve(first, "2", credit))[0] == 409
    assert orders("command", _resolve(first, "3"))[0] == 409
    command = _resolve(first, "1")
    key = str(uuid4())
    partial = orders("command", command, key=key)[1]["order"]
    assert orders("command", command, key=key)[1]["order"] == partial
    assert partial["balances"] == returned["balances"]
    result = partial["receipts"][-1]
    assert result["unanswered_quantity"] == "1" and result["replacement_open_quantity"] == "1"
    assert [row["reference"] for row in result["responses"]] == ["CN-2", "RMA-42"]
    assert result["credit"] is None
    assert orders("command", _at(partial, action="replace", debit_number="000911"))[0] == 409
    page = orders("list", {"queue": "credit", "search": "Fixture buyer & 000911"})[1]["orders"]
    assert page[0]["open_debits"][0] == {
        "owner": owner["owner"],
        "due_date": owner["due_date"],
        "open_quantity": "1",
        "stock_unit": "EA",
        "part_number": "007",
        "debit_number": "000911",
        "receiver_number": debit["receiver_number"],
    }
    assert orders("list", {"queue": "replacements"})[1]["orders"][0]["open_replacements"][0]["open_quantity"] == "1"
    last = orders("command", _resolve(partial, "1", credit | {"reference": "CN-3"}))[1]["order"]
    assert orders("list", {"queue": "credit"})[1]["orders"] == []
    assert last["receipts"][-1]["unanswered_quantity"] == "0"
    assert last["receipts"][-1]["replacement_open_quantity"] == "1"
    assert orders("command", _at(last, action="review_receipt", receipt_review=owner))[0] == 409
    assert orders("detail", {"order_id": first["order_id"], "revision": first["revision"]})[1]["order"] == first
    assert len(delivery.applied) == 3


def _lookup(service, order):
    return {
        "order_id": order["order_id"],
        "replacement_lookup": {
            "debit_number": "000911",
            "expected_context": context(service, sid=OPERATOR.sid),
            "expected_revision": order["revision"],
            "allocation_reference": AGREEMENT["reference"],
        },
    }


def _allocate(order, arrived, count, remaining):
    return _link(order, arrived) | {
        "allocation": {
            "reference": AGREEMENT["reference"],
            "stock_quantity": count,
            "expected_unassigned": remaining,
        }
    }


def test_two_debits_share_five_accepted_units_once_even_if_both_opened_the_same_suggestion(
    orders,  # noqa: F811
    issue,  # noqa: F811
    delivery,  # noqa: F811
    operations,  # noqa: F811
):
    first = orders("command", _resolve(_returned(orders, issue, "2"), "2"))[1]["order"]
    second = orders("command", _resolve(_returned(orders, issue, "3"), "3"))[1]["order"]
    replacement = issue("5", "0", "RMA-42")
    arrived = _post(orders, replacement, "receive_po", receipt=_arrival(replacement, "5", area="Stores"))
    start = len(delivery.applied)
    for order in (first, second):
        choice = orders("detail", _lookup(operations, order))[1]["replacement_matches"]["deliveries"][0]
        assert choice["stock_quantity"] == "5" and choice["accepted_quantity"] == "5"
        assert choice["received_date"] == date.today().isoformat()
    direct = _lookup(operations, first)
    direct["replacement_lookup"]["delivery"] = _link(first, arrived)["replacement_delivery"]
    assert orders("detail", direct)[1]["replacement_matches"]["deliveries"][0]["stock_quantity"] == "5"
    assert orders("command", _allocate(first, arrived, "3", "5"))[0] == 409
    command = _allocate(first, arrived, "2", "5")
    key = str(uuid4())
    linked = orders("command", command, key=key)[1]["order"]
    assert orders("command", command, key=key)[1]["order"] == linked
    assert linked["receipts"][-1]["replacement_open_quantity"] == "0"
    assert orders("command", _allocate(second, arrived, "3", "5"))[0] == 409
    choice = orders("detail", _lookup(operations, second))[1]["replacement_matches"]["deliveries"][0]
    assert choice["stock_quantity"] == "3" and choice["accepted_quantity"] == "5"
    assert choice["allocations"][0]["order_id"] == first["order_id"]
    done = orders("command", _allocate(second, arrived, "3", "3"))[1]["order"]
    assert done["receipts"][-1]["replacement_open_quantity"] == "0"
    assert orders("list", {"queue": "replacements"})[1]["orders"] == []
    for order in (linked, done):
        latest = orders("detail", {"order_id": order["order_id"]})[1]["order"]
        link = latest["receipts"][-1]["replacement_deliveries"][0]
        assert link["accepted_quantity"] == "5"
        assert [part["stock_quantity"] for part in link["allocations"]] == ["2", "3"]
        assert latest["balances"] == order["balances"]
    historical = orders("detail", {"order_id": first["order_id"], "revision": linked["revision"]})[1]["order"]
    assert historical == linked and len(linked["receipts"][-1]["replacement_deliveries"][0]["allocations"]) == 1
    assert len(delivery.applied) == start
    assert orders("detail", {"order_id": arrived["order_id"]})[1]["order"]["balances"] == arrived["balances"]


def test_one_then_three_then_one_uses_all_of_one_receiver_and_preserves_prior_links(
    orders,  # noqa: F811
    issue,  # noqa: F811
    delivery,  # noqa: F811
    operations,  # noqa: F811
):
    first = orders("command", _resolve(_returned(orders, issue, "2"), "2"))[1]["order"]
    second = orders("command", _resolve(_returned(orders, issue, "3"), "3"))[1]["order"]
    replacement = issue("5", "0", "RMA-42")
    arrived = _post(orders, replacement, "receive_po", receipt=_arrival(replacement, "5", area="Stores"))
    start = len(delivery.applied)
    key = str(uuid4())
    one = _allocate(first, arrived, "1", "5")
    partial = orders("command", one, key=key)[1]["order"]
    assert partial["receipts"][-1]["replacement_open_quantity"] == "1"
    assert orders("command", one, key=key)[1]["order"] == partial
    assert orders("command", one) == (409, {"error": "stale_order"})
    assert orders("command", _allocate(first, arrived, "2", "5"), key=key) == (409, {"error": "changed_command"})
    stale = _allocate(partial, arrived, "1", "4")
    other = orders("command", _allocate(second, arrived, "3", "4"))[1]["order"]
    assert other["receipts"][-1]["replacement_open_quantity"] == "0"
    assert orders("command", stale) == (409, {"error": "changed_allocation"})
    (suggestion,) = orders("detail", _lookup(operations, partial))[1]["replacement_matches"]["deliveries"]
    assert suggestion["stock_quantity"] == "1"
    assert suggestion["accepted_quantity"] == "5"
    assert [item["stock_quantity"] for item in suggestion["allocations"]] == ["1", "3"]
    last = _allocate(partial, arrived, "1", "1")
    last_key = str(uuid4())
    closed = orders("command", last, key=last_key)[1]["order"]
    assert orders("command", last, key=last_key)[1]["order"] == closed
    assert orders("command", one, key=key)[1]["order"] == closed
    assert orders("command", last)[0] == 409
    assert orders("command", _allocate(closed, arrived, "1", "1"))[0] == 409
    assert orders("list", {"queue": "replacements"})[1]["orders"] == []
    debit = closed["receipts"][-1]
    assert debit["replacement_open_quantity"] == "0"
    assert [item["allocation_revision"] for item in debit["replacement_deliveries"]] == [
        partial["revision"],
        closed["revision"],
    ]
    for link in debit["replacement_deliveries"]:
        assert [item["stock_quantity"] for item in link["allocations"]] == ["1", "3", "1"]
        assert link["posted_revision"] == arrived["receipts"][0]["posted_revision"]
    historical = orders("detail", {"order_id": partial["order_id"], "revision": partial["revision"]})[1]["order"]
    assert historical == partial
    assert closed["balances"] == first["balances"] and len(delivery.applied) == start

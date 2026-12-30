"""Authenticated buyer and receiver workflows, using only synthetic orders and a fixture writer."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401

AGREEMENT = {"resolution": "replacement_agreement", "reference": "RMA-42"}


@pytest.fixture
def issue(buyer, orders, delivery):  # noqa: F811
    # Exercise separate native PO numbers even when the same supplier ships the same part.
    result = delivery.result

    def numbered(intent, state):
        return result(intent, state) | {"po_number": f"{int(intent['order_id']) + 2000:06}"}

    delivery.result = numbered

    def create(quantity, price, reference):
        request = REQUEST | {"lines": [REQUEST["lines"][0] | {"quantity": quantity}]}
        request_id = buyer("create", request)[1]["request"]["request_id"]
        selected = dict(request_id=request_id, part_number="007")
        offer = TERMS | selected | dict(supplier_id="V1", price=price, reference=reference, valid_until=None)
        assert buyer("reply", offer | {"expected_revision": None})[0] == 200
        proposal = {
            "lines": [selected | {"reply_revision": "1"}],
            "supplier_id": "V1",
            "ship_to": "Stores",
            "terms": "Net 30",
            "delivery_date": "2089-12-31",
        }
        draft = orders("save", proposal)[1]["order"]
        queue = orders("command", _at(draft, action="submit"))[1]["order"]
        return orders("command", _at(queue, action="approve_issue"))[1]["order"]

    return create


def _arrival(order, slip, quantity, area="Stores"):
    receipt = dict(
        line_id=order["document"]["lines"][0]["line_id"],
        packing_slip=slip,
        stock_quantity=quantity,
        received_date=date.today().isoformat(),
        area=area,
    )
    return _at(order, action="receive_po", receipt=receipt)


@pytest.fixture
def returned(orders, issue):  # noqa: F811
    return _return_two(orders, issue("10", "5", "QUOTE-1"))


def _return_two(orders, original, batch=""):  # noqa: F811
    first = orders("command", _arrival(original, "A" + batch, "6"))[1]["order"]
    held = _arrival(first, "B" + batch, "4", "Hold")
    second = orders("command", held)[1]["order"]
    receipt = held["receipt"] | dict(
        receiver_number=second["receipts"][-1]["receiver_number"], stock_quantity="2", area="Stores"
    )
    accepted = orders("command", _at(second, action="accept_receipt", receipt=receipt))[1]["order"]
    reject = _at(accepted, action="reject_receipt", reason="Damage", receipt=receipt | {"area": "Return"})
    return orders("command", reject)[1]["order"]


def _link(source, arrived):
    last = arrived["receipts"][-1]
    proof = dict(
        po_number=arrived["po_number"], receiver_number=last["receiver_number"], packing_slip=last["packing_slip"]
    )
    return _at(source, action="link_replacement", debit_number="000911", replacement_delivery=proof)


def _lookup(operations, order, sid=OPERATOR.sid):  # noqa: F811
    return {
        "order_id": order["order_id"],
        "replacement_lookup": {
            "expected_context": context(operations, sid=sid),
            "expected_revision": order["revision"],
            "debit_number": "000911",
        },
    }


def test_matches_are_opt_in_current_receiver_only_and_rechecked_after_a_competing_link(
    returned,
    issue,
    orders,  # noqa: F811
    operations,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(prepare_purchases=True, approve_purchases=True, receive_purchases=False)[0] == 200
    agreement = _at(returned, action="resolve_credit", debit_number="000911", credit=AGREEMENT)
    confirmed = orders("command", agreement)[1]
    assert "replacement_matches" not in confirmed
    source = confirmed["order"]
    query = _lookup(operations, source)
    other = _lookup(operations, source, OTHER)
    assert "replacement_matches" not in orders("detail", {"order_id": source["order_id"]}, sid=OTHER)[1]
    with pytest.raises(Forbidden):
        orders("detail", other, sid=OTHER)
    with pytest.raises(ContextChanged):
        orders("detail", other)
    with pytest.raises(Rejected):
        orders("detail", query | {"revision": source["revision"]})
    assert orders("detail", query)[1]["replacement_matches"]["deliveries"] == []
    paid = issue("1", "5", "RMA-42")
    assert orders("command", _arrival(paid, "PAID", "1"))[0] == 200
    different = issue("1", "0", "OTHER")
    assert orders("command", _arrival(different, "OTHER", "1"))[0] == 200
    free = issue("7", "0", "RMA-42")
    too_many = orders("command", _arrival(free, "EXCESS", "3"))[1]["order"]
    first = orders("command", _arrival(too_many, "FREE-1", "1"))[1]["order"]
    hold = _arrival(first, "FREE-2", "2", "Hold")
    held = orders("command", hold)[1]["order"]
    before = len(delivery.applied)
    matches = orders("detail", query)[1]["replacement_matches"]
    assert matches == {
        "debit_number": "000911",
        "limited": False,
        "deliveries": [
            _link(source, first)["replacement_delivery"]
            | {"received_date": date.today().isoformat(), "stock_quantity": "1"}
        ],
    }
    assert len(delivery.applied) == before
    release = hold["receipt"] | {"area": "Stores", "receiver_number": held["receipts"][-1]["receiver_number"]}
    released = orders("command", _at(held, action="accept_receipt", receipt=release))[1]["order"]
    assert save(expected=OTHER, revision="1", receive_purchases=True)[0] == 200
    matches = orders("detail", other, sid=OTHER)[1]["replacement_matches"]
    assert [(item["packing_slip"], item["stock_quantity"]) for item in matches["deliveries"]] == [
        ("FREE-2", "2"),
        ("FREE-1", "1"),
    ]
    partial = orders("command", _link(source, first), sid=OTHER)[1]["order"]
    assert orders("detail", query) == (409, {"error": "stale_order"})
    assert orders("command", _link(source, released)) == (409, {"error": "stale_order"})
    assert orders("command", _link(partial, released)) == (409, {"error": "excess_replacement"})
    assert orders("detail", _lookup(operations, partial))[1]["replacement_matches"]["deliveries"] == []
    assert save(expected=OTHER, revision="2", receive_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("detail", _lookup(operations, partial, OTHER), sid=OTHER)
    assert len(delivery.applied) == before + 1


def test_matches_are_bounded_and_another_debit_can_claim_a_suggestion_first(
    returned,
    issue,
    orders,  # noqa: F811
    operations,  # noqa: F811
    delivery,  # noqa: F811
):
    another = _return_two(orders, issue("10", "5", "QUOTE-2"), "2")
    resolve = dict(action="resolve_credit", debit_number="000911", credit=AGREEMENT)
    original = orders("command", _at(returned, **resolve))[1]["order"]
    competing = orders("command", _at(another, **resolve))[1]["order"]
    shipment = issue("6", "0", "RMA-42")
    for number in range(1, 7):
        shipment = orders("command", _arrival(shipment, f"PACK-{number}", "1"))[1]["order"]
    before = len(delivery.applied)
    query = _lookup(operations, original)
    matches = orders("detail", query)[1]["replacement_matches"]
    assert matches["limited"]
    assert [row["packing_slip"] for row in matches["deliveries"]] == ["PACK-6", "PACK-5", "PACK-4", "PACK-3", "PACK-2"]
    assert orders("command", _link(competing, shipment))[0] == 200
    # The original order revision did not change, so the server must check the other order's link.
    assert orders("command", _link(original, shipment)) == (409, {"error": "replacement_already_linked"})
    refreshed = orders("detail", query)[1]["replacement_matches"]
    assert not refreshed["limited"]
    assert [row["packing_slip"] for row in refreshed["deliveries"]] == [
        "PACK-5",
        "PACK-4",
        "PACK-3",
        "PACK-2",
        "PACK-1",
    ]
    assert len(delivery.applied) == before


def test_agreement_stays_open_until_distinct_verified_deliveries_cover_the_return(
    returned,
    issue,
    orders,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(prepare_purchases=False, approve_purchases=False, receive_purchases=True)[0] == 200
    queue = {"queue": "replacements", "search": "RMA-42 & 000911"}
    assert orders("list", queue)[1]["orders"] == []
    assert len(orders("list", {"queue": "credit"})[1]["orders"]) == 1
    agreement = _at(returned, action="resolve_credit", debit_number="000911", credit=AGREEMENT)
    key = str(uuid4())
    confirmed = orders("command", agreement, key=key)[1]["order"]
    assert orders("command", agreement, key=key)[1]["order"] == confirmed
    assert orders("list", {"queue": "credit"})[1]["orders"] == []
    assert confirmed["status"] == "received"
    assert confirmed["balances"] == returned["balances"]
    line = confirmed["balances"][0]
    assert (line["usable_quantity"], line["rejected_quantity"], line["open_quantity"]) == ("8", "2", "0")
    assert confirmed["receipts"][-1]["replacement_open_quantity"] == "2"
    assert len(delivery.applied) == 5
    due = orders("list", queue)[1]["orders"][0]["open_replacements"]
    assert due == [
        dict(
            debit_number="000911",
            receiver_number=returned["receipts"][-1]["receiver_number"],
            reference="RMA-42",
            part_number="007",
            stock_unit="EA",
            open_quantity="2",
        )
    ]
    replacement = issue("2", "0", "RMA-42")
    first = orders("command", _arrival(replacement, "FREE-1", "1"))[1]["order"]
    command = _link(confirmed, first)
    forged = command | {"replacement_delivery": command["replacement_delivery"] | {"packing_slip": "OTHER"}}
    assert orders("command", forged) == (409, {"error": "invalid_replacement_delivery"})
    key = str(uuid4())
    partial = orders("command", command, key=key, sid=OTHER)[1]["order"]
    assert orders("command", command, key=key, sid=OTHER)[1]["order"] == partial
    assert orders("command", command) == (409, {"error": "stale_order"})
    assert orders("command", _link(partial, first)) == (409, {"error": "replacement_already_linked"})
    assert partial["receipts"][-1]["replacement_open_quantity"] == "1"
    assert orders("list", queue)[1]["orders"][0]["open_replacements"][0]["open_quantity"] == "1"
    assert save(expected=OTHER, revision="1", receive_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", command, key=key, sid=OTHER)
    second = orders("command", _arrival(first, "FREE-2", "1"))[1]["order"]
    done = orders("command", _link(partial, second))[1]["order"]
    assert orders("list", {"queue": "replacements"})[1]["orders"] == []
    assert done["balances"] == returned["balances"] and done["issued_revision"] == returned["issued_revision"]
    assert second["balances"][0]["usable_quantity"] == "2"
    debit = done["receipts"][-1]
    assert debit["replacement_open_quantity"] == "0"
    assert [link["packing_slip"] for link in debit["replacement_deliveries"]] == ["FREE-1", "FREE-2"]
    assert orders("detail", {"order_id": partial["order_id"], "revision": partial["revision"]})[1]["order"] == partial
    assert len(delivery.applied) == 8


def test_cancelled_unissued_replacement_can_be_redrafted_by_only_one_buyer(
    returned,
    orders,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(prepare_purchases=True)[0] == 200
    source = {"order_id": returned["order_id"]}
    original_key = str(uuid4())
    replace = _at(returned, action="replace", debit_number="000911")
    draft = orders("command", replace, key=original_key)[1]["order"]
    linked = orders("detail", source)[1]["order"]
    retry = _at(linked, action="redraft_replacement", debit_number="000911")
    assert orders("command", retry) == (409, {"error": "replacement_active"})
    cancelled = orders("command", _at(draft, action="cancel", reason="Wrong pack"))[1]["order"]
    assert orders("command", replace, key=original_key)[1]["order"] == cancelled
    assert orders("detail", source)[1]["order"]["receipts"][-1]["replacement_draft_cancelled"]
    with ThreadPoolExecutor(1) as worker:
        competitor = worker.submit(orders, "command", retry, sid=OTHER)
        results = [orders("command", retry), competitor.result()]
    assert sorted(code for code, _ in results) == [200, 409]
    assert (409, {"error": "stale_order"}) in results
    fresh = next(result["order"] for code, result in results if code == 200)
    assert fresh["order_id"] != draft["order_id"] and fresh["status"] == "draft"
    latest = orders("detail", source)[1]["order"]
    assert latest["receipts"][-1]["replacement_order_id"] == fresh["order_id"]
    assert latest["receipts"][-1]["prior_replacement_order_ids"] == [draft["order_id"]]
    assert orders("detail", source | {"revision": linked["revision"]})[1]["order"] == linked
    assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == cancelled
    assert len(orders("list", {"queue": "credit"})[1]["orders"]) == 1
    assert len(delivery.applied) == 5


def test_cancelling_a_partly_received_paid_order_does_not_allow_a_second_replacement(
    returned,
    orders,  # noqa: F811
):
    draft = orders("command", _at(returned, action="replace", debit_number="000911"))[1]["order"]
    doc = draft["document"]
    line = doc["lines"][0]
    ready = _at(
        draft,
        supplier_id=doc["supplier_id"],
        ship_to=doc["ship_to"],
        terms=doc["terms"],
        delivery_date="2089-12-31",
        lines=[dict(part_number="007", request_id=line["request_id"], reply_revision="1", purchase_quantity="2")],
    )
    saved = orders("save", ready)[1]["order"]
    queue = orders("command", _at(saved, action="submit"))[1]["order"]
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    partial = orders("command", _arrival(issued, "PAID", "1"))[1]["order"]
    request = _at(partial, action="request_cancel", reason="Close the remaining balance")
    cancelling = orders("command", request)[1]["order"]
    assert orders("command", _at(cancelling, action="approve_issue"))[1]["order"]["status"] == "cancelled"
    source = orders("detail", {"order_id": returned["order_id"]})[1]["order"]
    assert not source["receipts"][-1].get("replacement_draft_cancelled")
    redraft = _at(source, action="redraft_replacement", debit_number="000911")
    agreement = _at(source, action="resolve_credit", debit_number="000911", credit=AGREEMENT)
    for command in (redraft, agreement):
        assert orders("command", command) == (409, {"error": "replacement_active"})
    assert len(orders("list", {"queue": "credit"})[1]["orders"]) == 1

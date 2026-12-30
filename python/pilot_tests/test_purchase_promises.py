"""A supplier promise is evidence about one issued version, never a pc/MRP order amendment."""

from datetime import date, timedelta
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def confirmation(order):
    return {
        "reference": "AC-002",
        "acknowledged_on": date.today().isoformat(),
        "promised_date": "2090-01-03",
        "tracking": "Truck 5",
        "lines": [{"line_id": order["document"]["lines"][0]["line_id"], "promised_date": "2089-12-25"}],
    }


def test_follow_up_and_updated_promise_preserve_the_issued_schedule_and_receiver_evidence(
    orders,  # noqa: F811
    queue,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
    selection,  # noqa: F811
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    missing = {"queue": "receiving", "awaiting_confirmation": True}
    assert [item["po_number"] for item in orders("list", missing)[1]["orders"]] == ["002071"]
    ack = confirmation(issued)
    command = _at(issued, action="acknowledge", confirmation=ack)
    _, save, _ = users
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", command, sid=OTHER)
    key = str(uuid4())
    recorded = orders("command", command, key=key)[1]["order"]
    assert orders("command", command, key=key)[1]["order"] == recorded
    assert orders("command", command) == (409, {"error": "stale_order"})
    assert recorded["document"] == issued["document"]
    assert recorded["status"] == "open" and recorded["confirmation"] == ack
    assert recorded["history"][0]["action"] == "acknowledge"
    assert recorded["history"][0]["actor"] and recorded["history"][0]["confirmation"] == ack
    assert orders("list", missing)[1]["orders"] == []
    assert orders("list", {"search": "AC-002 & Truck 5"})[1]["orders"][0]["confirmation"] == ack
    assert len(delivery.applied) == 1
    slip = {
        "line_id": ack["lines"][0]["line_id"],
        "stock_quantity": "1",
        "packing_slip": "PACK-1",
        "received_date": date.today().isoformat(),
    }
    # The approved order uses boxes of six. One each cannot be posted as a
    # three-decimal purchase quantity. The refused entry must preserve the promise.
    assert recorded["document"]["lines"][0]["units_per_purchase"] == "6"
    assert orders("command", _at(recorded, action="receive_po", receipt=slip)) == (
        409,
        {"error": "invalid_receipt_unit"},
    )
    assert len(delivery.applied) == 1
    assert orders("detail", {"order_id": recorded["order_id"]})[1]["order"] == recorded
    half_box = slip | {"stock_quantity": "3"}
    partial = orders("command", _at(recorded, action="receive_po", receipt=half_box))[1]["order"]
    assert partial["confirmation"] == ack and partial["status"] == "partial"
    new = ack | {"promised_date": "2090-01-04", "reference": "AC-003", "tracking": "Truck 7"}
    updated = orders("command", _at(partial, action="acknowledge", confirmation=new))[1]["order"]
    assert updated["confirmation"] == new and updated["receipts"] == partial["receipts"]
    assert orders("list", {"search": "AC-002"})[1]["orders"] == []
    assert (
        orders("detail", {"order_id": recorded["order_id"], "revision": recorded["revision"]})[1]["order"] == recorded
    )
    change = orders("command", _at(updated, action="revise", reason="Move the requested dates"))[1]["order"]
    first, second = selection["lines"]
    modified = orders(
        "save", selection | _at(change, delivery_date="2089-12-01", lines=[first | {"purchase_quantity": "3"}, second])
    )[1]["order"]
    proposed = orders("command", _at(modified, action="submit"))[1]["order"]
    assert proposed["issued_document"] == issued["document"]
    assert proposed["confirmation"] == new
    assert proposed["balances"] == partial["balances"]
    assert proposed["document"]["delivery_date"] == "2089-12-01"
    amended = orders("command", _at(proposed, action="approve_issue"))[1]["order"]
    assert amended["status"] == "partial" and amended["confirmation"] is None and amended["issued_document"] is None
    assert amended["balances"][0]["open_quantity"] == "15"
    assert len(orders("list", missing)[1]["orders"]) == 1
    assert len(delivery.applied) == 3 and delivery.applied[-1]["operation"] == "amend_po"


def test_supplier_confirmation_requires_an_issued_order_real_lines_and_consistent_dates(
    queue,  # noqa: F811
    delivery,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
):
    ack = confirmation(queue)
    assert orders("command", _at(queue, action="acknowledge", confirmation=ack)) == (
        409,
        {"error": "invalid_order_transition"},
    )
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    bad = [
        {"acknowledged_on": tomorrow},
        {"promised_date": yesterday},
        {"lines": [ack["lines"][0] | {"line_id": str(uuid4())}]},
        {"lines": [ack["lines"][0] | {"promised_date": yesterday}]},
        {"lines": ack["lines"] * 2},
    ]
    for update in bad:
        assert orders("command", _at(issued, action="acknowledge", confirmation=ack | update)) == (
            409,
            {"error": "invalid_confirmation"},
        )
    simple = {"reference": "Email from supplier", "acknowledged_on": date.today().isoformat()}
    confirmed = orders("command", _at(issued, action="acknowledge", confirmation=simple))[1]["order"]
    assert confirmed["confirmation"]["promised_date"] is None
    revision = orders("command", _at(confirmed, action="revise", reason="Change destination"))[1]["order"]
    assert orders("save", selection | _at(revision, blanket=True, related_document="BAD-CONTRACT")) == (
        409,
        {"error": "outside_blanket"},
    )
    assert len(delivery.applied) == 1

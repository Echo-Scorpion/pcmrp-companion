"""Exercise purchase agreement capacity through the normal signed buyer and receiver routes."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from uuid import uuid4

import pytest

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401


def _result(response):
    assert response[0] == 200, response
    return response[1]["order"]


@pytest.fixture
def agreement(orders, selection, delivery):  # noqa: F811
    first = selection["lines"][0] | {"purchase_quantity": "10"}
    saved = _result(orders("save", selection | dict(lines=[first], blanket=True, related_document="B-740")))
    review = _result(orders("command", _at(saved, action="submit")))
    assert orders("command", _at(review, action="approve_issue")) == (409, {"error": "invalid_order_transition"})
    opened = _result(orders("command", _at(review, action="approve")))
    assert opened["status"] == "blanket" and opened["po_number"] is None
    assert not delivery.applied
    assert orders("list", {"queue": "blankets"})[1]["orders"][0]["blanket"] is True
    return opened


def _release(agreement, source, count):
    line = source["lines"][0] | {"purchase_quantity": str(count)}
    return source | dict(
        lines=[line],
        release_of=agreement["order_id"],
        expected_blanket_revision=agreement["revision"],
        delivery_date="2080-12-31",
    )


def _capacity(send, agreement, reserved, posted, available):
    current = _result(send("detail", {"order_id": agreement["order_id"]}))
    (line,) = current["agreement"]["balances"]
    assert line == dict(part_number="007", committed=str(posted), reserved=str(reserved), remaining=str(available))


def test_same_label_pack_survives_edit_and_blanket_release(buyer, orders, delivery):  # noqa: F811
    request = REQUEST | {"lines": [REQUEST["lines"][0] | dict(stock_unit="PKG", quantity="6")]}
    rid = buyer("create", request)[1]["request"]["request_id"]
    offer = TERMS | dict(
        request_id=rid,
        part_number="007",
        supplier_id="V1",
        expected_revision=None,
        price_basis="pack",
        units_per_pack="2",
        price="5",
        valid_until=None,
    )
    assert buyer("reply", offer)[0] == 200
    orders.catalog["007"].update(stock_unit="PKG", purchase_unit="PKG", stock_per_purchase_unit="2")
    line = dict(request_id=rid, part_number="007", reply_revision="1")
    source = dict(supplier_id="V1", terms="Net 30", ship_to="Main building", delivery_date="2089-12-31", lines=[line])
    blanket = source | dict(blanket=True, related_document="B-100")
    saved = _result(orders("save", blanket))
    (item,) = saved["document"]["lines"]
    assert (item["stock_unit"], item["purchase_unit"], item["stock_quantity"], item["purchase_quantity"]) == (
        "PKG",
        "PKG",
        "6",
        "3",
    )
    edited = _result(orders("save", blanket | _at(saved, lines=[line | dict(purchase_unit="PKG")])))
    review = _result(orders("command", _at(edited, action="submit")))
    opened = _result(orders("command", _at(review, action="approve")))
    release = _result(orders("save", _release(opened, source, 2)))
    review = _result(orders("command", _at(release, action="submit")))
    _result(orders("command", _at(review, action="approve_issue")))
    (issued,) = delivery.applied[0]["lines"]
    assert (issued["purchase_quantity"], issued["stock_quantity"], issued["units_per_purchase"]) == ("2", "4", "2")
    orders.catalog["007"]["stock_per_purchase_unit"] = None
    assert orders("save", source | dict(lines=[line | dict(purchase_unit="PKG")])) == (
        409,
        {"error": "invalid_order_unit"},
    )


def test_two_buyers_cannot_overcommit_a_blanket_or_repeat_a_release_outside_it(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
    agreement,
):
    request = selection["lines"][0]["request_id"]
    revised = TERMS | dict(
        request_id=request, part_number="007", supplier_id="V1", price="999", expected_revision="1", valid_until=None
    )
    assert buyer("reply", revised)[0] == 200
    release = _release(agreement, selection, 6)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: orders("save", release), range(2)))
    assert sorted(x[0] for x in responses) == [200, 409]
    assert (409, {"error": "blanket_limit"}) in responses
    draft = next(_result(r) for r in responses if r[0] == 200)
    assert draft["document"]["lines"][0]["offer"]["price"] == "40.74"
    assert draft["document"]["related_document"] == "B-740"
    _capacity(orders, agreement, 36, 0, 24)
    assert orders("command", _at(agreement, action="close_blanket", reason="Stop")) == (
        409,
        {"error": "pending_releases"},
    )
    review = _result(orders("command", _at(draft, action="submit")))
    issued = _result(orders("command", _at(review, action="approve_issue")))
    _capacity(orders, agreement, 0, 36, 24)
    assert delivery.applied[0]["related_document"] == "B-740"
    assert delivery.applied[0]["lines"][0]["price"] == "40.74"
    assert orders("list", {"release_of": agreement["order_id"]})[1]["orders"][0]["order_id"] == issued["order_id"]
    repeated = selection | dict(copy_of=issued["order_id"], lines=[selection["lines"][0] | dict(reply_revision="2")])
    assert orders("save", repeated) == (409, {"error": "use_blanket_release"})
    reduced = _result(orders("command", _at(issued, action="revise", reason="Move five packs to next month")))
    change = selection | _at(
        reduced, delivery_date="2080-12-31", lines=[selection["lines"][0] | dict(purchase_quantity="1")]
    )
    smaller = _result(orders("save", change))
    _capacity(orders, agreement, 0, 36, 24)
    assert orders("save", _release(agreement, selection, 5)) == (409, {"error": "blanket_limit"})
    change_review = _result(orders("command", _at(smaller, action="submit")))
    _result(orders("command", _at(change_review, action="approve_issue")))
    _capacity(orders, agreement, 0, 6, 54)


def test_cancellation_releases_only_the_unreceived_balance_and_a_closed_blanket_stays_closed(
    orders,  # noqa: F811
    selection,  # noqa: F811
    agreement,
):
    release = _release(agreement, selection, 7)
    assert orders("save", release | dict(delivery_date="2091-01-01")) == (409, {"error": "outside_blanket"})
    assert orders("save", release | dict(terms="Different")) == (409, {"error": "outside_blanket"})
    assert orders("save", release | dict(related_document="B-741")) == (409, {"error": "outside_blanket"})
    key = str(uuid4())
    saved = _result(orders("save", release, key=key))
    assert _result(orders("save", release, key=key)) == saved
    review = _result(orders("command", _at(saved, action="submit")))
    issued = _result(orders("command", _at(review, action="approve_issue")))
    goods = dict(
        line_id=issued["document"]["lines"][0]["line_id"],
        stock_quantity="6",
        packing_slip="R1",
        received_date=date.today().isoformat(),
    )
    partial = _result(orders("command", _at(issued, action="receive_po", receipt=goods)))
    cancel = _result(orders("command", _at(partial, action="request_cancel", reason="No longer needed")))
    _capacity(orders, agreement, 0, 42, 18)
    _result(orders("command", _at(cancel, action="approve_issue")))
    _capacity(orders, agreement, 0, 6, 54)
    closed = _result(orders("command", _at(agreement, action="close_blanket", reason="Complete")))
    assert closed["status"] == "closed_blanket"
    assert orders("save", release) == (409, {"error": "blanket_closed"})
    reopened = _result(orders("command", _at(closed, action="reopen_blanket", reason="Extend outstanding balance")))
    assert orders("save", release) == (409, {"error": "stale_order"})
    final = _result(orders("save", _release(reopened, selection, 9)))
    _capacity(orders, agreement, 54, 6, 0)
    _result(orders("command", _at(final, action="cancel", reason="No demand")))
    _capacity(orders, agreement, 0, 6, 54)


def test_blanket_release_uses_frozen_pricing_and_requires_a_current_seller_at_each_approval(
    agreement,
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
):
    draft = _result(orders("save", _release(agreement, selection, 1)))
    terms = orders.catalog["007"]
    terms["purchase_unit"] = "CT"
    assert orders("command", _at(draft, action="submit")) == (409, {"error": "supplier_units"})
    terms["purchase_unit"] = "BX"
    submitted = _result(orders("command", _at(draft, action="submit")))
    terms["options"][0]["selectable"] = False
    for action in ("approve", "approve_issue"):
        assert orders("command", _at(submitted, action=action)) == (409, {"error": "supplier_unavailable"})
    assert not delivery.applied
    assert _result(orders("detail", {"order_id": draft["order_id"]})) == submitted
    terms["options"][0]["selectable"] = True
    issued = _result(orders("command", _at(submitted, action="approve_issue")))
    assert delivery.applied[0]["lines"][0]["purchase_unit"] == "BX"
    assert issued["status"] == "open"

"""Check saved offers against the configured pc/MRP order limits before approval."""

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import TERMS, buyer  # noqa: F401


def test_only_representable_purchase_and_stock_quantities_reach_the_issue_queue(
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
):
    pack, item = selection["lines"]
    # A valid number of boxes can still overflow the stock quantity.
    too_many = selection | {"lines": [pack | {"purchase_quantity": "2000000"}]}
    by_box = orders("save", too_many)[1]["order"]
    assert by_box["document"]["lines"][0]["stock_quantity"] == "12000000"
    assert orders("command", _at(by_box, action="submit")) == (409, {"error": "invalid_order_quantity"})
    draft = None
    for count in ("1.0001", "10000000", "9999999.999000"):
        command = selection | {"lines": [item | {"purchase_quantity": count}]}
        if draft:
            command.update(_at(draft))
        draft = orders("save", command)[1]["order"]
        assert draft["document"]["lines"][0]["purchase_quantity"] == count
        result = orders("command", _at(draft, action="submit"))
        if count == "9999999.999000":
            assert result[1]["order"]["status"] == "submitted"
        else:
            assert result == (409, {"error": "invalid_order_quantity"})
            assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == draft
    assert not delivery.applied


def test_pack_cost_must_fit_both_before_and_after_discount_without_rounding_the_quote(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,  # noqa: F811
):
    item = selection["lines"][0]
    reply = TERMS | dict(
        supplier_id="V1",
        request_id=item["request_id"],
        part_number="007",
        price_basis="pack",
        units_per_pack="6",
        valid_until=None,
    )
    draft = None
    # The first price cannot be divided by six, even though its discounted
    # value can. The second works before discount only. Both belong on file.
    for revision, (price, discount) in enumerate((("40.75", "10"), ("0.000006", "1"), ("40.74", "10")), 1):
        terms = reply | dict(price=price, discount_percent=discount, expected_revision=str(revision))
        assert buyer("reply", terms)[0] == 200
        command = selection | {"lines": [item | {"reply_revision": str(revision + 1)}]}
        if draft:
            command.update(_at(draft))
        draft = orders("save", command)[1]["order"]
        saved = draft["document"]["lines"][0]
        assert (saved["offer"]["price"], saved["offer"]["discount_percent"]) == (price, discount)
        result = orders("command", _at(draft, action="submit"))
        if price != "40.74":
            assert result == (409, {"error": "invalid_order_unit"})
            assert not delivery.applied
    assert result[1]["order"]["status"] == "submitted"
    issued = orders("command", _at(result[1]["order"], action="approve_issue"))[1]["order"]
    assert issued["status"] == "open"
    assert delivery.applied[0]["lines"][0]["price"] == "40.74"

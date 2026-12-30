"""A receiver is an immutable statement of the terms at physical receipt."""

from datetime import date

import pytest

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import _issue_with_freight, delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import TERMS, buyer  # noqa: F401


@pytest.mark.parametrize("approved_freight", [None, "12.37"], ids=["new-freight-blocked", "freight-unchanged"])
def test_receiver_retains_original_cost_and_purchase_basis_across_an_amendment(
    approved_freight,
    orders,  # noqa: F811
    delivery,  # noqa: F811
    buyer,  # noqa: F811
    selection,  # noqa: F811
):
    def command(order, action, **fields):
        status, reply = orders("command", _at(order, action=action, **fields))
        assert status == 200, reply
        return reply["order"]

    issued = _issue_with_freight(orders, selection, approved_freight)
    assert issued["document"]["freight"] == approved_freight
    line = issued["document"]["lines"][0]
    slip = {
        "line_id": line["line_id"],
        "stock_quantity": "3",
        "packing_slip": "000081",
        "received_date": date.today().isoformat(),
    }
    received = command(issued, "receive_po", receipt=slip)
    change = command(received, "revise", reason="Pricing for remaining stock")
    update = TERMS | {
        "request_id": line["request_id"],
        "part_number": line["part_number"],
        "supplier_id": "V1",
        "price_basis": "pack",
        "units_per_pack": "6",
        "price": "52.95",
        "discount_percent": "10",
        "tax_percent": "5",
        "lot_charge": "0",
        "freight": "12.37",
        "reference": "V-55",
        "expected_revision": "1",
        "valid_until": "2090-01-05",
    }
    assert buyer("reply", update)[0] == 200
    other = update | {
        "part_number": "TUBE",
        "price_basis": "unit",
        "units_per_pack": "1",
        "price": "0.375",
        "discount_percent": "0",
    }
    assert buyer("reply", other)[0] == 200
    selection["lines"][0]["reply_revision"] = "2"
    selection["lines"][1]["reply_revision"] = "2"
    status, saved = orders("save", selection | _at(change, delivery_date="2089-12-01", related_document="000045"))
    if approved_freight is None:
        # A new supplier reply cannot add a fee to an order after the first
        # delivery. Extra freight needs a separate review at receipt.
        assert (status, saved) == (409, {"error": "received_freight"})
        latest = orders("detail", {"order_id": issued["order_id"]})[1]["order"]
        assert latest["revision"] == change["revision"]
        assert latest["receipts"] == received["receipts"]
        assert latest["issued_document"]["freight"] is None
        assert len(delivery.applied) == 2
        return
    assert status == 200, saved
    amended = command(command(saved["order"], "submit"), "approve_issue")
    assert amended["document"]["lines"][0]["offer"]["price"] == "52.95"
    second = command(amended, "receive_po", receipt=slip | {"packing_slip": "000082"})

    latest = orders("detail", {"order_id": issued["order_id"]})[1]["order"]
    original, new = latest["receipts"]
    assert original == received["receipts"][0]
    assert (original["freight_charged"], new["freight_charged"]) == ("12.37", "0.00")
    assert original["posted_revision"] == received["revision"]
    assert new["posted_revision"] == second["revision"]
    assert original["terms"] == {
        "issued_revision": issued["revision"],
        "supplier_id": "V1",
        "supplier_name": "Supply",
        "part_number": "007",
        "description": line["description"],
        "stock_unit": line["stock_unit"],
        "purchase_unit": line["purchase_unit"],
        "units_per_purchase": "6",
        "price": "40.74",
        "currency": "USD",
        "price_basis": "pack",
        "reference": "V-54",
        "expected_date": line["expected_date"],
        "discount_percent": None,
        "tax_percent": None,
        "order_at_receipt": {
            "total": issued["document"]["total"],
            "related_document": None,
            "freight": "12.37",
            "lot_charge": None,
            "tax": None,
            "delivered_total": None,
            "freight_override": "12.37",
            "freight_review": issued["document"].get("freight_review"),
        },
    }
    assert new["terms"] == original["terms"] | {
        "issued_revision": amended["revision"],
        "price": "52.95",
        "reference": "V-55",
        "expected_date": "2089-12-01",
        "discount_percent": "10",
        "tax_percent": "5",
        "order_at_receipt": {
            "total": amended["document"]["total"],
            "related_document": "000045",
            "freight": "12.37",
            "lot_charge": "0",
            "tax": amended["document"]["tax"],
            "delivered_total": amended["document"]["delivered_total"],
            "freight_override": None,
            "freight_review": False,
        },
    }
    assert new["terms"]["order_at_receipt"]["delivered_total"]
    assert latest["balances"][0]["open_quantity"] == "6"

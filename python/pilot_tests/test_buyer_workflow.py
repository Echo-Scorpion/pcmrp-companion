"""Follow a synthetic shortage through competing bids, approval and confirmation."""

from decimal import Decimal
from uuid import uuid4

from book_builder.service.part_types import TypePatch, UpdatePartType
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_purchase_promises import confirmation
from pilot_tests.test_quote_competition import VENDOR, draft, reply
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, buyer  # noqa: F401


def test_buy_seven_each_instead_of_a_lower_priced_box_and_follow_up_on_the_issued_version(
    buyer,  # noqa: F811
    delivery,  # noqa: F811
    operations,  # noqa: F811
    orders,  # noqa: F811
    users,  # noqa: F811
):
    # Buy the test component instead of making it. Its open supply is already
    # counted by the planner and must not be subtracted from the RFQ again.
    setting = UpdatePartType(
        command_id=uuid4(), expected_revision=1, name="CNC Plasma", changes=TypePatch(sourcing="buy")
    )
    assert operations.inventory.policy.update_type(ADMIN, setting).status == "applied"
    query = {"search": "COMP", "include_purchase_sizing": True, "include_demand_breakdown": True}
    plan = users[0]("/inventory/query", OPERATOR.sid, body=query)[1]
    (part,) = plan["result"]["items"]
    assert (part["to_make"], part["open_purchase_supply"]) == (7, 5)
    suppliers = [REQUEST["suppliers"][0], VENDOR]
    tier = {"minimum_purchase": "5", "minimum_stock": "5", "price_per_stock_unit": "4.60"}
    orders.catalog["COMP"] = {
        "status": "available",
        "stock_unit": "EA",
        "purchase_unit": "EA",
        "stock_per_purchase_unit": "1",
        "options": [
            VENDOR | {"selectable": True, "vendor_part_number": "BOX-10"},
            suppliers[0] | {"selectable": True, "vendor_part_number": "007-A", "price_breaks": [tier]},
        ],
    }
    line = dict(
        part_number="COMP", description="Bracket", quantity=format(part["to_make"], "g"), stock_unit="EA", from_mrp=True
    )
    request = buyer("create", dict(lines=[line], suppliers=suppliers))[1]["request"]
    number = request["request_id"]
    charges = dict(tax_percent="0", discount_percent="0", lot_charge="0", payment_terms="Net 30")
    reply(buyer, number, "V2", "COMP", price="30", price_basis="pack", units_per_pack="10", freight="8", **charges)
    reply(buyer, number, "V1", "COMP", price="4.50", freight="0", **charges)
    detail = buyer("detail", {"request_id": number})[1]["request"]
    assert {row["supplier_id"]: Decimal(row["delivered_total"]) for row in detail["supplier_totals"]} == {
        "V1": Decimal("31.50"),
        "V2": Decimal("38"),
    }
    award = draft(number, "V1", "COMP")
    saved = orders("save", award)[1]["order"]
    assert orders("save", draft(number, "V2", "COMP")) == (409, {"error": "quote_already_ordered"})
    reopened = orders("detail", {"order_id": saved["order_id"]})[1]["order"]
    (item,) = reopened["document"]["lines"]
    assert item["recommendation"] == request["lines"][0]["recommendation"]
    assert item["recommendation"]["generation_id"] == plan["generation_id"]
    assert (item["requested_quantity"], item["purchase_quantity"], item["stock_quantity"]) == ("7", "7", "7")
    assert item["catalog"]["vendor_part_number"] == "007-A" and item["catalog"]["price_tier"] == tier
    assert item["offer"]["price"] == "4.50" and Decimal(reopened["document"]["delivered_total"]) == Decimal("31.50")
    review = orders("command", _at(reopened, action="submit"))[1]["order"]
    assert review["status"] == "submitted" and not delivery.applied
    issued = orders("command", _at(review, action="approve_issue"), sid=ADMIN.sid)[1]["order"]
    waiting = {"queue": "all", "search": "COMP", "awaiting_confirmation": True}
    assert [row["order_id"] for row in orders("list", waiting)[1]["orders"]] == [issued["order_id"]]
    promise = confirmation(issued)
    confirmed = orders("command", _at(issued, action="acknowledge", confirmation=promise))[1]["order"]
    assert confirmed["document"] == issued["document"] and confirmed["confirmation"] == promise
    assert orders("list", waiting)[1]["orders"] == []
    assert [row["order_id"] for row in orders("list", {"search": promise["reference"]})[1]["orders"]] == [
        issued["order_id"]
    ]
    assert [intent["operation"] for intent in delivery.applied] == ["issue_po"]

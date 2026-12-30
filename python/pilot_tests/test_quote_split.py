"""Exercise manual two-way allocation through signed requests and a synthetic writer."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.quote_split import same_requirement
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_quote_competition import VENDOR, draft, reply
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, buyer  # noqa: F401

LINE = REQUEST["lines"][0] | {"quantity": "10"}
FIRST = {"lines": [LINE], "suppliers": REQUEST["suppliers"][:1]}
SECOND = {"lines": [LINE], "suppliers": [VENDOR]}
CHARGES = {"lot_charge": "0", "tax_percent": "0", "discount_percent": "0", "freight": "17"}


def allocation(first, second):
    return draft(first, "V1") | {
        "freight_override": "3",
        "split_award": {
            "first_quantity": "6",
            "second_quantity": "4",
            "second_supplier_id": "V2",
            "second_request_id": second,
            "second_reply_revision": "1",
            "second_freight": "5",
        },
    }


def test_split_compares_the_actual_build_schedule_and_specification():
    needs = [{"need_by": "2031-05-02", "quantity": "3"}, {"need_by": "2031-06-12", "quantity": "7"}]
    spec = {"document": "BR-007", "revision": "C"}
    line = LINE | {"needs": needs, "specification": spec, "reviewed_for": ["V1"]}
    equivalent = line | {"needs": [needs[1], needs[0] | {"quantity": "3.0"}], "reviewed_for": ["V2"]}
    assert same_requirement(line, equivalent)
    assert not same_requirement(line, equivalent | {"needs": [needs[1]]})
    assert not same_requirement(line, equivalent | {"specification": spec | {"revision": "B"}})
    assert not same_requirement(line, equivalent | {"stock_unit": "FT"})
    assert not same_requirement(line, equivalent | {"quantity": "11"})


def test_split_reprices_each_share_and_replays_one_pair_across_vendor_requests(buyer, orders):  # noqa: F811
    orders.catalog["007"]["options"].append(VENDOR | {"selectable": True})
    first, second = buyer("create-batch", {"requests": [FIRST, SECOND]})[1]["request_ids"]
    reply(buyer, first, "V1", price="12", minimum_units="7", payment_terms="Net 12", **CHARGES)
    reply(buyer, second, "V2", price="21", price_basis="pack", units_per_pack="3", payment_terms="Net 8", **CHARGES)
    key = str(uuid4())
    plan = allocation(first, second) | {"notes": "First seller only"}
    status, saved = orders("save", plan, key=key)
    assert status == 200
    a = saved["order"]
    b = orders("detail", {"order_id": saved["split_order_id"]})[1]["order"]
    assert a["order_id"] != b["order_id"]
    assert a["status"] == b["status"] == "draft" and not a["po_number"] and not b["po_number"]
    ad, bd = a["document"], b["document"]
    assert (ad["supplier_id"], ad["notes"], ad["freight"], ad["delivered_total"]) == (
        "V1",
        "First seller only",
        "3",
        "87",
    )
    assert (bd["supplier_id"], bd["terms"], bd["freight"], bd["delivered_total"]) == ("V2", "Net 8", "5", "47")
    assert "First seller only" not in str(bd) and "Second Supply" not in str(ad)
    al, bl = ad["lines"][0], bd["lines"][0]
    assert (al["purchase_quantity"], al["stock_quantity"], al["split_award"]["stock_share"]) == ("7", "7", "6")
    assert (bl["purchase_quantity"], bl["stock_quantity"], bl["split_award"]["stock_share"]) == ("2", "6", "4")
    assert al["requested_quantity"] == bl["requested_quantity"] == "10"
    assert al["split_award"]["allocation_id"] == bl["split_award"]["allocation_id"]
    assert orders("save", plan, key=key) == (200, saved)
    assert orders("save", plan | {"freight_override": "6"}, key=key) == (409, {"error": "changed_command"})
    for duplicate in (plan, draft(first, "V1"), draft(second, "V2")):
        assert orders("save", duplicate) == (409, {"error": "quote_already_ordered"})
    active = orders("list", {"request_id": first, "part_number": "007"})[1]["orders"]
    assert len(active) == 2 and {row["split_award"]["stock_share"] for row in active} == {"6", "4"}
    edit = draft(first, "V1") | _at(a, freight_override="3")
    edit["lines"][0]["purchase_quantity"] = "8"
    assert orders("save", edit) == (409, {"error": "invalid_order_quantity"})
    edit["lines"][0]["purchase_quantity"] = "7"
    updated = orders("save", edit)[1]["order"]
    assert updated["document"]["lines"][0]["split_award"] == al["split_award"]
    assert orders("command", _at(updated, action="submit"))[0] == 200
    assert orders("save", plan, key=key)[1]["split_order_id"] == b["order_id"]
    assert orders("command", _at(b, action="cancel", reason="Recheck terms"))[0] == 200
    assert orders("save", draft(second, "V2") | {"copy_of": b["order_id"]}) == (409, {"error": "quote_already_ordered"})


def test_split_checks_both_current_replies_and_requires_one_exact_requirement(buyer, orders):  # noqa: F811
    rfq = FIRST | {"suppliers": [*FIRST["suppliers"], VENDOR]}
    number, other = (buyer("create", rfq)[1]["request"]["request_id"] for _ in range(2))
    reply(buyer, number, "V1", price="1")
    reply(buyer, number, "V2", price="2")
    reply(buyer, other, "V2", price="1")
    plan = allocation(number, number)
    for changes in (
        {"second_quantity": "3.99"},
        {"first_quantity": "6.1"},
        {"second_request_id": other},
        {"second_reply_revision": "2"},
    ):
        assert orders("save", plan | {"split_award": plan["split_award"] | changes})[0] == 409
    for changes in (
        {"blanket": True},
        {"freight_override": None},
        {"lines": [plan["lines"][0] | {"purchase_quantity": "10"}]},
        {"split_award": plan["split_award"] | {"second_supplier_id": "V1"}},
    ):
        with pytest.raises(Rejected):
            orders("save", plan | changes)
    assert orders("list")[1]["orders"] == []
    reply(buyer, number, "V2", expected_revision="1", price="3")
    assert orders("save", plan) == (409, {"error": "stale_quote"})
    assert orders("list")[1]["orders"] == []
    plan["split_award"]["second_reply_revision"] = "2"
    assert orders("save", plan)[0] == 200
    assert len(orders("list")[1]["orders"]) == 2


def test_issued_six_stays_unchanged_when_only_the_other_four_are_repriced(buyer, orders, delivery):  # noqa: F811
    orders.catalog["007"]["options"].append(VENDOR | {"selectable": True})
    first, second = buyer("create-batch", {"requests": [FIRST, SECOND]})[1]["request_ids"]
    reply(buyer, first, "V1", price="12", **CHARGES)
    reply(buyer, second, "V2", price="11", payment_terms="Net 30", **CHARGES)
    pair = orders("save", allocation(first, second))[1]
    review = orders("command", _at(pair["order"], action="submit"))[1]["order"]
    issued = orders("command", _at(review, action="approve_issue"))[1]["order"]
    assert issued["status"] == "open" and issued["balances"][0]["open_quantity"] == "6"
    other = orders("detail", {"order_id": pair["split_order_id"]})[1]["order"]
    original = other["document"]["lines"][0]
    edit = draft(second, "V2") | _at(other, freight_override="5")
    reply(buyer, second, "V2", expected_revision="1", price="9", payment_terms="Net 15", **CHARGES)
    assert orders("save", edit) == (409, {"error": "stale_quote"})
    selected = edit["lines"][0] | {"reply_revision": "2", "purchase_quantity": "4", "purchase_unit": "EA"}
    edit.update(terms="Net 15", lines=[selected])
    forged = edit | {"lines": [selected | {"purchase_quantity": "10"}]}
    assert orders("save", forged) == (409, {"error": "invalid_order_quantity"})
    assert orders("save", edit | _at(issued)) == (409, {"error": "invalid_order_transition"})
    key = str(uuid4())
    status, result = orders("save", edit, key=key)
    assert status == 200
    updated = result["order"]
    doc = updated["document"]
    line = doc["lines"][0]
    assert updated["order_id"] == other["order_id"] and updated["status"] == "draft"
    assert (doc["terms"], doc["total"], doc["freight"], doc["delivered_total"]) == ("Net 15", "36", "5", "41")
    assert line["line_id"] == original["line_id"] and line["split_award"] == original["split_award"]
    assert (line["offer"]["revision"], line["purchase_quantity"], line["stock_quantity"]) == ("2", "4", "4")
    assert orders("save", edit, key=key) == (200, result)
    assert orders("save", edit) == (409, {"error": "stale_order"})
    assert orders("save", draft(second, "V2") | {"lines": [selected]}) == (409, {"error": "quote_already_ordered"})
    submitted = orders("command", _at(updated, action="submit"))[1]["order"]
    reply(buyer, second, "V2", expected_revision="2", price="10", **CHARGES)
    assert orders("command", _at(submitted, action="approve_issue")) == (409, {"error": "stale_quote"})
    assert orders("detail", {"order_id": issued["order_id"]})[1]["order"] == issued
    assert len(orders("list")[1]["orders"]) == 2 and len(delivery.applied) == 1

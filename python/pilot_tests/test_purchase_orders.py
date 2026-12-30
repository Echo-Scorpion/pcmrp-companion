"""Buyer workflows entered through the same signed, bounded routes as the installed desktop."""

from decimal import Decimal
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401


def test_admin_can_revoke_purchasing_without_losing_mrp_or_resetting_an_older_clients_grants(users, buyer):  # noqa: F811
    send, save, _ = users
    flags = {"purchasing": True, "approve_purchases": True, "receive_purchases": True}
    access = send("/users/access", OPERATOR.sid, body={"include_purchasing": True})[1]
    assert flags.items() <= access["permissions"].items()
    assert save(**flags)[1]["status"] == "applied"
    saved = buyer("create", REQUEST, sid=OTHER)[1]["request"]
    assert save(expected=OTHER, revision="1", purchasing=False)[1]["status"] == "applied"
    assert save(expected=OTHER, revision="2", assign_part_types=True)[1]["status"] == "applied"
    with pytest.raises(Forbidden):
        buyer("detail", {"request_id": saved["request_id"]}, sid=OTHER)
    with pytest.raises(Forbidden):
        buyer("create", REQUEST, sid=OTHER)
    assert send("/inventory/query", OTHER, body={"search": "COMP", "include_purchase_sizing": True})[0] == 200
    with pytest.raises(Forbidden):
        send("/inventory/query", OTHER, body={"search": "COMP", "require_purchasing": True})
    assert send("/users/access", OTHER, body={"include_purchasing": True})[1]["permissions"]["purchasing"] is False
    with pytest.raises(Forbidden):
        send("/purchase-orders/report", OTHER, body={"scope": "open"})
    assert save(expected=OTHER, revision="3", **flags)[1]["status"] == "applied"
    page = send("/purchase-orders/report", OTHER, body={"scope": "open", "part_number": "COMP"})[1]
    assert page["result"]["items"][0]["po_number"] == "000001"
    assert page["result"]["items"][0]["stock_open"] == "5"
    row = send("/inventory/query", OTHER, body={"search": "COMP", "require_purchasing": True})[1]
    assert row["supplier_terms"]["status"] == "not_captured"
    assert buyer("detail", {"request_id": saved["request_id"]}, sid=OTHER)[0] == 200


@pytest.fixture
def orders(operations, signing_key, monkeypatch):  # noqa: F811
    def link(unit):
        return {
            "status": "available",
            "stock_unit": unit,
            "purchase_unit": unit,
            "stock_per_purchase_unit": "1",
            "options": [{"supplier_id": "V1", "name": "Supply", "selectable": True}],
        }

    # Stand in for the immutable service capture. These fixtures deliberately
    # omit the pc/MRP source tables used for real supplier verification.
    catalog = {"007": link("EA"), "TUBE": link("FT")}
    monkeypatch.setattr(
        "book_builder.service.inventory_view.supplier_terms",
        lambda _connection, part: catalog.get(part, {"status": "no_match"}),
    )

    def send(path, body=None, *, sid=OPERATOR.sid, key=None):
        write = path in ("save", "command")
        payload = {"expected_context": context(operations, sid=sid)} if write else {}
        return call(
            operations,
            signing_key,
            "/purchase-orders/" + path,
            payload | (body or {}),
            sid=sid,
            command_id=(key or str(uuid4())) if write else "",
        )

    send.catalog = catalog
    return send


@pytest.fixture
def selection(buyer, orders):  # noqa: F811
    orders.catalog["007"].update(purchase_unit="BX", stock_per_purchase_unit="6")
    request_id = buyer("create", REQUEST)[1]["request"]["request_id"]
    first = TERMS | {
        "request_id": request_id,
        "part_number": "007",
        "supplier_id": "V1",
        "expected_revision": None,
        "price_basis": "pack",
        "units_per_pack": "6",
        # Native issue requires an exact stock-unit cost (6.79 per piece).
        "price": "40.74",
        "valid_until": "2090-01-05",
    }
    assert buyer("reply", first)[0] == 200
    second = first | {"part_number": "TUBE", "price_basis": "unit", "units_per_pack": "1", "price": "0.375"}
    assert buyer("reply", second)[0] == 200
    return {
        "supplier_id": "V1",
        "terms": "Net 30",
        "ship_to": "Main building",
        "delivery_date": "2089-12-31",
        "lines": [{"request_id": request_id, "part_number": part, "reply_revision": "1"} for part in ("007", "TUBE")],
    }


def _at(order, **edits):
    return {"order_id": order["order_id"], "expected_revision": order["revision"], **edits}


def test_order_retains_exact_quote_pricing_pack_quantities_and_history_without_creating_supply(
    orders,
    selection,
    users,  # noqa: F811
    policies,  # noqa: F811
):
    send, save, _ = users

    def inventory():
        return send("/inventory/query", OPERATOR.sid, body={"search": "COMP", "include_purchase_sizing": True})[1]

    before = inventory()
    key = str(uuid4())
    status, result = orders("save", selection, key=key)
    assert status == 200
    draft = result["order"]
    first, second = draft["document"]["lines"]
    assert draft["status"] == "draft" and not draft["po_number"] and draft["revision"] == "1"
    assert (first["requested_quantity"], first["purchase_quantity"], first["stock_quantity"]) == ("7", "2", "12")
    assert (first["purchase_unit"], first["stock_unit"], first["amount"]) == ("BX", "EA", "81.48")
    assert second["amount"] == "4.59375" and draft["document"]["total"] == "86.07375"
    assert first["offer"]["reference"] == "V-54" and first["offer"]["lead_days"] == 3
    assert orders("save", selection, key=key)[1]["order"] == draft
    assert orders("save", selection | {"notes": "different"}, key=key) == (409, {"error": "changed_command"})
    assert orders("save", selection) == (409, {"error": "quote_already_ordered"})
    assert orders("list", {"part_number": "00"})[1]["orders"] == []
    assert orders("list", {"search": "Supply & Brack*"})[1]["orders"][0]["order_id"] == draft["order_id"]
    assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == draft
    line1, line2 = selection["lines"]

    def edit(count):
        return selection | _at(draft, lines=[line1 | {"purchase_quantity": count}, line2])

    assert orders("save", edit("1.1")) == (409, {"error": "whole_packs_required"})
    with pytest.raises(Rejected):
        orders("save", selection | {"lines": [line1 | {"price": "0.01"}]})
    updated = orders("save", edit("3"))[1]["order"]
    assert updated["revision"] == "2" and updated["document"]["total"] == "126.81375"
    assert updated["document"]["lines"][0]["line_id"] == first["line_id"]
    assert orders("save", edit("4")) == (409, {"error": "stale_order"})
    assert orders("detail", {"order_id": updated["order_id"], "revision": "1"})[1]["order"] == draft
    assert save(purchasing=True, approve_purchases=False)[0] == 200
    submitted = orders("command", _at(updated, action="submit"), sid=OTHER)[1]["order"]
    assert orders("list", {"queue": "approval"})[1]["orders"][0]["status"] == "submitted"
    with pytest.raises(Forbidden):
        orders("command", _at(submitted, action="approve"), sid=OTHER)
    revision = orders("command", _at(submitted, action="return", reason="Use one delivery"))[1]["order"]
    assert revision["status"] == "draft"
    assert revision["history"][0]["reason"] == "Use one delivery"
    reviewed = orders("command", _at(revision, action="submit"))[1]["order"]
    approved = orders("command", _at(reviewed, action="approve"))[1]["order"]
    assert approved["status"] == "approved" and approved["po_number"] is None
    assert orders("command", _at(approved, action="issue")) == (409, {"error": "delivery_unavailable"})
    assert orders("list", {"queue": "approval"})[1]["orders"] == []
    assert orders("list", {"queue": "receiving"})[1]["orders"] == []
    after = inventory()
    assert (before["result"], before["cursor"]) == (after["result"], after["cursor"])
    assert policies[3].execute("SELECT count(*) FROM companion_service.purchase_revisions").fetchone() == (6,)


def test_approval_rechecks_terms_identity_and_expiry_even_on_retry(
    orders,
    selection,
    users,  # noqa: F811
    buyer,  # noqa: F811
):
    _, save, _ = users
    assert save(purchasing=True, approve_purchases=True)[0] == 200
    request_id = selection["lines"][0]["request_id"]
    draft = orders("save", selection)[1]["order"]
    submitted = orders("command", _at(draft, action="submit"))[1]["order"]
    original = buyer("detail", {"request_id": request_id})[1]["request"]["replies"][0]
    change = TERMS | {
        "request_id": request_id,
        "part_number": original["part_number"],
        "supplier_id": "V1",
        "price": "99",
        "valid_until": "2090-01-05",
        "expected_revision": "1",
    }
    assert buyer("reply", change)[0] == 200
    assert orders("command", _at(submitted, action="approve")) == (409, {"error": "stale_quote"})
    returned = orders("command", _at(submitted, action="revise"))[1]["order"]
    selection["lines"][0]["reply_revision"] = "2"
    orders.catalog["007"].update(purchase_unit="EA", stock_per_purchase_unit="1")
    changed = orders("save", selection | _at(returned))[1]["order"]
    assert changed["document"]["lines"][0]["offer"]["price"] == "99"
    reviewed = orders("command", _at(changed, action="submit"))[1]["order"]
    cmd = _at(reviewed, action="approve")
    key = str(uuid4())
    approved = orders("command", cmd, sid=OTHER, key=key)[1]["order"]
    assert approved["status"] == "approved"
    assert save(expected=OTHER, revision="1", approve_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", cmd, sid=OTHER, key=key)
    cancelled = orders("command", _at(approved, action="cancel", reason="Testing"))[1]["order"]
    assert cancelled["status"] == "cancelled"
    assert buyer("reply", change | {"expected_revision": "2", "currency": "EUR"})[0] == 200
    selection["lines"][0]["reply_revision"] = "3"
    assert orders("save", selection) == (409, {"error": "mixed_currency"})
    assert buyer("reply", change | {"expected_revision": "3", "valid_until": "2001-01-01"})[0] == 200
    selection["lines"][0]["reply_revision"] = "4"
    assert orders("save", selection) == (409, {"error": "expired_quote"})


def test_quote_charges_minimum_and_delivery_are_frozen_before_approval(
    buyer,  # noqa: F811
    orders,  # noqa: F811
):
    request = buyer("create", REQUEST)[1]["request"]
    rid = request["request_id"]
    orders.catalog["007"].update(purchase_unit="BX", stock_per_purchase_unit="10")
    replies = {
        "request_id": rid,
        "supplier_id": "V1",
        "lines": [
            TERMS
            | {
                "part_number": "007",
                "expected_revision": None,
                "valid_until": None,
                "price_basis": "pack",
                "price": "30",
                "units_per_pack": "10",
                "minimum_units": "2",
                "freight": "8.00",
                "lot_charge": "0",
                "payment_terms": "Net 30",
                "discount_percent": "10",
                "tax_percent": "5",
            },
            TERMS
            | {
                "part_number": "TUBE",
                "expected_revision": None,
                "valid_until": None,
                "price": "2",
                "freight": "8.00",
                "lot_charge": "0",
                "payment_terms": "Net 30",
                "discount_percent": "0",
                "tax_percent": "0",
            },
        ],
    }
    assert buyer("reply-batch", replies)[0] == 200
    lines = [
        {"request_id": rid, "part_number": line["part_number"], "reply_revision": "1"} for line in replies["lines"]
    ]
    draft = {
        "supplier_id": "V1",
        "related_document": "SO-102",
        "ship_to": "Plant",
        "delivery_date": "2090-03-01",
        "lines": lines,
    }
    assert orders("save", draft | {"lines": [lines[0] | {"purchase_quantity": "1"}]}) == (
        409,
        {"error": "below_supplier_minimum"},
    )
    assert orders("save", draft | {"lines": [lines[0] | {"purchase_quantity": "2", "purchase_unit": "EA"}]}) == (
        409,
        {"error": "invalid_order_unit"},
    )
    first = orders("save", draft)[1]["order"]
    document = first["document"]
    assert document["terms"] == "Net 30" and document["freight"] == "8.00"
    assert document["related_document"] == "SO-102"
    assert Decimal(document["total"]) == Decimal("78.50")
    assert Decimal(document["tax"]) == Decimal("2.70")
    assert Decimal(document["delivered_total"]) == Decimal("89.20")
    assert document["lines"][0]["purchase_quantity"] == "2"
    assert orders("save", draft) == (409, {"error": "quote_already_ordered"})
    partial = orders("save", draft | _at(first, lines=lines[:1]))[1]["order"]
    assert partial["document"]["freight"] is None
    assert partial["document"]["delivered_total"] is None
    assert orders("command", _at(partial, action="submit")) == (409, {"error": "review_freight"})
    confirmed = orders("save", draft | _at(partial, lines=lines[:1], freight_override="4.00"))[1]["order"]
    assert Decimal(confirmed["document"]["delivered_total"]) == Decimal("60.70")
    assert orders("command", _at(confirmed, action="submit"))[1]["order"]["status"] == "submitted"


def test_mrp_origin_is_a_service_snapshot_and_survives_retries_and_a_reopened_order(
    users,  # noqa: F811
    buyer,  # noqa: F811
    orders,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
):
    query = {"search": "COMP", "include_purchase_sizing": True, "include_demand_breakdown": True}
    catalog = users[0]("/inventory/query", OPERATOR.sid, body=query)[1]
    part = next(line for line in catalog["result"]["items"] if line["partno"] == "COMP")
    source = REQUEST | {
        "lines": [
            {"part_number": "COMP", "description": "Panel", "stock_unit": "EA", "quantity": "9", "from_mrp": True}
        ]
    }
    with pytest.raises(Rejected):
        buyer("create", source | {"lines": [source["lines"][0] | {"recommendation": {"shortage": 500}}]})
    key = str(uuid4())
    request = buyer("create", source, key=key)[1]["request"]
    snapshot = request["lines"][0]["recommendation"]
    assert (
        snapshot["generation_id"] == catalog["generation_id"]
        and snapshot["policy_revision"] == catalog["policy_revision"]
    )
    assert snapshot["shortage"] == part["to_make"]
    assert snapshot["open_purchase_supply"] == part["open_purchase_supply"]
    assert snapshot["order_demand"] == part.get("order_demand")
    assert snapshot["shelf_demand"] == part.get("shelf_demand")

    def no_current_lookup(*_):
        pytest.fail("A retry or a saved document must not recalculate its original requirement")

    monkeypatch.setattr(operations.quotes, "recommendations", no_current_lookup)
    assert buyer("create", source, key=key)[1]["request"] == request
    request_id = request["request_id"]
    assert (
        buyer(
            "reply",
            TERMS
            | dict(
                request_id=request_id, part_number="COMP", supplier_id="V1", expected_revision=None, valid_until=None
            ),
        )[0]
        == 200
    )
    selected = dict(request_id=request_id, reply_revision="1", part_number="COMP")
    order = orders("save", dict(supplier_id="V1", lines=[selected]))[1]["order"]
    reopened = orders("detail", dict(order_id=order["order_id"]))[1]["order"]
    assert reopened["document"]["lines"][0]["recommendation"] == snapshot
    assert reopened["document"]["lines"][0]["requested_quantity"] == "9"


def test_draft_preserves_the_applicable_catalog_break_without_repricing_the_quote(orders, selection):  # noqa: F811
    terms = orders.catalog["007"]
    option = terms["options"][0]
    base = {"minimum_purchase": "0", "minimum_stock": "0", "price_per_stock_unit": "7.850"}
    bulk = {"minimum_purchase": "3", "minimum_stock": "18", "price_per_stock_unit": "6.051"}
    option.update(price_breaks=[base, bulk], price_date="2026-10-08")
    key = str(uuid4())
    draft = orders("save", selection, key=key)[1]["order"]
    one, other = draft["document"]["lines"]
    assert one["purchase_quantity"] == "2" and one["stock_quantity"] == "12"
    assert one["catalog"]["price_tier"] == base and "price_tier" not in other["catalog"]
    assert one["amount"] == "81.48" and one["offer"]["price"] == "40.74"

    selected, remainder = selection["lines"]
    request = selection | _at(draft, lines=[selected | {"purchase_quantity": "3"}, remainder])
    larger = orders("save", request)[1]["order"]
    line = larger["document"]["lines"][0]
    assert line["catalog"]["price_tier"] == bulk and line["stock_quantity"] == "18"
    assert line["offer"] == one["offer"] and line["amount"] == "122.22"

    option["price_breaks"] = [base | {"price_per_stock_unit": "1.50"}]
    # Replays return the current order without creating a new revision or looking up a new price.
    assert orders("save", selection, key=key)[1]["order"] == larger
    assert orders("detail", {"order_id": draft["order_id"], "revision": "1"})[1]["order"] == draft
    submitted = orders("command", _at(larger, action="submit"))[1]["order"]
    assert submitted["document"]["lines"][0] == line
    assert submitted["document"]["total"] == "126.81375"


def test_legacy_and_mismatched_references_do_not_show_an_unverified_price(orders, selection):  # noqa: F811
    terms = orders.catalog["007"]
    option = terms["options"][0]
    legacy = orders("save", selection)[1]["order"]
    assert "price_tier" not in legacy["document"]["lines"][0]["catalog"]
    option["price_breaks"] = [{"minimum_purchase": "0", "minimum_stock": "0", "price_per_stock_unit": "7.25"}]
    selected, remainder = selection["lines"]
    changed = orders("save", selection | _at(legacy, lines=[selected | {"purchase_unit": "CT"}, remainder]))[1]["order"]
    assert "price_tier" not in changed["document"]["lines"][0]["catalog"]
    terms["stock_per_purchase_unit"] = "12"
    changed = orders("save", selection | _at(changed))[1]["order"]
    assert "price_tier" not in changed["document"]["lines"][0]["catalog"]
    terms["stock_per_purchase_unit"] = "6"
    recovered = orders("save", selection | _at(changed))[1]["order"]
    assert recovered["document"]["lines"][0]["catalog"]["price_tier"]["price_per_stock_unit"] == "7.25"
    terms["options"].clear()
    larger = selection | _at(recovered, lines=[selected | {"purchase_quantity": "4"}, remainder])
    without_link = orders("save", larger)[1]["order"]
    assert "price_tier" not in without_link["document"]["lines"][0]["catalog"]
    assert orders("detail", {"order_id": legacy["order_id"], "revision": "1"})[1]["order"] == legacy


def test_direct_vendor_part_reference_is_private_exact_and_archived_separately_from_the_quote(
    orders,  # noqa: F811
    selection,  # noqa: F811
    users,  # noqa: F811
    monkeypatch,
):
    source = []

    def linked(_connection, part):
        source.append(part)
        vendor = {
            "supplier_id": "V1",
            "name": "Supply",
            "vendor_part_number": "00042-A",
            "selectable": True,
            "payment_terms": "2% 10 net 30",
            "lead_time_days": "14",
            "currency": "USD",
            "price_date": "2025-07-08",
        }
        other = vendor | {"supplier_id": "V2", "vendor_part_number": "Not this supplier"}
        return {
            "status": "available",
            "stock_unit": "EA" if part == "007" else "FT",
            "purchase_unit": "BX",
            "stock_per_purchase_unit": "6",
            "options": [other, vendor] if part == "007" else [vendor, vendor],
        }

    monkeypatch.setattr("book_builder.service.inventory_view.supplier_terms", linked)
    _, save, _ = users
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("save", selection, sid=OTHER)
    assert not source
    key = str(uuid4())
    saved = orders("save", selection, key=key)[1]["order"]
    first, second = saved["document"]["lines"]
    assert first["catalog"]["vendor_part_number"] == "00042-A"
    assert first["purchase_unit"] == "BX" and first["units_per_purchase"] == "6"
    assert first["catalog"]["payment_terms"] == "2% 10 net 30"
    assert first["catalog"]["lead_time_days"] == "14"
    assert first["catalog"]["stock_per_purchase_unit"] == "6"
    assert first["catalog"]["generation_id"]
    assert first["offer"]["reference"] == "V-54" and first["offer"]["lead_days"] == 3
    assert second.get("catalog") is None
    assert set(source) == {"007", "TUBE"}
    assert "Not this supplier" not in str(saved)
    with pytest.raises(Forbidden):
        orders("detail", {"order_id": saved["order_id"]}, sid=OTHER)

    def unexplained_lookup(*_):
        pytest.fail("A repeated command or read should not replace its archived reference")

    monkeypatch.setattr("book_builder.service.inventory_view.supplier_terms", unexplained_lookup)
    assert orders("save", selection, key=key)[1]["order"] == saved
    assert orders("detail", {"order_id": saved["order_id"]})[1]["order"] == saved


@pytest.mark.parametrize("mismatch", ["supplier", "name", "unit", "selectable", "manual"])
def test_catalog_does_not_guess_a_supplier_identifier(mismatch):
    from book_builder.service.purchase_catalog import match_supplier

    vendor = {"supplier_id": "V1", "name": "Supply", "selectable": True, "vendor_part_number": "00015"}
    if mismatch == "supplier":
        vendor["supplier_id"] = "V2"
    if mismatch == "name":
        vendor["name"] = "Other"
    if mismatch == "selectable":
        vendor["selectable"] = False
    if mismatch == "manual":
        vendor["supplier_id"] = "manual:shop"
    terms = {"status": "available", "stock_unit": "FT" if mismatch == "unit" else "EA", "options": [vendor]}
    supplier = "manual:shop" if mismatch == "manual" else "V1"
    assert match_supplier(terms, supplier, "Supply", "EA") is None


def test_manual_supplier_can_be_saved_but_cannot_enter_the_approval_queue(buyer, orders):  # noqa: F811
    request_id = buyer("create", REQUEST)[1]["request"]["request_id"]
    reply = TERMS | dict(
        request_id=request_id, part_number="007", supplier_id="manual:shop", expected_revision=None, valid_until=None
    )
    assert buyer("reply", reply)[0] == 200
    draft = orders(
        "save",
        dict(
            supplier_id="manual:shop",
            terms="Net 30",
            ship_to="Main building",
            delivery_date="2089-01-05",
            lines=[dict(part_number="007", request_id=request_id, reply_revision="1")],
        ),
    )[1]["order"]
    assert draft["document"]["supplier_name"] == "Shop"
    assert orders("command", _at(draft, action="submit")) == (409, {"error": "manual_supplier"})
    assert orders("list", {"queue": "approval"})[1]["orders"] == []
    assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == draft


def test_review_checks_current_seller_and_pack_identity_without_changing_the_approved_prices(
    orders,
    selection,
    operations,  # noqa: F811
    monkeypatch,
):
    terms = orders.catalog["007"]
    (vendor,) = terms["options"]
    # An RFQ that says six EA per pack cannot be silently relabelled to an existing twelve EA box.
    terms["stock_per_purchase_unit"] = "12"
    saved = orders("save", selection)[1]["order"]
    assert saved["document"]["lines"][0]["purchase_unit"] == "pack"
    assert orders("command", _at(saved, action="submit")) == (409, {"error": "supplier_units"})
    terms["stock_per_purchase_unit"] = "6"
    draft = orders("save", selection | _at(saved))[1]["order"]
    assert draft["document"]["lines"][0]["purchase_unit"] == "BX"
    assert draft["document"]["lines"][0]["catalog"]["stock_per_purchase_unit"] == "6"
    assert orders("detail", {"order_id": saved["order_id"], "revision": "1"})[1]["order"] == saved
    submitted = orders("command", _at(draft, action="submit"))[1]["order"]
    approve = _at(submitted, action="approve")
    vendor["selectable"] = False
    assert orders("command", approve) == (409, {"error": "supplier_unavailable"})
    vendor["selectable"] = True
    terms["options"].append(vendor)
    assert orders("command", approve) == (409, {"error": "supplier_unavailable"})
    terms["options"].pop()
    terms["purchase_unit"] = "CT"
    assert orders("command", approve) == (409, {"error": "supplier_units"})
    terms["purchase_unit"] = "BX"
    current = operations.purchases.catalog
    monkeypatch.setattr(
        operations.purchases, "catalog", lambda actor, query: current(actor, query) | {"generation_id": "c" * 64}
    )
    assert orders("command", approve) == (409, {"error": "supplier_unavailable"})
    monkeypatch.setattr(operations.purchases, "catalog", current)
    key = str(uuid4())
    approved = orders("command", approve, key=key)[1]["order"]
    assert approved["status"] == "approved" and approved["document"] == draft["document"]
    vendor["name"] = "Different company"
    assert orders("command", approve, key=key)[1]["order"] == approved
    assert orders("command", _at(approved, action="issue")) == (409, {"error": "supplier_unavailable"})


def test_twelve_each_box_uses_actual_order_unit_and_does_not_overwrite_a_conflicting_entry(orders, selection, buyer):  # noqa: F811
    source = selection["lines"][0]
    orders.catalog["007"].update(purchase_unit="BX", stock_per_purchase_unit="12")
    offer = TERMS | dict(
        request_id=source["request_id"],
        part_number="007",
        supplier_id="V1",
        expected_revision="1",
        price_basis="pack",
        units_per_pack="12",
        price="9.24",
        valid_until=None,
    )
    assert buyer("reply", offer)[0] == 200
    line = source | dict(reply_revision="2")
    draft = orders("save", selection | dict(lines=[line]))[1]["order"]
    (item,) = draft["document"]["lines"]
    assert (item["purchase_unit"], item["purchase_quantity"], item["stock_quantity"], item["amount"]) == (
        "BX",
        "1",
        "12",
        "9.24",
    )
    typed = orders("save", selection | _at(draft, lines=[line | dict(purchase_unit="CT")]))[1]["order"]
    assert typed["document"]["lines"][0]["purchase_unit"] == "CT"
    assert orders("command", _at(typed, action="submit")) == (409, {"error": "supplier_units"})
    corrected = orders("save", selection | _at(typed, lines=[line | dict(purchase_unit="BX")]))[1]["order"]
    assert orders("command", _at(corrected, action="submit"))[1]["order"]["status"] == "submitted"

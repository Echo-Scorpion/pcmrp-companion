"""Approval limits are optional, per employee and per currency, including on issue."""

from datetime import date
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_employee_accounts import TEMP
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, PERSON, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401


@pytest.fixture
def limit(users, operations):  # noqa: F811
    send, save, _ = users
    revision = save()[1]["revision"]

    def change(amount, currency="USD"):
        nonlocal revision
        body = dict(
            expected_context=context(operations),
            expected_sid=OTHER,
            expected_revision=revision,
            account_name=PERSON,
            permissions=FLAGS,
            enabled=True,
            purchase_limit=dict(amount=amount, currency=currency) if amount is not None else None,
        )
        status, result = send("/users/save", body=body, command_id=str(uuid4()))
        assert status == 200, result
        revision = result["revision"]
        return revision

    return change


@pytest.fixture
def priced(buyer, orders):  # noqa: F811
    request = REQUEST | {"lines": [REQUEST["lines"][0] | {"quantity": "10"}]}
    rid = buyer("create", request)[1]["request"]["request_id"]
    quoted = TERMS | dict(
        request_id=rid,
        part_number="007",
        supplier_id="V1",
        expected_revision=None,
        valid_until=None,
        price="10",
        discount_percent="10",
        tax_percent="10",
        freight="1",
        lot_charge="0",
    )
    assert buyer("reply", quoted)[0] == 200

    def prepare(blanket=False):
        body = dict(
            supplier_id="V1",
            terms="Net 30",
            ship_to="UTEM",
            delivery_date="2089-02-01",
            blanket=blanket,
            related_document="BL-590" if blanket else None,
            lines=[dict(request_id=rid, part_number="007", reply_revision="1")],
        )
        order = orders("save", body)[1]["order"]
        assert order["document"]["delivered_total"] == "100"
        return orders("command", _at(order, action="submit"))[1]["order"]

    return prepare


def test_limit_compares_complete_delivery_cost_and_survives_legacy_employee_edits(
    users,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    limit,
    priced,
):
    send, save, _ = users
    assert send("/users/access", OTHER, body={"include_purchasing": True})[1]["supports_purchase_limits"] is True
    assert "purchase_limit" not in send("/users/access", OTHER)[1]
    for value in ("0", "1.678", "-100"):
        with pytest.raises(Rejected):
            limit(value)
    current = limit("99.99")
    assert save(expected=OTHER, revision=current, approve_purchases=True)[0] == 200
    active = send("/users/access", OTHER, body={"include_purchasing": True})[1]
    assert active["purchase_limit"] == dict(currency="USD", amount="99.99")
    queue = priced()
    assert orders("command", _at(queue, action="approve_issue"), sid=OTHER) == (409, {"error": "above_approval_limit"})
    assert orders("command", _at(queue, action="approve"), sid=OTHER) == (409, {"error": "above_approval_limit"})
    assert not delivery.applied


def test_extra_freight_requires_review_and_authority_for_the_full_cost(
    users,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    limit,
    priced,
):
    _, save, _ = users
    issued = orders("command", _at(priced(), action="approve_issue"))[1]["order"]
    slip = dict(
        line_id=issued["document"]["lines"][0]["line_id"],
        stock_quantity="3",
        packing_slip="FIRST",
        received_date=date.today().isoformat(),
    )
    received = orders("command", _at(issued, action="receive_po", receipt=slip))[1]["order"]
    fee = dict(amount="3.50", reviewed_shipment_total="3.50")
    next_slip = _at(
        received,
        action="receive_po",
        receipt=slip | {"packing_slip": "SECOND"},
        extra_freight=fee,
        reason="Expedited balance authorized",
    )
    with pytest.raises(Rejected):
        orders("command", next_slip | {"reason": ""})
    assert orders("command", next_slip | {"extra_freight": fee | {"reviewed_shipment_total": "4.50"}}) == (
        409,
        {"error": "shipment_freight_changed"},
    )
    revision = limit("103.49")
    assert orders("command", next_slip, sid=OTHER) == (409, {"error": "above_approval_limit"})
    assert save(expected=OTHER, revision=revision, receive_purchases=True, approve_purchases=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("command", next_slip, sid=OTHER)
    assert len(delivery.applied) == 2
    key = str(uuid4())
    posted = orders("command", next_slip, key=key)[1]["order"]
    assert posted["receipts"][-1]["extra_freight"] == "3.50"
    assert posted["receipts"][-1]["freight_charged"] == "3.50"
    assert posted["freight_summary"] == dict(approved="1", assigned="4.50", remaining="0.00", extra="3.50", invoices=[])
    assert orders("command", next_slip, key=key)[1]["order"] == posted
    assert len(delivery.applied) == 3
    last = _at(posted, action="receive_po", receipt=slip | {"packing_slip": "THIRD", "stock_quantity": "4"})
    complete = orders("command", last, sid=OTHER)[1]["order"]
    assert complete["receipts"][-1]["freight_charged"] == "0.00"
    assert complete["status"] == "received"


def test_agreement_approval_covers_the_full_commitment_and_checks_currency(
    orders,  # noqa: F811
    delivery,  # noqa: F811
    limit,
    priced,
):
    review = priced(True)
    allow = _at(review, action="approve")
    limit("100", "CAD")
    assert orders("command", allow, sid=OTHER) == (409, {"error": "approval_currency"})
    limit("99.99")
    assert orders("command", allow, sid=OTHER) == (409, {"error": "above_approval_limit"})
    limit("100")
    assert orders("command", allow, sid=OTHER)[1]["order"]["status"] == "blanket"
    assert not delivery.applied


def test_incomplete_costs_need_an_unrestricted_approver(
    orders,  # noqa: F811
    selection,  # noqa: F811
    limit,
):
    draft = orders("save", selection)[1]["order"]
    review = orders("command", _at(draft, action="submit"))[1]["order"]
    approve = _at(review, action="approve")
    limit("9999999")
    assert orders("command", approve, sid=OTHER) == (409, {"error": "approval_total_unknown"})
    limit(None)
    assert orders("command", approve, sid=OTHER)[1]["order"]["status"] == "approved"


def test_last_check_after_vendor_lookup_catches_a_reduced_limit(
    operations,  # noqa: F811
    delivery,  # noqa: F811
    orders,  # noqa: F811
    limit,
    priced,
):
    limit("100")
    review = priced()
    original = operations.purchases.supplier_lookup

    def changed(actor, intent):
        limit("99.99")
        return original(actor, intent)

    operations.purchases.supplier_lookup = changed
    result = orders("command", _at(review, action="approve_issue"), sid=OTHER)[1]["order"]
    assert result["status"] == "approved" and result["history"][0]["action"] == "above_approval_limit"
    assert orders("command", _at(result, action="issue"), sid=OTHER) == (409, {"error": "above_approval_limit"})
    assert not delivery.applied


def test_managed_identity_limit_is_visible_only_to_current_settings_clients_and_is_stable_on_replay(
    users,  # noqa: F811
    operations,  # noqa: F811
):
    send, _, _ = users
    key = str(uuid4())
    data = dict(
        expected_context=context(operations),
        username="Buyer.Synthetic",
        display_name="Synthetic Buyer",
        temporary_password=TEMP,
        permissions=FLAGS,
        purchase_limit={"currency": "EUR", "amount": "430.00"},
    )
    reply = send("/users/create-managed", body=data, command_id=key)
    assert reply[0] == 200 and send("/users/create-managed", body=data, command_id=key) == reply
    assert all("purchase_limit" not in item for item in send("/users/list")[1]["users"])
    modern = send("/users/list", body={"include_purchasing": True})[1]["users"]
    assert next(item for item in modern if item["sid"] == reply[1]["sid"])["purchase_limit"] == data["purchase_limit"]

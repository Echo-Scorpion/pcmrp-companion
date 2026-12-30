"""Independent buying, approval and receiving through the authenticated service."""

from datetime import date
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_employee_accounts import TEMP
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401


def test_legacy_settings_edits_preserve_the_separate_preparation_grant(users):  # noqa: F811
    send, save, _ = users
    query = {"include_purchasing": True}
    assert send("/users/access", OPERATOR.sid, body=query)[1]["permissions"]["prepare_purchases"] is True
    assert send("/users/access", body=query)[1]["permissions"]["prepare_purchases"] is True
    assert save(purchasing=True, prepare_purchases=False, approve_purchases=False, receive_purchases=True)[0] == 200
    assert (
        save(expected=OTHER, revision="1", purchasing=True, approve_purchases=False, receive_purchases=True)[0] == 200
    )
    assert "prepare_purchases" not in send("/users/access", OTHER)[1]["permissions"]
    flags = send("/users/access", OTHER, body=query)[1]["permissions"]
    assert flags["purchasing"] and flags["receive_purchases"]
    assert not flags["prepare_purchases"] and not flags["approve_purchases"]
    listed = send("/users/list", body=query)[1]["users"]
    assert next(row for row in listed if row["sid"] == OTHER)["permissions"] == flags


def test_receiver_can_read_but_not_write_quotes_or_orders(users, buyer, selection, orders, delivery):  # noqa: F811
    _, save, _ = users
    assert save(prepare_purchases=False, approve_purchases=False, receive_purchases=True)[0] == 200
    request_id = selection["lines"][0]["request_id"]
    assert buyer("list", {}, sid=OTHER)[0] == 200
    assert buyer("detail", {"request_id": request_id}, sid=OTHER)[0] == 200
    offer = TERMS | {"part_number": "007", "expected_revision": "1"}
    source = {"request_id": request_id, "supplier_id": "V1"}
    for route, body in (
        ("create", REQUEST),
        ("create-batch", {"requests": [REQUEST | {"lines": [line]} for line in REQUEST["lines"]]}),
        ("reply", source | offer),
        ("reply-batch", source | {"lines": [offer]}),
    ):
        with pytest.raises(Forbidden):
            buyer(route, body, sid=OTHER)
    with pytest.raises(Forbidden):
        orders("save", selection, sid=OTHER)
    draft = orders("save", selection)[1]["order"]
    assert orders("list", {}, sid=OTHER)[0] == 200
    assert orders("detail", {"order_id": draft["order_id"]}, sid=OTHER)[0] == 200
    with pytest.raises(Forbidden):
        orders("save", selection | _at(draft), sid=OTHER)
    for action in ("submit", "cancel"):
        with pytest.raises(Forbidden):
            orders("command", _at(draft, action=action, reason="Change quantity"), sid=OTHER)
    queue = orders("command", _at(draft, action="submit"))[1]["order"]
    for action in ("approve", "approve_issue", "revise", "return"):
        with pytest.raises(Forbidden):
            orders("command", _at(queue, action=action, reason="Change quantity"), sid=OTHER)
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    for action in ("revise", "request_cancel"):
        with pytest.raises(Forbidden):
            orders("command", _at(issued, action=action, reason="Change quantity"), sid=OTHER)
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "S-1",
        "received_date": date.today().isoformat(),
    }
    delivery.outcome = "timeout"
    unknown = orders("command", _at(issued, action="receive_po", receipt=slip), sid=OTHER)[1]["order"]
    assert unknown["status"] == "uncertain"
    delivery.confirm = "verified"
    received = orders("command", _at(unknown, action="verify"), sid=OTHER)[1]["order"]
    assert received["balances"][0]["usable_quantity"] == "3"
    assert len(delivery.applied) == 2


def test_approver_can_issue_and_credit_without_buying_or_receiving(users, selection, orders, delivery):  # noqa: F811
    _, save, _ = users
    assert save(prepare_purchases=False, approve_purchases=True, receive_purchases=False)[0] == 200
    draft = orders("save", selection)[1]["order"]
    queue = orders("command", _at(draft, action="submit"))[1]["order"]
    approved = orders("command", _at(queue, action="approve"), sid=OTHER)[1]["order"]
    issued = orders("command", _at(approved, action="issue"), sid=OTHER)[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "S-2",
        "received_date": date.today().isoformat(),
        "area": "Hold",
    }
    with pytest.raises(Forbidden):
        orders("command", _at(issued, action="receive_po", receipt=slip), sid=OTHER)
    held = orders("command", _at(issued, action="receive_po", receipt=slip))[1]["order"]
    receipt = slip | {"receiver_number": held["receipts"][0]["receiver_number"], "area": "Return"}
    debit = orders("command", _at(held, action="reject_receipt", reason="Damage", receipt=receipt))[1]["order"]
    number = debit["receipts"][-1]["debit_number"]
    with pytest.raises(Forbidden):
        orders("command", _at(debit, action="replace", debit_number=number), sid=OTHER)
    credit = {"resolution": "credit_received", "reference": "C-1"}
    action = _at(debit, action="resolve_credit", debit_number=number, credit=credit)
    assert orders("command", action, sid=OTHER)[1]["order"]["receipts"][-1]["credit"] == credit


def test_managed_employee_reset_preserves_preparation_and_replay(users, operations):  # noqa: F811
    send, _, _ = users
    key = str(uuid4())
    data = dict(
        expected_context=context(operations),
        username="Receiver.Synthetic",
        display_name="Synthetic Receiver",
        temporary_password=TEMP,
        permissions=FLAGS | {"prepare_purchases": False},
    )
    created = send("/users/create-managed", body=data, command_id=key)
    assert created[0] == 200 and send("/users/create-managed", body=data, command_id=key) == created
    sid = created[1]["sid"]
    reset = dict(
        expected_context=context(operations),
        expected_sid=sid,
        expected_revision=created[1]["revision"],
        temporary_password=TEMP,
    )
    assert send("/users/reset-password", body=reset, command_id=str(uuid4()))[0] == 200
    listed = send("/users/list", body={"include_purchasing": True})[1]["users"]
    assert next(row for row in listed if row["sid"] == sid)["permissions"]["prepare_purchases"] is False

"""A stopped or disconnected writer must never become a second PO or receipt."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from itertools import pairwise
from threading import Event
from uuid import UUID, uuid4

import pytest

from book_builder.service.purchase_delivery import for_practice
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import TERMS, buyer  # noqa: F401


class QualifiedWriter:
    def __init__(self):
        self.applied = []
        self.checked = []
        self.outcome = "verified"
        self.confirm = "verified"
        self.suspend = None

    def available(self):
        return True

    def enabled_operations(self):
        return frozenset(
            {"issue_po", "amend_po", "cancel_po", "receive_po", "accept_receipt", "reject_receipt", "correct_receipt"}
        )

    def supports(self, operation):
        return operation in self.enabled_operations()

    def result(self, intent, state):
        assert str(UUID(intent["operation_id"])) == intent["operation_id"]
        result = {"status": state, "po_number": "002071", "evidence": {"read_back": "same_document"}}
        if receipt := intent.get("receipt"):
            result["receiver_number"] = receipt["receiver_number"] or f"{len(self.applied):06}"
            if intent["operation"] == "receive_po" and "freight_allocation" in intent:
                result["evidence"]["freight_charged"] = intent["freight_allocation"]["charge"]
            if intent["operation"] == "reject_receipt":
                result["evidence"]["debit_number"] = "000911"
        return result

    def deliver(self, intent):
        assert intent not in self.applied
        self.applied.append(intent)
        if self.suspend:
            self.suspend()
        if self.outcome == "timeout":
            raise TimeoutError("reply lost after commit")
        return self.result(intent, self.outcome)

    def verify(self, intent):
        assert intent in self.applied
        self.checked.append(intent)
        return self.result(intent, self.confirm)


@pytest.fixture
def delivery(operations, tmp_path):  # noqa: F811
    def verify(actor, intent):
        assert intent["supplier_id"] == "V1" and intent["supplier_name"] == "Supply"
        return operations.inventory.policy.read(actor).generation_id

    service = operations.purchases
    with service.store.transaction() as connection:
        state = service.store.state(connection)
    service.source_check_file = tmp_path / "last-source-check.json"
    service.source_check_file.write_text(
        json.dumps(
            {
                "schema": "companion-source-check-status-1",
                "instanceId": str(state["instance_id"]),
                "sourceInstanceId": str(state["source_instance_id"]),
                "lastSuccess": {
                    "generationId": state["active_generation"],
                    "cursor": str(state["cursor"]),
                    "outcome": "published",
                    "checkedAtUtc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                },
                "failedAtUtc": None,
            }
        ),
        encoding="utf-8",
    )
    service.delivery = QualifiedWriter()
    operations.purchases.supplier_lookup = verify
    return operations.purchases.delivery


@pytest.fixture
def queue(delivery, orders, selection):  # noqa: F811
    draft = orders("save", selection)[1]["order"]
    return orders("command", _at(draft, action="submit"))[1]["order"]


def test_foreign_quote_stays_a_draft_with_a_usd_writer_even_after_an_offline_approval(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
    operations,  # noqa: F811
    delivery,
):
    line = selection["lines"][1]
    reply = TERMS | {
        "request_id": line["request_id"],
        "part_number": line["part_number"],
        "supplier_id": "V1",
        "price": "3.25",
        "currency": "EUR",
        "valid_until": "2090-01-05",
        "expected_revision": "1",
    }
    assert buyer("reply", reply)[0] == 200
    draft = orders("save", selection | {"lines": [line | {"reply_revision": "2"}]})[1]["order"]
    assert draft["document"]["currency"] == "EUR"
    assert draft["document"]["lines"][0]["offer"]["price"] == "3.25"
    blocked = (409, {"error": "unsupported_order_currency"})
    submit = _at(draft, action="submit")
    assert orders("command", submit) == blocked
    assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == draft

    # A proposal reviewed before the writer was connected must be checked too.
    service = operations.purchases
    service.delivery = for_practice(None)
    submitted = orders("command", submit)[1]["order"]
    service.delivery = delivery
    for action in ("approve", "approve_issue"):
        assert orders("command", _at(submitted, action=action)) == blocked
    service.delivery = for_practice(None)
    approved = orders("command", _at(submitted, action="approve"))[1]["order"]
    service.delivery = delivery
    assert orders("command", _at(approved, action="issue")) == blocked
    assert not delivery.applied and not delivery.checked
    assert orders("detail", {"order_id": draft["order_id"]})[1]["order"] == approved


def test_competing_approvers_and_lost_delivery_response_reconcile_the_exact_claim(
    delivery,
    queue,
    orders,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(purchasing=True, approve_purchases=True)[0] == 200
    key = str(uuid4())
    claim = _at(queue, action="approve_issue")
    entered, release = Event(), Event()

    def block():
        entered.set()
        assert release.wait(timeout=8)

    delivery.suspend = block
    delivery.outcome = "timeout"
    with ThreadPoolExecutor(1) as worker:
        task = worker.submit(orders, "command", claim, key=key, sid=OTHER)
        try:
            assert entered.wait(timeout=4)
            # A committed claim exists before any external delivery, with no PG lock held.
            assert orders("command", claim, key=key, sid=OTHER)[1]["order"]["status"] == "sending"
            assert orders("command", claim) == (409, {"error": "stale_order"})
            assert save(expected=OTHER, revision="1", purchasing=False)[0] == 200
        finally:
            release.set()
        with pytest.raises(Forbidden):
            task.result()
    uncertain = orders("detail", {"order_id": queue["order_id"]})[1]["order"]
    assert uncertain["status"] == "uncertain" and uncertain["po_number"] is None
    assert orders("command", _at(uncertain, action="issue")) == (409, {"error": "invalid_order_transition"})
    delivery.confirm = "conflict"
    still = orders("command", _at(uncertain, action="verify"))[1]["order"]
    assert still["status"] == "uncertain"
    delivery.confirm = "verified"
    issued = orders("command", _at(still, action="verify"))[1]["order"]
    assert issued["status"] == "open" and issued["po_number"] == "002071"
    assert len(delivery.applied) == 1 and len(delivery.checked) == 2
    intent = delivery.applied[0]
    assert intent["actor_id"] == OTHER and intent["operation"] == "issue_po"
    assert intent["actor_name"] == "Employee"
    assert intent["supplier_id"] == "V1" and intent["delivery_date"] == "2089-12-31"
    assert intent["lines"][0]["price"] == "40.74"
    assert intent["lines"][0]["stock_quantity"] == "12" and intent["lines"][0]["purchase_quantity"] == "2"
    assert orders("list", {"queue": "receiving"})[1]["orders"][0]["po_number"] == "002071"
    with pytest.raises(Forbidden):
        orders("command", claim, key=key, sid=OTHER)


def test_receiving_uses_stock_units_tracks_holds_and_never_over_receives(
    delivery,
    queue,
    orders,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(receive_purchases=False)[0] == 200
    key = str(uuid4())
    command = _at(queue, action="approve_issue")
    issued = orders("command", command, key=key)[1]["order"]
    assert orders("command", command, key=key)[1]["order"] == issued
    first, second = issued["document"]["lines"]
    slip = {
        "line_id": first["line_id"],
        "stock_quantity": "3",
        "packing_slip": "S-1",
        "received_date": date.today().isoformat(),
    }
    with pytest.raises(Forbidden):
        orders("command", _at(issued, action="receive_po", receipt=slip), sid=OTHER)

    def post(order, action, receipt, reason=""):
        return orders("command", _at(order, action=action, receipt=receipt, reason=reason))

    partial = post(issued, "receive_po", slip)[1]["order"]
    assert partial["status"] == "partial" and partial["receipts"][0]["area"] == "Stores"
    assert post(partial, "receive_po", slip) == (409, {"error": "duplicate_receipt"})
    hold = slip | {"area": "Hold", "packing_slip": "S-2", "stock_quantity": "10"}
    assert post(partial, "receive_po", hold) == (409, {"error": "over_receipt"})
    assert post(partial, "receive_po", hold | {"stock_quantity": "8"}) == (409, {"error": "invalid_receipt_unit"})
    hold["stock_quantity"] = "9"
    held = post(partial, "receive_po", hold)[1]["order"]
    assert held["balances"][0]["open_quantity"] == "0" and held["balances"][0]["held_quantity"] == "9"
    release = hold | {
        "receiver_number": held["receipts"][-1]["receiver_number"],
        "area": "Stores",
        "stock_quantity": "2",
    }
    done = post(held, "accept_receipt", release)[1]["order"]
    assert done["balances"][0]["held_quantity"] == "7" and done["balances"][0]["usable_quantity"] == "5"
    assert post(done, "accept_receipt", release | {"stock_quantity": "8"}) == (409, {"error": "invalid_inspection"})
    reject = release | {"area": "Return"}
    assert post(done, "reject_receipt", reject, "Damaged") == (409, {"error": "invalid_receipt_unit"})
    rejected = post(done, "reject_receipt", reject | {"stock_quantity": "3"}, "Damaged")[1]["order"]
    assert rejected["balances"][0]["open_quantity"] == "0" and rejected["balances"][0]["held_quantity"] == "4"
    assert rejected["balances"][0]["rejected_quantity"] == "3"
    assert rejected["receipts"][-1]["debit_number"] == "000911"
    assert rejected["receipts"][-1]["receiver_number"] == release["receiver_number"]
    assert post(
        rejected, "correct_receipt", release | {"area": "Hold", "stock_quantity": "1.5"}, "Count correction"
    ) == (409, {"error": "invalid_correction"})
    complete = post(rejected, "accept_receipt", release | {"stock_quantity": "4"})[1]["order"]
    assert post(complete, "receive_po", slip | {"packing_slip": "S-3", "stock_quantity": "3"}) == (
        409,
        {"error": "over_receipt"},
    )
    final = post(complete, "receive_po", slip | {"line_id": second["line_id"], "stock_quantity": "12.25"})[1]["order"]
    assert final["status"] == "received" and len(final["receipts"]) == 6
    assert orders("list", {"queue": "receiving"})[1]["orders"] == []
    assert all(step["previous_operation_id"] == prev["operation_id"] for prev, step in pairwise(delivery.applied))
    assert len(delivery.applied) == 7


def test_reopen_split_inspection_preserves_each_verified_transfer(orders, queue, delivery, monkeypatch):  # noqa: F811
    # Earlier journals may lack a transfer reference. An unrelated document
    # number must never be shown as the reference for a different movement.
    real_result = delivery.result

    def evidence(intent, state):
        result = real_result(intent, state)
        if intent["operation"] == "receive_po":
            result["evidence"]["transfer_number"] = "Z11111"
        if intent["operation"] == "accept_receipt":
            quantity = intent["receipt"]["stock_quantity"]
            number = {"1": "R00001", "2": None, "3": "000911", "4": "X00007"}[quantity]
            if number:
                result["evidence"]["transfer_number"] = number
        return result

    monkeypatch.setattr(delivery, "result", evidence)
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    receipt = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "area": "Hold",
        "stock_quantity": "12",
        "packing_slip": "HOLD-A",
        "received_date": date.today().isoformat(),
    }
    order = orders("command", _at(issued, action="receive_po", receipt=receipt))[1]["order"]
    number = order["receipts"][0]["receiver_number"]
    for quantity in ("1", "2", "3", "4"):
        release = receipt | {"area": "Stores", "receiver_number": number, "stock_quantity": quantity}
        command = _at(order, action="accept_receipt", receipt=release)
        key = str(uuid4())
        order = orders("command", command, key=key)[1]["order"]
        assert orders("command", command, key=key)[1]["order"] == order
    saved = orders("detail", {"order_id": order["order_id"]})[1]["order"]
    assert saved == order and len(delivery.applied) == 6
    assert saved["balances"][0]["held_quantity"] == "2"
    events = saved["receipts"]
    assert {event["receiver_number"] for event in events} == {number}
    assert [e.get("transfer_number") for e in events] == [None, "R00001", None, None, "X00007"]
    assert all("transfer_number" not in events[i] for i in (0, 2, 3))


def test_declined_delivery_and_amendments_preserve_the_last_issued_revision(
    delivery,
    queue,
    orders,  # noqa: F811
    selection,  # noqa: F811
):
    delivery.outcome = "conflict"
    stopped = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    assert stopped["status"] == "approved" and stopped["po_number"] is None
    delivery.outcome = "verified"
    issued = orders("command", _at(stopped, action="issue"))[1]["order"]
    change = orders("command", _at(issued, action="revise", reason="Change delivery date"))[1]["order"]
    assert change["issued_revision"] == issued["revision"]
    changed = orders("save", selection | _at(change, delivery_date="2089-12-01"))[1]["order"]
    assert changed["document"]["delivery_date"] == "2089-12-01"
    accepted = orders("command", _at(changed, action="submit"))[1]["order"]
    revised = orders("command", _at(accepted, action="approve_issue"))[1]["order"]
    assert revised["po_number"] == "002071" and delivery.applied[-1]["operation"] == "amend_po"
    assert delivery.applied[-1]["reason"] == "Change delivery date"
    assert orders("detail", {"order_id": issued["order_id"], "revision": issued["revision"]})[1]["order"] == issued
    request = orders("command", _at(revised, action="request_cancel", reason="No longer needed"))[1]["order"]
    assert request["status"] == "submitted"
    assert len(delivery.applied) == 3
    cancelled = orders("command", _at(request, action="approve_issue"))[1]["order"]
    assert cancelled["status"] == "cancelled"
    assert delivery.applied[-1]["operation"] == "cancel_po" and delivery.applied[-1]["reason"] == "No longer needed"


def test_missing_or_stale_supplier_blocks_external_calls_but_preserves_approval(
    operations,  # noqa: F811
    delivery,
    queue,
    orders,  # noqa: F811
):
    verify = operations.purchases.supplier_lookup

    def retired_before_issue(actor, intent):
        # Preflight passed before the claim. The final generation can still lose the link.
        orders.catalog["007"]["options"][0]["selectable"] = False
        try:
            return operations.inventory.verify_purchase_supplier(actor, intent)
        finally:
            orders.catalog["007"]["options"][0]["selectable"] = True

    operations.purchases.supplier_lookup = retired_before_issue
    stopped = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    assert stopped["status"] == "approved" and stopped["history"][0]["action"] == "supplier_unavailable"
    operations.purchases.supplier_lookup = lambda actor, intent: "retired snapshot"
    stale = orders("command", _at(stopped, action="issue"))[1]["order"]
    assert stale["status"] == "approved" and delivery.applied == []
    operations.purchases.supplier_lookup = verify
    assert orders("command", _at(stale, action="issue"))[1]["order"]["status"] == "open"
    assert len(delivery.applied) == 1


def test_supplier_return_replacement_is_a_separate_reviewable_order_and_credit_needs_evidence(
    delivery,
    queue,
    orders,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(purchasing=True, approve_purchases=False)[0] == 200
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "D-1",
        "received_date": date.today().isoformat(),
        "area": "Hold",
    }
    held = orders("command", _at(issued, action="receive_po", receipt=slip))[1]["order"]
    returned = orders(
        "command",
        _at(
            held,
            action="reject_receipt",
            receipt=slip | {"receiver_number": held["receipts"][0]["receiver_number"], "area": "Return"},
            reason="Damaged",
        ),
    )[1]["order"]
    debit = returned["receipts"][-1]
    assert debit["credit"] is None and debit["replacement_order_id"] is None
    assert returned["balances"][0]["open_quantity"] == "9"
    assert len(orders("list", {"queue": "credit"})[1]["orders"]) == 1
    assert orders("list", {"queue": "drafts"})[1]["orders"] == []
    assert orders("command", _at(returned, action="replace", debit_number="009999")) == (
        409,
        {"error": "invalid_return"},
    )
    replace = _at(returned, action="replace", debit_number=debit["debit_number"])
    key = str(uuid4())
    draft = orders("command", replace, key=key)[1]["order"]
    assert orders("command", replace, key=key)[1]["order"] == draft
    assert orders("command", replace) == (409, {"error": "stale_order"})
    assert draft["status"] == "draft" and draft["po_number"] is None
    detail = draft["document"]
    assert detail["copy_of"] == returned["order_id"]
    assert detail["replacement_for"]["debit_number"] == "000911"
    assert len(detail["lines"]) == 1 and detail["lines"][0]["requested_quantity"] == "3"
    assert detail["lines"][0]["stock_quantity"] == "6" and detail["total"] == "40.74"
    edited = orders(
        "save",
        _at(
            draft,
            supplier_id="V1",
            delivery_date="2089-12-10",
            terms=detail["terms"],
            ship_to=detail["ship_to"],
            lines=[
                {
                    "part_number": "007",
                    "request_id": detail["lines"][0]["request_id"],
                    "reply_revision": "1",
                    "purchase_quantity": "1",
                }
            ],
        ),
    )[1]["order"]
    assert edited["document"]["replacement_for"] == detail["replacement_for"]
    assert edited["document"]["lines"][0]["requested_quantity"] == "3"
    assert orders("command", _at(edited, action="submit"))[1]["order"]["status"] == "submitted"
    latest = orders("detail", {"order_id": issued["order_id"]})[1]["order"]
    assert latest["receipts"][-1]["replacement_order_id"] == draft["order_id"]
    assert (
        orders("command", _at(latest, action="replace", debit_number="000911"))[1]["order"]["order_id"]
        == draft["order_id"]
    )
    assert orders("detail", {"order_id": latest["order_id"], "revision": returned["revision"]})[1]["order"] == returned
    assert len(orders("list", {"queue": "credit"})[1]["orders"]) == 1
    credit = {"resolution": "replacement_agreement", "reference": "Vendor RMA 321"}
    conflicting = _at(latest, action="resolve_credit", debit_number="000911", credit=credit)
    assert orders("command", conflicting) == (409, {"error": "replacement_active"})
    credit = {"resolution": "credit_received", "reference": "Credit 321"}
    resolve = _at(latest, action="resolve_credit", debit_number="000911", credit=credit)
    with pytest.raises(Forbidden):
        orders("command", resolve, sid=OTHER)
    resolved = orders("command", resolve)[1]["order"]
    assert resolved["receipts"][-1]["credit"] == credit
    assert resolved["balances"] == returned["balances"]
    assert orders("list", {"queue": "credit"})[1]["orders"] == []
    assert len(orders("list", {"queue": "all"})[1]["orders"]) == 2
    assert len(delivery.applied) == 3


def _issue_with_freight(send, chosen, amount="8.00"):
    draft = send("save", chosen | {"freight_override": amount})[1]["order"]
    submitted = send("command", _at(draft, action="submit"))[1]["order"]
    return send("command", _at(submitted, action="approve_issue"))[1]["order"]


def test_freight_applies_once_to_the_first_delivery_even_when_the_second_po_line_arrives_first(
    delivery,
    orders,  # noqa: F811
    selection,  # noqa: F811
):
    issued = _issue_with_freight(orders, selection)
    first, second = issued["document"]["lines"]
    assert issued["freight_summary"]["remaining"] == "8.00"
    order = issued
    for position, (line, count, slip, charge) in enumerate(
        [(second, "4", "PACK-1", "8.00"), (first, "12", "PACK-1", "0.00"), (second, "8.25", "PACK-2", "0.00")]
    ):
        receipt = {
            "line_id": line["line_id"],
            "received_date": date.today().isoformat(),
            "stock_quantity": count,
            "packing_slip": slip,
        }
        action = _at(order, action="receive_po", receipt=receipt)
        if position == 1:
            repeated_fee = action | {
                "extra_freight": {"amount": "8.00", "reviewed_shipment_total": "8.00"},
                "reason": "Same shipment as line 2",
            }
            assert orders("command", repeated_fee) == (409, {"error": "shipment_freight_changed"})
        key = str(uuid4())
        status, response = orders("command", action, key=key)
        assert status == 200, response
        order = response["order"]
        assert order["receipts"][-1]["freight_charged"] == charge
        assert order["freight_summary"]["assigned"] == "8.00"
        assert order["freight_summary"]["remaining"] == "0.00"
        assert orders("command", action, key=key)[1]["order"] == order
        assert len(delivery.applied) == position + 2
    assert order["status"] == "received"
    assert orders("detail", {"order_id": order["order_id"]})[1]["order"] == order


@pytest.mark.parametrize(
    ("approved", "equivalent", "rejected"),
    [("8.00", "8", ("7.00", "9.00")), (None, None, ("0",)), ("0", "0.00", (None,))],
)
def test_amendment_keeps_order_freight_once_a_different_line_has_been_received(
    approved,
    equivalent,
    rejected,
    delivery,
    orders,  # noqa: F811
    selection,  # noqa: F811
):
    issued = _issue_with_freight(orders, selection, approved)
    assert issued["document"]["freight"] == approved
    receipt = dict(
        line_id=issued["document"]["lines"][1]["line_id"],
        received_date=date.today().isoformat(),
        stock_quantity="4",
        packing_slip="PACK-1",
    )
    partial = orders("command", _at(issued, action="receive_po", receipt=receipt))[1]["order"]
    revise = orders("command", _at(partial, action="revise", reason="New delivery date"))[1]["order"]
    update = selection | _at(revise, delivery_date="2089-12-01")
    for amount in rejected:
        assert orders("save", update | {"freight_override": amount}) == (409, {"error": "received_freight"})
    amended = orders("save", update | {"freight_override": equivalent})[1]["order"]
    assert amended["document"]["delivery_date"] == "2089-12-01"
    assert amended["freight_summary"] == partial["freight_summary"]
    assert len(delivery.applied) == 2


def test_legacy_freight_readback_checks_identity_and_history_without_applying_a_receipt(
    delivery,
    orders,  # noqa: F811
    selection,  # noqa: F811
    users,  # noqa: F811
    monkeypatch,
):
    from book_builder.service import purchase_dispatch

    _, save, _ = users
    assert save(receive_purchases=False, prepare_purchases=True)[0] == 200
    original = purchase_dispatch._intent

    def legacy(*args):
        intent = original(*args)
        intent.pop("freight_allocation", None)
        return intent

    order = _issue_with_freight(orders, selection)
    line = order["document"]["lines"][1]
    receipt = dict(line_id=line["line_id"], stock_quantity="1", received_date=date.today().isoformat())
    with monkeypatch.context() as patch:
        patch.setattr(purchase_dispatch, "shipment_freight", lambda *_: None)
        patch.setattr(purchase_dispatch, "_intent", legacy)
        for slip in ("EARLY-1", "EARLY-2"):
            cmd = _at(order, action="receive_po", receipt=receipt | {"packing_slip": slip})
            status, response = orders("command", cmd)
            assert status == 200, response
            order = response["order"]
    assert order["freight_summary"]["assigned"] is None
    next_receipt = receipt | {"packing_slip": "NEXT"}
    assert orders("command", _at(order, action="receive_po", receipt=next_receipt)) == (
        409,
        {"error": "unverified_freight"},
    )
    first, second = [r["receiver_number"] for r in order["receipts"]]
    cmd = _at(order, action="reconcile_freight")
    charges = {first: "8.00"}
    reads = []

    def read_only(intent):
        assert intent == delivery.applied[-1]
        reads.append(intent)
        return dict(charges)

    monkeypatch.setattr(delivery, "read_freight", read_only, raising=False)
    with pytest.raises(Forbidden):
        orders("command", cmd, sid=OTHER)
    assert not reads
    for changed in ({}, {second: "-2.00"}, {second: "bad"}, {second: "0.00", "000999": "0.00"}):
        charges.clear()
        charges.update({first: "8.00", **changed})
        assert orders("command", cmd) == (409, {"error": "unverified_freight"})
    charges.pop("000999")
    key = str(uuid4())
    result = orders("command", cmd, key=key)[1]["order"]
    assert orders("command", cmd, key=key)[1]["order"] == result
    assert orders("command", cmd) == (409, {"error": "stale_order"})
    assert len(reads) == 5 and len(delivery.applied) == 3
    assert result["history"][0]["action"] == "reconcile_freight"
    assert result["balances"] == order["balances"] and result["status"] == order["status"]
    assert [r["freight_charged"] for r in result["receipts"]] == ["8.00", "0.00"]
    assert result["freight_summary"]["remaining"] == "0.00"
    earlier = orders("detail", {"order_id": order["order_id"], "revision": order["revision"]})[1]["order"]
    assert earlier == order
    later = orders("command", _at(result, action="receive_po", receipt=next_receipt))[1]["order"]
    assert later["receipts"][-1]["freight_charged"] == "0.00"
    assert later["freight_summary"]["assigned"] == "8.00"


def test_freight_invoices_match_named_receivers_and_never_post_or_reapprove(
    delivery,
    orders,  # noqa: F811
    selection,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(prepare_purchases=False, receive_purchases=True)[0] == 200
    issued = _issue_with_freight(orders, selection)
    order = issued
    for line, count in zip(issued["document"]["lines"], ("12", "12.25"), strict=True):
        receipt = dict(
            line_id=line["line_id"], received_date=date.today().isoformat(), stock_quantity=count, packing_slip="A"
        )
        order = orders("command", _at(order, action="receive_po", receipt=receipt))[1]["order"]
    assert order["status"] == "received"
    first, second = [event["receiver_number"] for event in order["receipts"]]
    invoice = dict(reference="BILL-1", amount="16", receivers=[first, second])

    def check(current, bill, reason="", **kw):
        return orders("command", _at(current, action="compare_freight", invoice=bill, reason=reason), **kw)

    with pytest.raises(Forbidden):
        check(order, invoice, sid=OTHER)
    for invalid in (["999999"], [first, first]):
        assert check(order, invoice | {"receivers": invalid}) == (409, {"error": "invoice_receivers"})
    key = str(uuid4())
    review = check(order, invoice, key=key)[1]["order"]
    assert check(order, invoice, key=key)[1]["order"] == review
    assert check(order, invoice) == (409, {"error": "stale_order"})
    saved = review["freight_summary"]["invoices"][0]
    differences = {"freight_variance_only": True, "search": "bill-1 & 007"}
    assert [entry["order_id"] for entry in orders("list", differences)[1]["orders"]] == [order["order_id"]]
    assert saved["assigned"] == "8.00" and saved["difference"] == "8.00"
    assert saved["reference"] == "BILL-1" and saved["revision"] == review["revision"]
    assert check(review, invoice | {"reference": "BILL-2"}) == (409, {"error": "invoice_receivers"})
    amend = invoice | {"supersedes": review["revision"], "amount": "8.00", "receivers": [first]}
    corrected = check(review, amend, "Corrected invoice from supplier")[1]["order"]
    assert not orders("list", {"freight_variance_only": True})[1]["orders"]
    assert check(corrected, amend, "Duplicate correction") == (409, {"error": "invoice_receivers"})
    assert check(corrected, invoice | {"reference": "bill-1", "receivers": [second]}) == (
        409,
        {"error": "invoice_receivers"},
    )
    result = check(corrected, dict(reference="BILL-2", receivers=[second], amount="0.00"))[1]["order"]
    assert [r["difference"] for r in result["freight_summary"]["invoices"]] == ["0.00", "0.00"]
    assert result["history"][2]["invoice"] == saved
    assert result["status"] == "received" and result["issued_revision"] == issued["issued_revision"]
    assert result["document"] == issued["document"] and result["receipts"] == order["receipts"]
    assert orders("detail", {"order_id": order["order_id"]})[1]["order"] == result
    assert orders("detail", {"order_id": order["order_id"], "revision": review["revision"]})[1]["order"][
        "freight_summary"
    ]["invoices"] == [saved]
    amendment = amend | {"supersedes": corrected["revision"]}
    for invalid in ({"receivers": [first, second]}, {"receivers": [second]}, {"reference": "bill-2"}):
        assert check(result, amendment | invalid, "Correct the first bill") == (409, {"error": "invoice_receivers"})
        assert orders("detail", {"order_id": order["order_id"]})[1]["order"] == result
        assert len(delivery.applied) == 3
    # One current bill has a variance. Searching by the other bill still finds this PO.
    mismatch = amend | {"amount": "4.00", "reference": "CREDIT-A", "supersedes": corrected["revision"]}
    disputed = check(result, mismatch, "Freight reduced by supplier")[1]["order"]
    assert disputed["freight_summary"]["invoices"][-1]["difference"] == "-4.00"
    assert not orders("list", differences)[1]["orders"]
    match = orders("list", differences | {"search": "bill-2 & CREDIT-A"})[1]["orders"]
    assert [entry["order_id"] for entry in match] == [order["order_id"]]
    assert len(delivery.applied) == 3


def test_vendor_charges_are_preserved_by_the_writer_and_lot_fees_block_issue(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,
    selection,  # noqa: F811
):
    lines = selection["lines"]
    orders.catalog["007"].update(purchase_unit="EA", stock_per_purchase_unit="1")
    gross = {
        "supplier_id": "V1",
        "request_id": lines[0]["request_id"],
        "lines": [
            TERMS
            | dict(
                part_number=part["part_number"],
                price="12.5",
                freight="8.50",
                discount_percent="2.5",
                tax_percent="7.125",
                valid_until=None,
                lot_charge=lot,
                expected_revision="1",
            )
            for part, lot in zip(lines, ("3.50", "3.50"), strict=True)
        ],
    }
    assert buyer("reply-batch", gross)[0] == 200
    draft = selection | dict(related_document="BLKT-729", lines=[line | dict(reply_revision="2") for line in lines])
    saved = orders("save", draft)[1]["order"]
    assert orders("command", _at(saved, action="submit")) == (409, {"error": "unsupported_lot_charge"})
    assert not delivery.applied
    gross["lines"] = [line | dict(lot_charge="0", expected_revision="2") for line in gross["lines"]]
    assert buyer("reply-batch", gross)[0] == 200
    corrected = orders("save", draft | _at(saved, lines=[line | dict(reply_revision="3") for line in lines]))[1][
        "order"
    ]
    submitted = orders("command", _at(corrected, action="submit"))[1]["order"]
    assert orders("command", _at(submitted, action="approve_issue"))[1]["order"]["status"] == "open"
    (intent,) = delivery.applied
    assert intent["freight"] == "8.50" and intent["related_document"] == "BLKT-729"
    assert all(
        line["price"] == "12.5" and line["discount_percent"] == "2.5" and line["tax_percent"] == "7.125"
        for line in intent["lines"]
    )


@pytest.mark.parametrize("with_fee", [False, True])
def test_receiver_lost_reply_can_be_verified_after_service_restart_and_another_employee_cannot_duplicate_it(
    with_fee,
    delivery,
    queue,
    orders,  # noqa: F811
    users,  # noqa: F811
    operations,  # noqa: F811
):
    from book_builder.service.purchases import ServicePurchases

    _, save, _ = users
    assert save(purchasing=True, receive_purchases=True, approve_purchases=False)[0] == 200
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "9",
        "packing_slip": "DOC-1",
        "received_date": date.today().isoformat(),
    }
    original = _at(issued, action="receive_po", receipt=slip)
    if with_fee:
        assert issued["freight_summary"]["remaining"] == "0.00"
        original.update(
            extra_freight={"amount": "4.00", "reviewed_shipment_total": "4.00"},
            reason="Approved same-day shipment",
        )
    started, release = Event(), Event()

    def hold_writer():
        started.set()
        assert release.wait(timeout=12)

    key = str(uuid4())
    recovery = {"order_id": issued["order_id"], "receipt_command_id": key}
    delivery.suspend = hold_writer
    delivery.outcome = "timeout"
    with ThreadPoolExecutor(1) as worker:
        task = worker.submit(orders, "command", original, key=key)
        try:
            assert started.wait(timeout=8)
            assert orders("command", original, sid=OTHER) == (409, {"error": "stale_order"})
            current = orders("detail", {"order_id": issued["order_id"]})[1]["order"]
            assert current["pending_operation"] == "receive_po" and current["receipts"] == []
            assert "receipt_command_id" not in current
            assert orders("detail", recovery)[1]["order"] == current | {"receipt_command_id": key}
            assert orders("detail", recovery, sid=OTHER)[1]["order"] == current
            assert orders("command", _at(current, action="receive_po", receipt=slip), sid=OTHER) == (
                409,
                {"error": "invalid_order_transition"},
            )
        finally:
            release.set()
        uncertain = task.result()[1]["order"]
    assert uncertain["status"] == "uncertain" and uncertain["receipts"] == []

    # Fresh service and delivery objects, same PostgreSQL journal and external evidence.
    restart = ServicePurchases(
        operations.purchases.store.database,
        source_instance=operations.source_instance,
        supplier_lookup=lambda *_: pytest.fail("A verification must not issue another command"),
    )
    external = QualifiedWriter()
    external.applied = list(delivery.applied)
    restart.delivery = external
    operations.purchases = restart
    restored = orders("command", original, key=key)[1]["order"]
    assert restored == uncertain
    assert orders("detail", recovery)[1]["order"] == uncertain | {"receipt_command_id": key}
    verified = orders("command", _at(restored, action="verify"), sid=OTHER)[1]["order"]
    assert verified["status"] == "partial"
    assert verified["receipts"][0]["freight_charged"] == ("4.00" if with_fee else "0.00")
    assert verified["freight_summary"]["remaining"] == "0.00"
    assert verified["freight_summary"]["extra"] == ("4.00" if with_fee else "0.00")
    assert len(verified["receipts"]) == 1 and verified["receipts"][0]["packing_slip"] == "DOC-1"
    assert verified["balances"][0]["open_quantity"] == "3"
    assert verified["balances"][0]["usable_quantity"] == "9"
    assert orders("command", _at(verified, action="receive_po", receipt=slip)) == (409, {"error": "duplicate_receipt"})
    assert orders("command", original, key=key)[1]["order"] == verified
    assert "command_id" not in verified["receipts"][0]
    assert orders("detail", recovery, sid=OTHER)[1]["order"] == verified
    assert orders("detail", recovery | {"receipt_command_id": str(uuid4())})[1]["order"] == verified
    mine = orders("detail", recovery)[1]["order"]
    assert mine["receipts"] == [verified["receipts"][0] | {"command_id": key}]
    assert external.applied == delivery.applied and external.checked == [delivery.applied[1]]


def test_no_charge_replacement_agreement_does_not_start_a_second_paid_replacement(
    queue,
    orders,  # noqa: F811
    delivery,  # noqa: F811
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "DOC-2",
        "received_date": date.today().isoformat(),
        "area": "Hold",
    }
    held = orders("command", _at(issued, action="receive_po", receipt=slip))[1]["order"]
    reject = slip | {"area": "Return", "receiver_number": held["receipts"][0]["receiver_number"]}
    returned = orders("command", _at(held, action="reject_receipt", reason="Failed inspection", receipt=reject))[1][
        "order"
    ]
    credit = {"resolution": "replacement_agreement", "reference": "RMA-42"}
    settled = orders("command", _at(returned, action="resolve_credit", debit_number="000911", credit=credit))[1][
        "order"
    ]
    assert orders("command", _at(settled, action="replace", debit_number="000911")) == (
        409,
        {"error": "replacement_agreed"},
    )
    assert orders("list", {"queue": "drafts"})[1]["orders"] == []
    assert len(delivery.applied) == 3


def test_correction_must_leave_a_balance_on_the_latest_unprocessed_hold(delivery, queue, orders):  # noqa: F811
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    line = issued["document"]["lines"][0]
    hold = {
        "line_id": line["line_id"],
        "stock_quantity": "6",
        "packing_slip": "H-1",
        "received_date": date.today().isoformat(),
        "area": "Hold",
    }

    def post(order, action, receipt):
        return orders("command", _at(order, action=action, receipt=receipt, reason="Count correction"))

    original = post(issued, "receive_po", hold)[1]["order"]
    first = hold | {"receiver_number": original["receipts"][0]["receiver_number"]}
    assert post(original, "correct_receipt", first) == (409, {"error": "invalid_correction"})
    assert post(original, "correct_receipt", first | {"stock_quantity": "1"}) == (
        409,
        {"error": "invalid_receipt_unit"},
    )
    assert len(delivery.applied) == 2
    newer = post(original, "receive_po", hold | {"packing_slip": "H-2"})[1]["order"]
    second = first | {
        "receiver_number": newer["receipts"][-1]["receiver_number"],
        "packing_slip": "H-2",
        "stock_quantity": "3",
    }
    assert newer["balances"][0]["holds"][0]["correction_block"] == "later_receipt"
    assert post(newer, "correct_receipt", first | {"stock_quantity": "3"}) == (409, {"error": "invalid_correction"})
    corrected = post(newer, "correct_receipt", second)[1]["order"]
    balance = corrected["balances"][0]
    assert balance["open_quantity"] == "3" and balance["held_quantity"] == "9"
    assert balance["holds"][1]["correction_block"] == "hold_processed"
    assert post(corrected, "correct_receipt", second | {"stock_quantity": "1.5"}) == (
        409,
        {"error": "invalid_correction"},
    )
    latest = post(corrected, "receive_po", hold | {"packing_slip": "H-3", "stock_quantity": "3"})[1]["order"]
    last = second | {
        "receiver_number": latest["receipts"][-1]["receiver_number"],
        "packing_slip": "H-3",
        "stock_quantity": "1.5",
    }
    released = post(latest, "accept_receipt", last | {"area": "Stores"})[1]["order"]
    assert post(released, "correct_receipt", last | {"stock_quantity": "0.6"}) == (409, {"error": "invalid_correction"})
    assert len(delivery.applied) == 6


def test_latest_check_crosses_orders_without_invalidating_existing_receipts_on_supplier_retirement(
    queue,
    orders,  # noqa: F811
    selection,  # noqa: F811
    delivery,
    operations,  # noqa: F811
    monkeypatch,
):
    def command(order, action, **payload):
        response = orders("command", _at(order, action=action, **payload))
        assert response[0] == 200, response
        return response[1]["order"]

    issued = command(queue, "approve_issue")
    repeat = orders("save", selection | dict(copy_of=issued["order_id"]))[1]["order"]
    second = command(command(repeat, "submit"), "approve_issue")
    orders.catalog["007"]["options"][0]["selectable"] = False

    def no_review(*_):
        pytest.fail("Receiving previously issued goods must not require a new quote award")

    monkeypatch.setattr(operations.purchases, "supplier_lookup", no_review)
    hold = dict(
        line_id=issued["document"]["lines"][0]["line_id"],
        packing_slip="A",
        received_date=date.today().isoformat(),
        stock_quantity="6",
        area="Hold",
    )
    first = command(issued, "receive_po", receipt=hold)
    assert "correction_block" not in first["balances"][0]["holds"][0]
    after_other_part = command(
        second,
        "receive_po",
        receipt=hold | dict(line_id=second["document"]["lines"][1]["line_id"], packing_slip="B", area="Stores"),
    )
    assert orders("detail", dict(order_id=first["order_id"]))[1]["order"] == first
    command(
        after_other_part,
        "receive_po",
        receipt=hold | dict(line_id=second["document"]["lines"][0]["line_id"], packing_slip="C", area="Stores"),
    )
    current = orders("detail", dict(order_id=first["order_id"]))[1]["order"]
    assert current["balances"][0]["holds"][0]["correction_block"] == "later_receipt"
    assert orders("detail", dict(order_id=first["order_id"], revision=first["revision"]))[1]["order"] == first
    subtract = hold | dict(receiver_number=first["receipts"][0]["receiver_number"], stock_quantity="3")
    assert orders("command", _at(first, action="correct_receipt", receipt=subtract, reason="Recount")) == (
        409,
        {"error": "invalid_correction"},
    )
    released = command(first, "accept_receipt", receipt=subtract | dict(area="Stores"))
    assert released["balances"][0]["usable_quantity"] == "3" and len(delivery.applied) == 6

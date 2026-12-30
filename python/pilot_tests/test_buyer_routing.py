"""Three signed employee sessions and a fourth with no approval access."""

from datetime import date
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_limits import limit, priced  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import MANAGER, MANAGER_NAME, OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def options(send, order, *, sid=ADMIN.sid):
    response = send("detail", {"order_id": order["order_id"], "approvers_for": order["revision"]}, sid=sid)
    assert response[0] == 200, response
    return response[1]["approval_choices"]


def route(send, order, *, key=None):
    available = options(send, order)
    (employee,) = available["people"]
    chosen = {"key": employee["key"], "through": available["today"]}
    cmd = _at(order, action="route_approval", substitute=chosen, reason="Coverage through day end")
    status, result = send("command", cmd, sid=ADMIN.sid, key=key)
    assert status == 200, result
    return cmd, result["order"]


def test_routing_is_independent_of_preparation_and_does_not_grant_permission(
    orders,  # noqa: F811
    users,  # noqa: F811
    limit,  # noqa: F811
    priced,  # noqa: F811
    delivery,  # noqa: F811
):
    _, save, _ = users
    save(MANAGER_NAME, purchasing=True, approve_purchases=False)
    submitted = priced()
    limit("99.99")
    with pytest.raises(Forbidden):
        options(orders, submitted, sid=MANAGER)
    assert options(orders, submitted, sid=OPERATOR.sid)["unavailable"] == "segregation"
    denied = options(orders, submitted)
    assert denied["unavailable"] == "none" and not denied["people"]
    assert orders("detail", {"order_id": submitted["order_id"]})[1]["order"] == submitted
    limit("100")
    key = str(uuid4())
    cmd, routed = route(orders, submitted, key=key)
    assert orders("command", cmd, sid=ADMIN.sid, key=key)[1]["order"] == routed
    assert routed["status"] == "submitted" and routed["document"] == submitted["document"]
    assignment = routed["approval_route"]
    assert assignment["substitute"] == "Employee" and not assignment["assigned_to_me"]
    assert OTHER not in str(routed)
    page = orders("list", {"queue": "approval"}, sid=OTHER)[1]
    assert page["orders"][0]["approval_route"]["assigned_to_me"]
    assert orders("command", _at(routed, action="approve"), sid=OTHER) == (409, {"error": "approval_route_changed"})
    delegated = _at(routed, action="approve_issue", acting_for=routed["revision"])
    assert orders("command", delegated, sid=ADMIN.sid) == (409, {"error": "approval_route_changed"})
    with pytest.raises(Forbidden):
        orders("command", delegated, sid=MANAGER)
    assert not delivery.applied
    decision_key = str(uuid4())
    status, reply = orders("command", delegated, sid=OTHER, key=decision_key)
    assert status == 200, reply
    approved = reply["order"]
    assert approved["status"] == "open" and not approved.get("approval_route")
    decision = next(event for event in approved["history"] if event["action"] == "approve_issue")
    assert decision["actor"] == "Employee" and decision["assignment"]["revision"] == routed["revision"]
    assert orders("command", delegated, sid=OTHER, key=decision_key)[1]["order"] == approved
    assert len(delivery.applied) == 1 and "assignment" not in delivery.applied[0]
    frozen = orders("detail", {"order_id": routed["order_id"], "revision": routed["revision"]})[1]["order"]
    assert frozen["history"][0]["assignment"] == decision["assignment"]
    assert frozen["status"] == "submitted"


def test_paid_replacement_author_cannot_assign_or_substitute_after_another_buyer_submits(
    orders,  # noqa: F811
    queue,  # noqa: F811
    selection,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(purchasing=True, prepare_purchases=True, approve_purchases=True)[0] == 200

    def act(order, action, *, sid=OPERATOR.sid, **changes):
        status, reply = orders("command", _at(order, action=action, **changes), sid=sid)
        assert status == 200, reply
        return reply["order"]

    issued = act(queue, "approve_issue")
    receipt = dict(
        line_id=issued["document"]["lines"][0]["line_id"],
        stock_quantity="3",
        packing_slip="HOLD-A",
        received_date=date.today().isoformat(),
        area="Hold",
    )
    held = act(issued, "receive_po", receipt=receipt)
    returned = act(
        held,
        "reject_receipt",
        reason="Damaged",
        receipt=receipt | dict(area="Return", receiver_number=held["receipts"][0]["receiver_number"]),
    )
    draft = act(returned, "replace", debit_number=returned["receipts"][-1]["debit_number"], sid=OTHER)
    line = selection["lines"][0] | {"purchase_quantity": "1"}
    edited = orders("save", selection | _at(draft, lines=[line]))[1]["order"]
    submitted = act(edited, "submit")
    assert options(orders, submitted, sid=OTHER)["unavailable"] == "segregation"
    assert options(orders, submitted)["unavailable"] == "none"


def test_expired_and_unqualified_substitutes_leave_the_proposal_pending(
    orders,  # noqa: F811
    limit,  # noqa: F811
    priced,  # noqa: F811
    delivery,  # noqa: F811
    monkeypatch,
):
    monkeypatch.setattr("book_builder.service.purchase_routing.planning_as_of_date", lambda: "2026-12-24")
    limit("100")
    _, routed = route(orders, priced())
    decision = _at(routed, action="approve", acting_for=routed["revision"])
    monkeypatch.setattr("book_builder.service.purchase_routing.planning_as_of_date", lambda: "2026-12-25")
    assert orders("command", decision, sid=OTHER) == (409, {"error": "approval_route_expired"})
    assert orders("detail", {"order_id": routed["order_id"]}, sid=OTHER)[1]["order"]["approval_route"]["expired"]
    _, updated = route(orders, routed)
    assert orders("command", decision, sid=OTHER) == (409, {"error": "stale_order"})
    limit("99.99")
    new = _at(updated, action="approve_issue", acting_for=updated["revision"])
    assert orders("command", new, sid=OTHER) == (409, {"error": "above_approval_limit"})
    stop = _at(updated, action="withdraw_approval_route", reason="Backup unavailable")
    withdrawn = orders("command", stop, sid=ADMIN.sid)[1]["order"]
    assert withdrawn["status"] == "submitted" and not withdrawn.get("approval_route")
    assert not delivery.applied


def test_permission_changes_during_supplier_review_cannot_issue_or_leave_a_second_approval(
    orders,  # noqa: F811
    limit,  # noqa: F811
    priced,  # noqa: F811
    operations,  # noqa: F811
    delivery,  # noqa: F811
    monkeypatch,
):
    limit("100")
    _, routed = route(orders, priced())
    previous = operations.purchases.supplier_lookup

    def change_limit(actor, intent):
        limit("99.99")
        return previous(actor, intent)

    monkeypatch.setattr(operations.purchases, "supplier_lookup", change_limit)
    action = _at(routed, action="approve_issue", acting_for=routed["revision"])
    status, result = orders("command", action, sid=OTHER)
    assert status == 200, result
    order = result["order"]
    assert order["status"] == "submitted" and not order["po_number"]
    assert not delivery.applied

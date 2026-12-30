"""Cross-workflow checks on signed requests to a detached service with a synthetic writer."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_buyer_routing import route
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_limits import limit, priced  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_purchase_replacements import _arrival
from pilot_tests.test_quote_competition import VENDOR, draft, reply
from pilot_tests.test_quote_split import CHARGES, FIRST, SECOND, allocation
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import MANAGER, MANAGER_NAME, OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def _result(response):
    status, data = response
    assert status == 200, data
    return data["order"]


def _reject_two(send, submitted):
    issued = _result(send("command", _at(submitted, action="approve_issue")))
    arrival = _arrival(issued, "TEST-PACK", "2", "Hold")
    held = _result(send("command", arrival))
    rejection = arrival["receipt"] | {"area": "Return", "receiver_number": held["receipts"][-1]["receiver_number"]}
    return _result(send("command", _at(held, action="reject_receipt", receipt=rejection, reason="Damaged")))


def test_replacing_a_return_does_not_block_the_second_supplier_or_allow_a_third_award(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
):
    orders.catalog["007"]["options"].append(VENDOR | {"selectable": True})
    first, second = buyer("create-batch", {"requests": [FIRST, SECOND]})[1]["request_ids"]
    for quote, vendor in [(first, "V1"), (second, "V2")]:
        reply(buyer, quote, vendor, price="12", units_per_pack="1", **CHARGES)
    plan = allocation(first, second)
    status, result = orders("save", plan)
    assert status == 200, result
    a = result["order"]
    b = _result(orders("detail", {"order_id": result["split_order_id"]}))
    submitted = _result(orders("command", _at(a, action="submit")))
    returned = _reject_two(orders, submitted)
    paid = _result(orders("command", _at(returned, action="replace", debit_number="000911")))
    line = paid["document"]["lines"][0]
    assert line["requested_quantity"] == "2" and not line.get("split_award")
    updated = _result(orders("save", draft(second, "V2") | _at(b, freight_override="5")))
    submitted_b = _result(orders("command", _at(updated, action="submit")))
    assert submitted_b["document"]["lines"][0]["stock_quantity"] == "4"
    copy = draft(first, "V1") | {"copy_of": paid["order_id"]}
    assert orders("save", copy) == (409, {"error": "quote_already_ordered"})
    assert orders("save", draft(first, "V1")) == (409, {"error": "quote_already_ordered"})
    assert orders("save", plan) == (409, {"error": "quote_already_ordered"})
    assert len(delivery.applied) == 3


def test_return_evidence_cannot_silently_drop_the_assigned_approver(
    orders,  # noqa: F811
    priced,  # noqa: F811
    limit,  # noqa: F811
    delivery,  # noqa: F811
):
    limit("100")
    returned = _reject_two(orders, priced())
    cancel = _result(orders("command", _at(returned, action="request_cancel", reason="Close remaining balance")))
    _, routed = route(orders, cancel)
    assert orders("command", _at(routed, action="replace", debit_number="000911")) == (
        409,
        {"error": "approval_route_pending"},
    )
    current = _result(orders("detail", {"order_id": cancel["order_id"]}))
    assert current["revision"] == routed["revision"] and current["approval_route"] == routed["approval_route"]
    assert orders("command", _at(current, action="approve"), sid=OTHER) == (
        409,
        {"error": "approval_route_changed"},
    )
    assert orders("list", {"queue": "drafts"})[1]["orders"] == []
    stop = _at(current, action="withdraw_approval_route", reason="Record a replacement first")
    withdrawn = _result(orders("command", stop, sid=ADMIN.sid))
    assert _result(orders("command", _at(withdrawn, action="replace", debit_number="000911")))["status"] == "draft"


def test_verification_attention_and_its_queue_follow_the_original_operation_grant(
    users,  # noqa: F811
    orders,  # noqa: F811
    priced,  # noqa: F811
    delivery,  # noqa: F811
):
    send, save, _ = users
    assert save(purchasing=True, approve_purchases=False, receive_purchases=True)[0] == 200
    assert save(MANAGER_NAME, purchasing=True, approve_purchases=True, receive_purchases=False)[0] == 200

    def check(sid, target):
        code, result = send("/workspace/lookup", sid, body={"identifier": ""})
        assert code == 200
        counts = {row["queue"]: row["count"] for row in result["attention"]}
        assert counts.get("follow_up", 0) == target
        status, listing = orders("list", {"queue": "follow_up"}, sid=sid)
        assert status == 200 and len(listing["orders"]) == target

    delivery.outcome = "unknown"
    pending = _result(orders("command", _at(priced(), action="approve_issue")))
    assert pending["status"] == "uncertain"
    check(OTHER, 0)
    check(MANAGER, 1)
    issued = _result(orders("command", _at(pending, action="verify")))
    assert issued["status"] == "open"
    check(MANAGER, 0)
    waiting = _result(orders("command", _arrival(issued, "SLIP-A", "1")))
    assert waiting["status"] == "uncertain"
    check(OTHER, 1)
    check(MANAGER, 0)
    assert len(delivery.applied) == 2


def test_distinct_buyer_approver_and_receiver_recover_one_partial_receipt(
    users,  # noqa: F811
    orders,  # noqa: F811
    priced,  # noqa: F811
    delivery,  # noqa: F811
):
    _, save, _ = users
    assert len({OPERATOR.sid, MANAGER, OTHER}) == 3
    grants = dict(purchasing=True, prepare_purchases=False)
    assert save(**grants, approve_purchases=False, receive_purchases=True)[0] == 200
    assert save(MANAGER_NAME, **grants, approve_purchases=True, receive_purchases=False)[0] == 200

    submitted = priced()  # OPERATOR quotes, saves and submits one line for 10 EA.
    issue = _at(submitted, action="approve_issue")
    with pytest.raises(Forbidden):
        orders("command", issue, sid=OTHER)
    issued = _result(orders("command", issue, sid=MANAGER))
    assert issued["status"] == "open" and issued["order_id"] == submitted["order_id"]
    (line,) = issued["document"]["lines"]
    assert (line["stock_quantity"], line["stock_unit"]) == ("10", "EA")
    arrival = _arrival(issued, "SLIP-5", "5")
    with pytest.raises(Forbidden):
        orders("command", arrival, sid=MANAGER)

    delivery.outcome = "timeout"  # The synthetic writer commits before losing the reply.
    key = str(uuid4())
    pending = _result(orders("command", arrival, sid=OTHER, key=key))
    assert pending["status"] == "uncertain" and pending["receipts"] == []
    lookup = {"order_id": issued["order_id"], "receipt_command_id": key}
    assert "receipt_command_id" not in _result(orders("detail", lookup, sid=OPERATOR.sid))
    mine = _result(orders("detail", lookup, sid=OTHER))
    assert mine == pending | {"receipt_command_id": key}

    verified = _result(orders("command", _at(mine, action="verify"), sid=OTHER))
    assert verified["status"] == "partial" and verified["order_id"] == submitted["order_id"]
    recovered = _result(orders("detail", lookup, sid=OTHER))
    assert _result(orders("detail", lookup, sid=OTHER)) == recovered
    (receipt,) = recovered["receipts"]
    assert (arrival["receipt"] | {"command_id": key, "operation": "receive_po"}).items() <= receipt.items()
    (balance,) = recovered["balances"]
    assert balance["line_id"] == line["line_id"]
    assert (balance["usable_quantity"], balance["open_quantity"]) == ("5", "5")
    assert [(entry["operation"], entry["actor_id"]) for entry in delivery.applied] == [
        ("issue_po", MANAGER),
        ("receive_po", OTHER),
    ]
    assert delivery.checked == [delivery.applied[1]]

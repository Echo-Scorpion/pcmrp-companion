"""Two signed buyers, one issued line and a supplier's dated quantities."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier
from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, TERMS, buyer  # noqa: F401


@pytest.fixture
def issued_ten(buyer, orders, delivery):  # noqa: F811
    request = REQUEST | {"lines": [REQUEST["lines"][0] | {"quantity": "10"}]}
    number = buyer("create", request)[1]["request"]["request_id"]
    offer = TERMS | dict(
        request_id=number, part_number="007", supplier_id="V1", expected_revision=None, valid_until=None
    )
    assert buyer("reply", offer)[0] == 200
    line = dict(request_id=number, part_number="007", reply_revision="1", expected_date="2090-01-04")
    selection = dict(supplier_id="V1", lines=[line], terms="Net 30", ship_to="Stores", delivery_date="2090-01-08")
    draft = orders("save", selection)[1]["order"]
    review = orders("command", _at(draft, action="submit"))[1]["order"]
    status, result = orders("command", _at(review, action="approve_issue"))
    assert status == 200 and result["supports_split_promises"] is True
    issued = result["order"]
    assert issued["balances"][0]["open_quantity"] == "10" and issued["status"] == "open"
    return issued, selection


def promise(order, first="6", second="4"):
    line = order["document"]["lines"][0]["line_id"]
    return {
        "reference": "AC-10",
        "acknowledged_on": date.today().isoformat(),
        "promised_date": None,
        "tracking": "",
        "lines": [],
        "split_promises": [
            {"line_id": line, "promised_date": "2090-01-03", "stock_quantity": first},
            {"line_id": line, "promised_date": "2090-01-06", "stock_quantity": second},
        ],
    }


def acknowledge(order, evidence):
    return _at(order, action="acknowledge", confirmation=evidence)


def receive(order, count):
    slip = dict(
        line_id=order["document"]["lines"][0]["line_id"],
        stock_quantity=count,
        packing_slip="SLIP-" + count,
        received_date=date.today().isoformat(),
    )
    return _at(order, action="receive_po", receipt=slip)


def test_split_history_survives_partial_and_final_receipts_without_allocating_a_delivery(
    orders,  # noqa: F811
    issued_ten,
    delivery,  # noqa: F811
):
    issued, _ = issued_ten
    evidence = promise(issued)
    action = acknowledge(issued, evidence)
    key = str(uuid4())
    status, result = orders("command", action, key=key)
    assert status == 200
    confirmed = result["order"]
    assert confirmed["confirmation"] == confirmed["history"][0]["confirmation"] == evidence
    assert confirmed["document"] == issued["document"] and confirmed["balances"] == issued["balances"]
    assert orders("list", {"search": "AC-10"})[1]["orders"][0]["confirmation"] == evidence
    assert orders("list", {"awaiting_confirmation": True})[1]["orders"] == []
    assert orders("command", action, key=key)[1] == result
    changed = acknowledge(issued, promise(issued, "5", "5"))
    assert orders("command", changed, key=key) == (409, {"error": "changed_command"})
    assert [entry["operation"] for entry in delivery.applied] == ["issue_po"]

    partial = orders("command", receive(confirmed, "3"))[1]["order"]
    assert partial["status"] == "partial" and partial["balances"][0]["open_quantity"] == "7"
    assert partial["confirmation"] == evidence
    assert orders("command", action, key=key)[1]["order"] == partial
    assert orders("command", acknowledge(confirmed, evidence)) == (409, {"error": "stale_order"})
    assert orders("command", acknowledge(partial, evidence)) == (409, {"error": "invalid_split_quantity"})
    updated = promise(partial, "2.125", "4.875") | {"reference": "AC-7"}
    revised = orders("command", acknowledge(partial, updated))[1]["order"]
    assert revised["confirmation"] == updated
    assert revised["balances"] == partial["balances"] and revised["receipts"] == partial["receipts"]
    final = orders("command", receive(revised, "7"))[1]["order"]
    assert final["status"] == "received" and final["balances"][0]["open_quantity"] == "0"
    assert final["confirmation"] == updated and final["document"] == issued["document"]
    assert orders("command", acknowledge(final, updated)) == (409, {"error": "invalid_order_transition"})
    prior = {"order_id": confirmed["order_id"], "revision": confirmed["revision"]}
    assert orders("detail", prior)[1]["order"] == confirmed
    assert [event["confirmation"] for event in final["history"] if event["action"] == "acknowledge"] == [
        updated,
        evidence,
    ]
    assert [entry["operation"] for entry in delivery.applied] == ["issue_po", "receive_po", "receive_po"]


def test_correction_then_replacement_preserves_review_even_with_same_open_balance(orders, issued_ten):  # noqa: F811
    issued, _ = issued_ten
    request = receive(issued, "4")
    request["receipt"]["area"] = "Hold"
    held = orders("command", request)[1]["order"]
    evidence = promise(held, "4", "2")
    confirmed = orders("command", acknowledge(held, evidence))[1]["order"]
    assert confirmed["balances"][0]["open_quantity"] == "6"
    assert not confirmed.get("split_review_lines")
    same = promise(held, "4.00", "2.0000")
    same["split_promises"].reverse()
    assert orders("command", acknowledge(confirmed, same)) == (409, {"error": "unchanged_confirmation"})
    adjust = request["receipt"] | {"receiver_number": held["receipts"][0]["receiver_number"], "stock_quantity": "2"}
    recount = _at(confirmed, action="correct_receipt", receipt=adjust, reason="Confirm on recount")
    corrected = orders("command", recount)[1]["order"]
    assert corrected["balances"][0]["open_quantity"] == "8"
    newer = orders("command", receive(corrected, "2"))[1]["order"]
    assert newer["balances"][0]["open_quantity"] == "6"
    assert newer["split_review_lines"] == [held["balances"][0]["line_id"]]
    assert newer["confirmation"] == evidence
    confirmed_again = orders("command", acknowledge(newer, evidence))[1]["order"]
    assert not confirmed_again.get("split_review_lines")
    assert orders("command", acknowledge(confirmed_again, evidence)) == (409, {"error": "unchanged_confirmation"})
    saved = orders("detail", {"order_id": newer["order_id"], "revision": newer["revision"]})[1]["order"]
    assert saved == newer


def test_competing_confirmations_allow_one_revision_and_require_a_split_aware_edit(
    orders,  # noqa: F811
    issued_ten,
    users,  # noqa: F811
    delivery,  # noqa: F811
):
    issued, _ = issued_ten
    first = promise(issued)
    second = promise(issued, "5.5", "4.5") | {"reference": "AC-OTHER"}
    together = Barrier(2, timeout=10)

    def submit(evidence, sid):
        together.wait()
        return orders("command", acknowledge(issued, evidence), sid=sid)

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(submit, first, OPERATOR.sid)
        results = [submit(second, ADMIN.sid), pending.result()]
    assert sorted(status for status, _ in results) == [200, 409]
    assert next(result for status, result in results if status == 409) == {"error": "stale_order"}
    current = next(result["order"] for status, result in results if status == 200)
    assert current["confirmation"] in (first, second)
    legacy = dict(reference="AC-REVISED", acknowledged_on=date.today().isoformat(), promised_date="2090-01-08")
    assert orders("command", acknowledge(current, legacy)) == (409, {"error": "split_promise_required"})
    _, permissions, _ = users
    assert permissions(prepare_purchases=False, receive_purchases=True)[0] == 200
    explicit = acknowledge(current, legacy | {"split_promises": []})
    with pytest.raises(Forbidden):
        orders("command", explicit, sid=OTHER)
    assert orders("detail", {"order_id": current["order_id"]})[1]["order"] == current
    simple = orders("command", explicit)[1]["order"]
    assert simple["confirmation"]["split_promises"] == [] and simple["confirmation"]["promised_date"] == "2090-01-08"
    assert simple["history"][1]["confirmation"] == current["confirmation"]
    assert len(delivery.applied) == 1


def test_split_stays_with_the_issued_dates_while_a_proposal_is_pending(orders, issued_ten, delivery):  # noqa: F811
    issued, selection = issued_ten
    evidence = promise(issued)
    duplicate = promise(issued)
    duplicate["split_promises"][1]["promised_date"] = "2090-01-03"
    conflicting = evidence | {
        "lines": [{k: v for k, v in evidence["split_promises"][0].items() if k != "stock_quantity"}]
    }
    for invalid in (duplicate, conflicting):
        assert orders("command", acknowledge(issued, invalid)) == (409, {"error": "invalid_confirmation"})
    confirmed = orders("command", acknowledge(issued, evidence))[1]["order"]
    change = orders("command", _at(confirmed, action="revise", reason="Review the part date"))[1]["order"]
    revised = selection | _at(change, lines=[selection["lines"][0] | {"expected_date": "2090-01-07"}])
    proposal = orders("save", revised)[1]["order"]
    assert proposal["issued_document"] == issued["document"] and proposal["confirmation"] == evidence
    assert proposal["document"]["lines"][0]["expected_date"] == "2090-01-07"
    assert orders("command", acknowledge(proposal, evidence)) == (409, {"error": "invalid_order_transition"})
    review = orders("command", _at(proposal, action="submit"))[1]["order"]
    amended = orders("command", _at(review, action="approve_issue"))[1]["order"]
    assert amended["confirmation"] is None and amended["balances"] == issued["balances"]
    assert orders("list", {"awaiting_confirmation": True})[1]["orders"][0]["order_id"] == issued["order_id"]
    prior = {"order_id": issued["order_id"], "revision": confirmed["revision"]}
    assert orders("detail", prior)[1]["order"] == confirmed
    assert [entry["operation"] for entry in delivery.applied] == ["issue_po", "amend_po"]

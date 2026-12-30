"""Independent service selections for an issued balance and an agreement."""

from functools import partial
from uuid import uuid4

import pytest

from pilot_tests.test_buyer_schedule import position, publish, review  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_blankets import _release, _result
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_purchase_split_promises import receive
from pilot_tests.test_quote_competition import draft, reply
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, buyer  # noqa: F401


@pytest.fixture
def publish_units(publish):  # noqa: F811
    return partial(publish, unit="EA", per=1)


@pytest.fixture
def select_unit(buyer, orders):  # noqa: F811
    orders.catalog["COMP"] = orders.catalog["007"].copy()

    def create(quantity):
        component = REQUEST["lines"][0] | {"part_number": "COMP", "quantity": str(quantity)}
        quote = buyer("create", {"lines": [component], "suppliers": REQUEST["suppliers"][:1]})[1]["request"]
        reply(buyer, quote["request_id"], "V1", "COMP", price="10")
        return draft(quote["request_id"], "V1", "COMP")

    return create


def submit(orders, selection):  # noqa: F811
    saved = _result(orders("save", selection))
    return _result(orders("command", _at(saved, action="submit")))


def test_change_preview_preserves_receivers_and_rechecks_current_plan_before_issue(
    orders,  # noqa: F811
    delivery,  # noqa: F811
    select_unit,
    publish_units,
    position,  # noqa: F811
):
    selection = select_unit(10)
    issued = _result(orders("command", _at(submit(orders, selection), action="approve_issue")))
    partial = _result(orders("command", receive(issued, "4")))
    assert partial["balances"][0]["open_quantity"] == "6"
    requested = ((4, "01/02/2090"), (5, "01/03/2090"))
    publish_units(ordered=10, received=4, requirements=requested)
    original, incoming = position()
    assert incoming == [("2089-12-31", 6)] and original["result"]["on_hand"] == 4
    assert original["result"]["open_purchase_supply"] == 6 and original["result"]["net_needed"] == 0
    change = _result(orders("command", _at(partial, action="revise", reason="Reduce remaining order")))
    revised = selection["lines"][0] | {"purchase_quantity": "7"}
    proposal = submit(orders, selection | _at(change, lines=[revised]))
    status, page = orders("detail", review(proposal, "change"))
    assert status == 200, page
    impact = page["planning_review"]
    (line,) = impact["lines"]
    assert (line["open_before"], line["open_after"]) == ("6", "3")
    (later,) = line["risks"]
    assert later["sales_order"] == "SO2" and later["need_by"] == "2090-01-03"
    assert (later["short_before"], later["short_after"]) == ("0", "2")
    assert proposal["receipts"] == partial["receipts"]
    assert position()[1] == incoming
    post = _at(proposal, action="approve_issue", planning_token=impact["token"])
    publish_units(ordered=10, received=4, requirements=(*requested, (1, "01/05/2090")))
    assert orders("command", post) == (409, {"error": "planning_changed"})
    assert len(delivery.applied) == 2
    current = orders("detail", review(proposal, "change"))[1]["planning_review"]
    post["planning_token"] = current["token"]
    key = str(uuid4())
    changed = _result(orders("command", post, key=key))
    assert orders("command", post, key=key)[1]["order"] == changed
    assert delivery.applied[-1]["operation"] == "amend_po" and len(delivery.applied) == 3
    assert changed["receipts"] == partial["receipts"] and changed["balances"][0]["open_quantity"] == "3"
    assert position()[1] == incoming
    missing = orders("detail", review(changed, "cancel"))[1]["planning_review"]
    assert missing["matched"] is False and not missing["lines"]
    publish_units(ordered=7, received=4, requirements=requested)
    stale = _at(changed, action="request_cancel", reason="Request closure", planning_token=missing["token"])
    assert orders("command", stale) == (409, {"error": "planning_changed"})
    cancellation = orders("detail", review(changed, "cancel"))[1]["planning_review"]
    assert cancellation["lines"][0]["open_after"] == "0"
    assert cancellation["lines"][0]["risks"][0]["short_after"] == "5"
    request = _at(changed, action="request_cancel", reason="Request closure", planning_token=cancellation["token"])
    pending = _result(orders("command", request))
    assert position()[1] == [("2089-12-31", 3)]
    preview = orders("detail", review(pending, "change"))[1]["planning_review"]
    assert preview["lines"] == cancellation["lines"]
    cancel = _at(pending, action="approve_issue", planning_token=preview["token"])
    closed = _result(orders("command", cancel))
    assert closed["status"] == "cancelled" and closed["receipts"] == partial["receipts"]
    assert delivery.applied[-1]["operation"] == "cancel_po" and len(delivery.applied) == 4


def test_reopening_a_received_line_keeps_its_receipt_and_requires_a_current_manual_check(
    buyer,  # noqa: F811
    orders,  # noqa: F811
    delivery,  # noqa: F811
    publish_units,
    position,  # noqa: F811
):
    orders.catalog["COMP"] = orders.catalog["007"].copy()
    lines = [
        REQUEST["lines"][0] | dict(part_number=part, quantity=count) for part, count in (("COMP", "10"), ("007", "2"))
    ]
    request = buyer("create", {"lines": lines, "suppliers": REQUEST["suppliers"][:1]})[1]["request"]["request_id"]
    for row in lines:
        reply(buyer, request, "V1", row["part_number"], price="10")
    selection = draft(request, "V1", "COMP")
    selection["lines"].extend(draft(request, "V1", "007")["lines"])
    issued = _result(orders("command", _at(submit(orders, selection), action="approve_issue")))
    first, second = issued["document"]["lines"]
    assert first["part_number"] == "COMP" and second["part_number"] == "007"
    receipt = receive(issued, "2")
    receipt["receipt"]["line_id"] = second["line_id"]
    partial = _result(orders("command", receipt))
    assert [row["open_quantity"] for row in partial["balances"]] == ["10", "0"]
    publish_units(ordered=10)
    draft_order = _result(orders("command", _at(partial, action="revise", reason="Add one more bracket")))
    amended = [selection["lines"][0], selection["lines"][1] | dict(purchase_quantity="3")]
    pending = submit(orders, selection | _at(draft_order, lines=amended))
    status, detail = orders("detail", review(pending, "change"))
    assert status == 200, detail
    manual = detail["planning_review"]
    assert manual["matched"] is False and not manual["lines"]
    assert pending["receipts"] == partial["receipts"]
    post = _at(pending, action="approve_issue", planning_token=manual["token"])
    publish_units(ordered=10, requirements=((12, "01/03/2090"),))
    assert orders("command", post) == (409, {"error": "planning_changed"})
    assert len(delivery.applied) == 2
    current = orders("detail", review(pending, "change"))[1]["planning_review"]
    assert not current["matched"] and current["token"] != manual["token"]
    post["planning_token"] = current["token"]
    key = str(uuid4())
    approved = _result(orders("command", post, key=key))
    assert approved["receipts"] == partial["receipts"]
    assert [row["open_quantity"] for row in approved["balances"]] == ["10", "1"]
    assert _result(orders("command", post, key=key)) == approved
    assert len(delivery.applied) == 3 and delivery.applied[-1]["operation"] == "amend_po"
    assert position()[1] == [("2089-12-31", 10)]


def test_agreement_capacity_uses_current_reservations_and_rejects_a_racing_release(
    orders,  # noqa: F811
    operations,  # noqa: F811
    delivery,  # noqa: F811
    select_unit,
    publish_units,
    position,  # noqa: F811
    monkeypatch,
):
    selection = select_unit(100)
    submitted = submit(orders, selection | dict(blanket=True, related_document="CAPACITY-100"))
    agreement = _result(orders("command", _at(submitted, action="approve")))
    release = submit(orders, _release(agreement, selection, 70))
    _result(orders("command", _at(release, action="approve_issue")))
    _result(orders("save", _release(agreement, selection, 20)))
    publish_units(ordered=70, received=0, dated="12/31/2080", requirements=((78, "12/20/2089"), (5, "01/02/2090")))
    status, reply = orders("detail", review(agreement, "agreement"))
    assert status == 200, reply
    (line,) = reply["planning_review"]["lines"]
    assert (line["open_before"], line["open_after"]) == ("10", "2")
    forecast = line["forecast"]
    assert (forecast["issued"], forecast["reserved"], forecast["by_expiry"], forecast["beyond"]) == (
        "70",
        "20",
        "8",
        "5",
    )
    assert position()[0]["result"]["net_needed"] == 13
    before = operations.purchases.projection

    def reserve_while_reading(actor, query):
        result = before(actor, query)
        _result(orders("save", _release(agreement, selection, 4)))
        return result

    monkeypatch.setattr(operations.purchases, "projection", reserve_while_reading)
    assert orders("detail", review(agreement, "agreement")) == (409, {"error": "planning_changed"})
    monkeypatch.setattr(operations.purchases, "projection", before)
    changed = orders("detail", review(agreement, "agreement"))[1]
    assert changed["order"]["agreement"]["pending_count"] == 2
    final = changed["planning_review"]["lines"][0]
    assert final["open_before"] == "6" and final["forecast"]["uncovered"] == "2"
    assert final["forecast"]["exhausted_on"] == "2089-12-20"
    assert len(delivery.applied) == 1 and position()[0]["result"]["net_needed"] == 13

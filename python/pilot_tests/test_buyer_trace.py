"""A saved revision stays frozen while an independently permissioned trace shows later events."""

from datetime import date

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_blankets import _result
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_limits import priced  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def test_trace_follows_each_verified_receipt_and_a_later_credit_across_pages(
    orders,  # noqa: F811
    delivery,  # noqa: F811
    priced,  # noqa: F811
    users,  # noqa: F811
):
    def act(order, action, **changes):
        return _result(orders("command", _at(order, action=action, **changes)))

    issued = act(priced(), "approve_issue")
    quoted = issued["document"]["lines"][0]
    revised = act(issued, "revise", reason="Earlier delivery")
    proposed = _result(
        orders(
            "save",
            _at(
                revised,
                supplier_id="V1",
                terms="Net 30",
                ship_to="UTEM",
                delivery_date="2089-01-30",
                lines=[
                    {
                        "part_number": "007",
                        "request_id": quoted["request_id"],
                        "reply_revision": quoted["offer"]["revision"],
                    }
                ],
            ),
        )
    )
    changed = act(act(proposed, "submit"), "approve_issue")
    held = dict(
        line_id=quoted["line_id"],
        received_date=date.today().isoformat(),
        packing_slip="SLIP-01",
        stock_quantity="3",
        area="Hold",
    )
    first = act(changed, "receive_po", receipt=held)
    arrived = act(first, "receive_po", receipt=held | dict(stock_quantity="7", area="Stores", packing_slip="SLIP-02"))
    receiver = first["receipts"][0]["receiver_number"]
    returned = act(
        arrived, "reject_receipt", receipt=held | dict(receiver_number=receiver, area="Return"), reason="Damage"
    )
    debit = returned["receipts"][-1]["debit_number"]
    initial = {"order_id": returned["order_id"], "trace": {"through": returned["revision"], "limit": 4}}
    _, save, _ = users
    save(purchasing=False, prepare_purchases=False, approve_purchases=False, receive_purchases=False)
    with pytest.raises(Forbidden):
        orders("detail", initial, sid=OTHER)
    events = []
    after = None
    while True:
        status, page = orders("detail", initial | {"trace": initial["trace"] | {"after": after}})
        assert status == 200, page
        trace = page["trace"]
        assert trace["through"] == returned["revision"]
        events.extend(trace["events"])
        assert len(events) <= int(returned["revision"])
        after = trace["next_after"]
        if not after:
            break
    assert [e["revision"] for e in events] == [str(i) for i in range(1, int(returned["revision"]) + 1)]
    original = events[0]["quotes"][0]
    assert original["request_id"] == quoted["request_id"] and original["reply_revision"] == quoted["offer"]["revision"]
    verified = [event for event in events if event["verified"]]
    assert [event["action"] for event in verified] == [
        "issue_po",
        "amend_po",
        "receive_po",
        "receive_po",
        "reject_receipt",
    ]
    assert [event["receiver_number"] for event in verified[2:]] == [
        entry["receiver_number"] for entry in returned["receipts"]
    ]
    assert verified[-1]["debit_number"] == debit and not verified[-1].get("credit")
    assert len(delivery.applied) == 5
    closed = act(
        returned, "resolve_credit", debit_number=debit, credit={"resolution": "credit_received", "reference": "CR-117"}
    )
    assert orders("detail", initial) == (409, {"error": "stale_order"})
    current = orders(
        "detail",
        {"order_id": closed["order_id"], "trace": {"through": closed["revision"], "after": returned["revision"]}},
    )[1]
    (response,) = current["trace"]["events"]
    assert response["debit_number"] == debit and response["credit"]["reference"] == "CR-117"
    frozen = orders("detail", {"order_id": issued["order_id"], "revision": issued["revision"]})[1]["order"]
    assert frozen["document"] == issued["document"] and not frozen["receipts"]
    assert len(delivery.applied) == 5

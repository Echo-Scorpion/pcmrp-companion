"""A scored cohort read from real order revisions and verified synthetic receipts."""

from datetime import date, timedelta

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def test_only_buyers_can_compare_two_completed_lines_to_supplier_promises(
    orders,  # noqa: F811
    queue,  # noqa: F811
    delivery,  # noqa: F811
    users,  # noqa: F811
):
    _, save, _ = users
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        orders("promise-score", {}, sid=OTHER)
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    order = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    first, second = order["document"]["lines"]
    assert orders("promise-score")[1]["overall"]["eligible"] == 0
    for confirmation in [
        {
            "acknowledged_on": yesterday,
            "reference": "ACK-A",
            "promised_date": today,
            "lines": [{"line_id": first["line_id"], "promised_date": yesterday}],
        },
        {"acknowledged_on": today, "reference": "ACK-B", "promised_date": today},
    ]:
        command = _at(order, action="acknowledge", confirmation=confirmation)
        order = orders("command", command)[1]["order"]
    for index, line in enumerate((first, second)):
        receipt = {
            "line_id": line["line_id"],
            "received_date": today,
            "stock_quantity": line["stock_quantity"],
            "packing_slip": f"RECEIPT-{index}",
        }
        order = orders("command", _at(order, action="receive_po", receipt=receipt))[1]["order"]
    assert order["status"] == "received"
    posted = len(delivery.applied)
    status, report = orders("promise-score", {"supplier_id": "V1"})
    assert status == 200 and not report["limited"] and report["order_count"] == 1
    assert report["overall"] == {"lines": 2, "eligible": 2, "first_on_time": 1, "latest_on_time": 2, "changed": 1}
    assert report["suppliers"][0]["supplier_id"] == "V1"
    item = orders("promise-score", {"part_number": first["part_number"]})[1]["items"][0]
    assert item["line_id"] == first["line_id"] and item["completed"] == today
    assert (item["first"]["reference"], item["latest"]["reference"]) == ("ACK-A", "ACK-B")
    assert orders("promise-score", {"supplier_id": "OTHER"})[1]["items"] == []
    assert len(delivery.applied) == posted

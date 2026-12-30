"""Buyer-only proposal reads through signed admission on the disposable service store."""

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, operations  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

ROUTE = "/inventory/supply-preview"


def test_current_buyer_can_simulate_a_resize_without_publishing_or_changing_a_po(users):  # noqa: F811
    send, save, _ = users
    query = {"part_number": "COMP", "supply_id": "pcmrp-po-line:000001:0001"}
    assert save(purchasing=False)[1]["status"] == "applied"
    with pytest.raises(Forbidden):
        send(ROUTE, OTHER, body=query)
    report = send("/purchase-orders/report", OPERATOR.sid, body={"scope": "open"})[1]
    status, response = send(ROUTE, OPERATOR.sid, body=query)
    assert status == 200
    for key in ("contract", "context", "generation_id", "policy_revision", "cursor", "freshness"):
        assert response[key] == report[key]
    before = response["result"]
    assert report["result"]["planning_snapshot"] == before["snapshot_id"]
    assert report["result"]["planning_day"] == before["as_of_date"]
    assert before["current"]["open_quantity"] == 5
    assert before["needs"][0]["current"]["applied"] == 5
    body = query | {"proposal": {"snapshot_id": before["snapshot_id"], "open_quantity": "3"}}
    status, changed = send(ROUTE, OPERATOR.sid, body=body)
    assert status == 200 and changed["result"]["proposed"]["short"] == before["current"]["short"] + 2
    assert changed["result"]["current"] == before["current"]
    assert send(ROUTE, OPERATOR.sid, body=query)[1] == response
    assert send("/purchase-orders/report", OPERATOR.sid, body={"scope": "open"})[1] == report

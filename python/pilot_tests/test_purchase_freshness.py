"""Only issue or increase a purchase commitment on a verified, current source."""

import json
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def _stamp(minutes=0):
    return (datetime.now(UTC) - timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")


def test_old_or_unverified_source_blocks_issue_without_spending_the_command(
    operations,  # noqa: F811
    delivery,  # noqa: F811
    queue,  # noqa: F811
    orders,  # noqa: F811
):
    path = operations.purchases.source_check_file
    fresh = json.loads(path.read_bytes())
    successful = fresh["lastSuccess"]
    key = str(uuid4())
    claim = _at(queue, action="approve_issue")

    def blocked():
        assert orders("command", claim, key=key) == (409, {"error": "source_unverified"})
        assert orders("detail", {"order_id": queue["order_id"]})[1]["order"] == queue
        assert not delivery.applied

    path.unlink()
    blocked()
    path.write_bytes(b"{")
    blocked()
    for patch in (
        {"failedAtUtc": _stamp()},
        {"instanceId": str(uuid4())},
        {"sourceInstanceId": str(uuid4())},
        {"lastSuccess": None},
        {"lastSuccess": successful | {"cursor": "99999999"}},
        {"lastSuccess": successful | {"generationId": "f" * 64}},
        {"lastSuccess": successful | {"checkedAtUtc": _stamp(61)}},
        {"lastSuccess": successful | {"checkedAtUtc": _stamp(-10)}},
    ):
        path.write_text(json.dumps(fresh | patch), encoding="utf-8")
        blocked()

    path.write_text(json.dumps(fresh | {"lastSuccess": successful | {"outcome": "unchanged"}}), encoding="utf-8")
    issued = orders("command", claim, key=key)[1]["order"]
    assert issued["status"] == "open"
    path.unlink()
    assert orders("command", claim, key=key)[1]["order"] == issued
    assert len(delivery.applied) == 1


def test_failure_during_supplier_validation_preserves_the_approval_for_manual_retry(
    operations,  # noqa: F811
    delivery,  # noqa: F811
    queue,  # noqa: F811
    orders,  # noqa: F811
):
    path = operations.purchases.source_check_file
    saved = path.read_bytes()
    verify = operations.purchases.supplier_lookup

    def interrupt(actor, intent):
        generation = verify(actor, intent)
        path.unlink()
        return generation

    operations.purchases.supplier_lookup = interrupt
    stopped = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    assert stopped["status"] == "approved"
    assert stopped["history"][0]["action"] == "source_unverified"
    assert not delivery.applied and not stopped["po_number"]
    operations.purchases.supplier_lookup = verify
    path.write_bytes(saved)
    issued = orders("command", _at(stopped, action="issue"))[1]["order"]
    assert issued["status"] == "open" and len(delivery.applied) == 1


def test_stale_check_does_not_prevent_recovery_or_cancellation_but_blocks_amendment(
    operations,  # noqa: F811
    delivery,  # noqa: F811
    queue,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
):
    delivery.outcome = "timeout"
    uncertain = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    assert uncertain["status"] == "uncertain"
    operations.purchases.source_check_file = None
    issued = orders("command", _at(uncertain, action="verify"))[1]["order"]
    assert issued["status"] == "open" and len(delivery.checked) == 1
    delivery.outcome = "verified"
    draft = orders("command", _at(issued, action="revise", reason="Change dates"))[1]["order"]
    saved = orders("save", selection | _at(draft, delivery_date="2089-12-01"))[1]["order"]
    submitted = orders("command", _at(saved, action="submit"))[1]["order"]
    approved = orders("command", _at(submitted, action="approve"))[1]["order"]
    assert orders("command", _at(approved, action="issue")) == (409, {"error": "source_unverified"})
    unchanged = orders("command", _at(approved, action="cancel", reason="Keep original dates"))[1]["order"]
    assert unchanged["issued_revision"] == issued["revision"] and unchanged["status"] == "open"
    request = orders("command", _at(unchanged, action="request_cancel", reason="Order withdrawn"))[1]["order"]
    assert orders("command", _at(request, action="approve_issue"))[1]["order"]["status"] == "cancelled"
    assert [i["operation"] for i in delivery.applied] == ["issue_po", "cancel_po"]


def test_posted_order_can_still_receive_its_physical_arrival_during_a_failed_refresh(
    operations,  # noqa: F811
    delivery,  # noqa: F811
    queue,  # noqa: F811
    orders,  # noqa: F811
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    operations.purchases.source_check_file.unlink()
    first = issued["document"]["lines"][0]
    slip = {
        "line_id": first["line_id"],
        "stock_quantity": "3",
        "packing_slip": "S-1",
        "received_date": date.today().isoformat(),
    }
    received = orders("command", _at(issued, action="receive_po", receipt=slip))[1]["order"]
    assert received["status"] == "partial"
    assert [i["operation"] for i in delivery.applied] == ["issue_po", "receive_po"]
    assert len(received["receipts"]) == 1

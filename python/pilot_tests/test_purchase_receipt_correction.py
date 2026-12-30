"""Signed practice commands distinguish rejected input, no effect and uncertain delivery."""

from datetime import date
from uuid import uuid4

from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


def test_review_terms_before_issue_without_losing_unsent_draft_values(delivery, orders, selection):  # noqa: F811
    saved = orders("save", selection | {"terms": "2/10 NET 30"})[1]["order"]
    assert saved["document"]["terms"] == "2/10 NET 30"
    assert orders("command", _at(saved, action="submit")) == (409, {"error": "unsupported_payment_terms"})
    edited = orders("save", selection | _at(saved, reference="A" * 129))[1]["order"]
    assert edited["document"]["reference"] == "A" * 129
    assert orders("command", _at(edited, action="submit")) == (409, {"error": "invalid_order_reference"})
    assert not delivery.applied


def test_declined_receipt_requires_a_fresh_revision_and_command_identity(
    delivery,  # noqa: F811
    queue,  # noqa: F811
    orders,  # noqa: F811
    monkeypatch,
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "1" * 21,
        "received_date": date.today().isoformat(),
        "area": "Hold",
    }
    assert orders("command", _at(issued, action="receive_po", receipt=slip)) == (
        409,
        {"error": "invalid_packing_slip"},
    )
    assert len(delivery.applied) == 1
    assert orders("detail", {"order_id": issued["order_id"]})[1]["order"] == issued
    original = delivery.deliver

    def refuse(intent):
        delivery.applied.append(intent)
        return {"status": "conflict", "reason": "duplicate_packing_slip"}

    monkeypatch.setattr(delivery, "deliver", refuse)
    key = str(uuid4())
    attempt = _at(issued, action="receive_po", receipt=slip | {"packing_slip": "A-1"})
    declined = orders("command", attempt, key=key)[1]["order"]
    assert declined["revision"] == str(int(issued["revision"]) + 2)
    assert declined["status"] == "open" and declined["pending_operation"] is None
    assert declined["history"][0]["action"] == "conflict"
    assert "packing slip" in declined["history"][0]["reason"]
    assert declined["history"][1]["action"] == "receive_po"
    assert declined["history"][1]["status"] == "sending"
    assert declined["receipts"] == [] and declined["balances"] == issued["balances"]
    monkeypatch.setattr(delivery, "deliver", original)
    assert orders("command", attempt, key=key)[1]["order"] == declined
    assert orders("command", attempt) == (409, {"error": "stale_order"})
    corrected = _at(declined, action="receive_po", receipt=slip | {"packing_slip": "A-2"})
    assert orders("command", corrected, key=key) == (409, {"error": "changed_command"})
    posted = orders("command", corrected)[1]["order"]
    assert posted["balances"][0]["held_quantity"] == "3"
    assert len(posted["receipts"]) == 1 and posted["receipts"][0]["packing_slip"] == "A-2"
    assert len(delivery.applied) == 3
    assert delivery.applied[-1]["previous_operation_id"] == delivery.applied[0]["operation_id"]

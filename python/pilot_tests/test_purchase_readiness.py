"""An explicit buyer check reports current evidence without creating or claiming work."""

import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from book_builder.service import purchase_delivery
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_purchase_freshness import _stamp
from pilot_tests.test_purchase_orders import orders  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import INSTANCE

REQUEST = {"queue": "all", "limit": 1, "include_posting_readiness": True}


def _check(orders, **options):  # noqa: F811
    before = datetime.now(UTC)
    status, result = orders("list", REQUEST, **options)
    assert status == 200 and result["orders"] == [] and result["next_before_id"] is None
    details = result["posting_readiness"]
    assert set(details) == {"destination", "approve", "receive", "checked_at", "source_check"}
    assert before <= datetime.fromisoformat(details["checked_at"]) <= datetime.now(UTC)
    assert set(details["source_check"]) == {"outcome", "checked_at", "last_success_at", "overdue"}
    return result["delivery"], details


def test_permissions_are_current_and_a_disabled_writer_stays_approval_only(users, orders):  # noqa: F811
    _, save, _ = users
    assert save(prepare_purchases=False, approve_purchases=False, receive_purchases=True)[0] == 200
    for legacy in ({}, {"include_posting_readiness": False}):
        status, result = orders("list", legacy, sid=OTHER)
        assert status == 200 and "posting_readiness" not in result
    delivery, read = _check(orders, sid=OTHER)
    assert delivery == {"available": False, "operations": []}
    assert read["destination"] == "approval_only" and read["receive"] and not read["approve"]
    assert save(expected=OTHER, revision="1", approve_purchases=True, receive_purchases=False)[0] == 200
    delivery, read = _check(orders, sid=OTHER)
    assert read["destination"] == "approval_only" and read["approve"] and not read["receive"]
    assert (
        save(expected=OTHER, revision="2", purchasing=False, approve_purchases=False, receive_purchases=False)[0] == 200
    )
    with pytest.raises(Forbidden):
        orders("list", REQUEST, sid=OTHER)


def test_practice_readiness_checks_only_enrolled_operations_and_never_posts(
    operations,  # noqa: F811
    orders,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    writer = purchase_delivery.PracticeWriter(tmp_path, uuid4(), uuid4())
    adapter = purchase_delivery.for_practice(writer)
    monkeypatch.setattr(operations.purchases, "delivery", adapter)
    monkeypatch.setattr(purchase_delivery, "invoke_native", lambda *_: pytest.fail("posting from a readiness read"))
    delivery, read = _check(orders)
    assert read["destination"] == "unverified" and not delivery["available"]
    permissions = {"issue_po", "receive_po"}
    monkeypatch.setattr(adapter, "enabled_operations", lambda: frozenset(permissions))
    delivery, read = _check(orders)
    assert delivery == {"available": True, "operations": ["issue_po", "receive_po"]}
    assert read["destination"] == "practice"
    assert str(tmp_path) not in json.dumps(read) and str(writer.service_id) not in json.dumps(read)
    permissions.clear()
    delivery, read = _check(orders)
    assert read["destination"] == "unverified" and not delivery["available"]


def test_readiness_follows_the_same_generation_and_source_check_as_issue(
    operations,  # noqa: F811
    orders,  # noqa: F811
    policies,  # noqa: F811
    tmp_path,
):
    _, sources, _, _ = policies
    publication = sources.current()
    path = tmp_path / "checked.json"
    operations.purchases.source_check_file = path
    good = {
        "checkedAtUtc": _stamp(),
        "outcome": "published",
        "generationId": publication.generation.generation_id,
        "cursor": str(publication.cursor),
    }
    record = {
        "schema": "companion-source-check-status-1",
        "instanceId": str(operations.admission.instance_id),
        "sourceInstanceId": INSTANCE,
        "lastSuccess": good,
        "failedAtUtc": None,
    }
    for delta, outcome, overdue in (
        ({"lastSuccess": good | {"outcome": "unchanged"}}, "unchanged", False),
        ({"lastSuccess": good | {"outcome": "published", "checkedAtUtc": _stamp(61)}}, "published", True),
        ({"failedAtUtc": _stamp()}, "failed", False),
        ({"lastSuccess": good | {"generationId": "f" * 64}}, "unverified", False),
    ):
        path.write_text(json.dumps(record | delta), encoding="utf-8")
        _, read = _check(orders)
        check = read["source_check"]
        assert check["outcome"] == outcome and check["overdue"] is overdue
        assert read["destination"] == "approval_only"
    path.unlink()
    _, read = _check(orders)
    assert read["source_check"]["outcome"] == "unverified"

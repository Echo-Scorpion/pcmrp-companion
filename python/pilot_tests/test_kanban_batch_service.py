"""Versioned bulk edits with signed calls to a disposable synthetic service."""

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import CARD, lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def seed(call, count):
    cards = [dict(key=f"BIN-{n}", version="1") for n in range(1, count + 1)]
    rows = [dict(expected_version="0", card=CARD | {"card_id": row["key"]}) for row in cards]
    assert call("save-cards", rows=rows)[0] == 200
    return dict(
        cards=cards,
        patch={"description": "Practice fastener"},
        expected_policy="0",
        expected_review=False,
        note="Check descriptions",
    )


def test_hundred_cards_are_atomic_and_receipts_keep_the_actual_reviewed_order(lean):  # noqa: F811
    call, enable = lean
    enable("kanban")
    body = seed(call, 100)
    changed = body["cards"][:-1] + [{"key": "BIN-100", "version": "2"}]
    assert call("kanban-bulk", **(body | {"cards": changed})) == (409, {"error": "stale_lean"})
    assert call("kanban-bulk", **(body | {"expected_review": True})) == (409, {"error": "kanban_policy"})
    assert all(
        row["version"] == "1" for row in call("cards", card_ids=["BIN-1", "BIN-50", "BIN-51", "BIN-100"])[1]["items"]
    )
    key = str(uuid4())
    result = call("kanban-bulk", command=key, **body)
    assert result[0] == 200, result
    assert result[1]["card_results"] == [dict(key=row["key"], previous="1", version="2") for row in body["cards"]]
    assert call("kanban-bulk", command=key, **(body | {"cards": list(reversed(body["cards"]))}))[0] == 409
    assert call("kanban-bulk", command=key, **(body | {"expected_review": True}))[0] == 409
    later = body | {"cards": [{"key": "BIN-51", "version": "2"}], "patch": {"area": "New area"}}
    assert call("kanban-bulk", **later)[1]["card_results"] == [dict(key="BIN-51", previous="2", version="3")]
    assert call("kanban-bulk", command=key, **body) == result
    assert call("cards", card_ids=["BIN-51"])[1]["items"][0]["version"] == "3"


def test_submission_recovery_never_publishes_and_checks_supervision_again(lean):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    body = seed(call, 2)
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    assert call("kanban-bulk", OTHER, **body) == (409, {"error": "kanban_policy"})
    body.update(expected_policy="1", expected_review=True)
    key = str(uuid4())
    reply = call("kanban-bulk", OTHER, command=key, **body)
    assert reply[0] == 200 and reply[1]["outcome"] == "kanban_submitted", reply
    submitted = call("kanban-desk", view="pending")[1]["submissions"]
    numbers = {entry["card"]["card_id"]: entry["submission"] for entry in submitted}
    assert reply[1]["card_results"] == [
        dict(key=row["key"], previous="1", submission=numbers[row["key"]]) for row in body["cards"]
    ]
    assert call("kanban-bulk", OTHER, command=key, **body) == reply
    assert all(item["version"] == "1" for item in call("cards", OPERATOR.sid)[1]["items"])
    enable("kanban", members=[OTHER])
    with pytest.raises(Forbidden):
        call("kanban-bulk", OTHER, command=key, **body)
    assert len(call("kanban-desk", view="pending")[1]["submissions"]) == 2

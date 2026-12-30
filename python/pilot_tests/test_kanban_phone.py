"""Signed, detached fixtures only. No production gateway or handheld is involved."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_kanban_work import BUY, photo
from pilot_tests.test_lean_service import CARD, lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

ORIGIN = "https://fixture.invalid"
OPEN = dict(card_id="BIN-A", intent="edit")
NEW = dict(card_id="BIN-A", intent="new")


def change(card=CARD, version="0", policy="0", review=False):
    return dict(
        command=str(uuid4()),
        rows=[dict(expected_version=version, card=card)],
        expected_policy=policy,
        expected_review=review,
        note="Verify position at the bin",
    )


def test_phone_requires_staff_origin_supervision_and_an_exact_card(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    monkeypatch.delenv("PCMRP_CAPTURE_ORIGIN", raising=False)
    assert "phone_url" not in call("kanban-desk", view="phone")[1]
    with pytest.raises(Forbidden):
        call("kanban-phone", **NEW)
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    launch = call("kanban-desk", OTHER, view="phone")[1]
    assert launch["phone_url"] == ORIGIN + "/capture/#kanban"
    assert launch["phone_grid"] == list(scan_grid(launch["phone_url"]))
    with pytest.raises(Forbidden):
        call("kanban-phone", OPERATOR.sid, **NEW)
    for fields in ({}, NEW | {"ticket": "A" * 32}, NEW | {"label_version": "1"}, NEW | {"search": "A"}):
        with pytest.raises(Rejected):
            call("kanban-phone", **fields)
    initial = call("kanban-phone", OTHER, **NEW)[1]
    assert initial["version"] == "0" and not initial["card"] and not initial["purchasing"]
    assert call("kanban-phone", OTHER, **OPEN) == (409, {"error": "lean_missing"})
    body = change()
    for invalid in (
        body | {"rows": body["rows"] + [dict(expected_version="0", card=CARD | {"card_id": "OTHER"})]},
        body | {"decision": "approve"},
        body | {"expected_review": None},
        body | {"expected_policy": None},
        change(CARD | {"retired": True}),
    ):
        with pytest.raises(Rejected):
            call("kanban-phone-save", OTHER, **invalid)
    assert call("cards")[1]["items"] == []


def test_new_phone_photo_reread_revision_release_and_recovery(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    card = CARD | dict(
        design=dict(template="write_on", qr_target="supplier", tags=["Spare"], color="green"),
        photo=photo(),
        supplier=BUY,
        order_quantity="2",
        order_unit="Box",
        lead_days=15,
    )
    create = change(card)
    with pytest.raises(Forbidden):
        call("kanban-phone-save", OTHER, **create)
    saved = call("kanban-phone-save", **create)
    assert saved[0] == 200 and saved[1]["outcome"] == "saved"
    assert saved[1]["reference"] == "BIN-A" and saved[1]["revision"] == "1"
    assert "card_results" not in saved[1]
    assert call("kanban-phone", **NEW) == (409, {"error": "stale_lean"})
    with pytest.raises(Forbidden):
        call("kanban-phone", OTHER, **OPEN)
    view = call("kanban-phone", **OPEN, label_version="1")[1]
    assert view["card"]["photo"] == card["photo"] and view["card"]["supplier"] == BUY
    assert view["purchasing"] and view["card"]["lead_days"] == 15
    assert not {"refill", "history", "access", "supply", "items"}.intersection(view)
    edit = change(card | {"bin": "R2"}, "1")
    assert call("kanban-phone-save", **edit)[1]["revision"] == "2"
    assert call("kanban-phone-save", **create) == saved
    assert call("kanban-phone-save", **(create | {"note": "Different"})) == (409, {"error": "changed_command"})
    assert call("kanban-phone", **OPEN, label_version="1") == (409, {"error": "stale_lean"})
    assert call("kanban-phone", **OPEN, label_version="2")[1]["card"]["bin"] == "R2"
    monkeypatch.delenv("PCMRP_CAPTURE_ORIGIN")
    with pytest.raises(Forbidden):
        call("kanban-phone-save", **edit)


def test_phone_never_approves_or_overwrites_open_pulls(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    assert call("kanban-settings", expected_revision="0", policy={"approval_required": True})[0] == 200
    assert call("kanban-phone-save", **change(policy="1")) == (409, {"error": "kanban_policy"})
    proposal = change(policy="1", review=True)
    result = call("kanban-phone-save", OTHER, **proposal)
    assert result[0] == 200 and result[1]["outcome"] == "kanban_submitted"
    submission = result[1]["revision"]
    assert result[1]["reference"] == "BIN-A" and int(submission) > 0
    assert "card_results" not in result[1]
    assert call("cards")[1]["items"] == []
    assert call("kanban-phone", OTHER, **NEW) == (409, {"error": "kanban_pending"})
    review = dict(submission=submission, decision="approve", note="Counted")
    assert call("kanban-review", OTHER, **review)[0] == 409
    assert call("kanban-review", **review)[0] == 200
    assert call("kanban-phone-save", OTHER, **proposal) == result
    assert call("refill", OPERATOR.sid, card_id="BIN-A", version="1", action="request", expected_event="0")[0] == 200
    assert call("kanban-phone", OTHER, **OPEN) == (409, {"error": "lean_open_pull"})
    edit = change(CARD | {"bin": "L2"}, version="1", policy="1", review=True)
    assert call("kanban-phone-save", OTHER, **edit) == (409, {"error": "lean_open_pull"})
    enable("kanban", members=[OTHER])
    with pytest.raises(Forbidden):
        call("kanban-phone-save", OTHER, **proposal)

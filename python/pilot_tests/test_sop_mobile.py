"""New draft authoring via the detached signed Windows staff surface only."""

from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_capture import clip, piece
from pilot_tests.test_sop_capture_values import TICKET
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure, draft
from pilot_tests.test_source_publication import store  # noqa: F401

ORIGIN = "https://staff.invalid"
ROUTE = "sop-mobile-route"
UPLOAD = "sop-mobile-upload"
SAVE = "sop-mobile-save"
KEY = "WI-STAFF-10"


def create(folder=None, **changes):
    content = draft(KEY, folder, part_number=None, steps=[visual_content(media=[])]) | changes
    return dict(command=str(uuid4()), content=content, expected_revision="0", expected_status=None)


def test_own_staff_identity_required_even_with_a_ticket_or_after_a_lost_reply(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    monkeypatch.delenv("PCMRP_CAPTURE_ORIGIN", raising=False)
    body = create()
    packet = dict(purpose="instruction", **piece(*picture()))
    assert "mobile_url" not in call("sop-reviewers")[1]
    for path, args in ((ROUTE, {}), (UPLOAD, packet), (SAVE, body)):
        with pytest.raises(Forbidden):
            call(path, OTHER, **args)
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    launch = call("sop-reviewers")[1]
    assert launch["mobile_url"] == ORIGIN + "/capture/#procedure"
    assert launch["mobile_grid"] == list(scan_grid(launch["mobile_url"]))
    assert "mobile_url" not in call(ROUTE)[1]
    for path, args in ((ROUTE, {}), (UPLOAD, packet), (SAVE, body)):
        with pytest.raises(Forbidden):
            call(path, OPERATOR.sid, **args)
        if path == UPLOAD:
            # A paired edit may stage new bytes, but a token alone cannot
            # substitute for the matching employee's live edit session.
            assert call(path, OTHER, ticket=TICKET, **args) == (409, {"error": "sop_pair"})
            continue
        with pytest.raises(Rejected):
            call(path, OTHER, ticket=TICKET, **args)
    assert call(SAVE, OTHER, **body)[0] == 200
    enable("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call(SAVE, OTHER, **body)


def test_private_photo_and_video_draft_is_not_a_release_or_an_overwrite(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    plan = call(ROUTE, OTHER, scope=dict(procedure_id=KEY))[1]
    assert any(person["sid"] == ADMIN.sid for person in plan["people"])
    assert "content" not in plan
    attachments = [picture(), clip()]
    for media, raw in attachments:
        packet = dict(command=str(uuid4()), purpose="instruction", **piece(media, raw))
        staged = call(UPLOAD, OTHER, **packet)
        assert staged[0] == 200 and staged[1]["reference"] == media["sha256"]
        assert call(UPLOAD, OTHER, **packet) == staged
    body = create(steps=[visual_content(media=[item for item, _ in attachments])])
    body["approvers"] = [ADMIN.sid]
    # The synthetic clip deliberately spans two pieces. A partial file cannot become a draft.
    assert call(SAVE, OTHER, **body) == (409, {"error": "sop_media"})
    last = dict(command=str(uuid4()), purpose="instruction", **piece(*attachments[-1], index=1))
    final_piece = call(UPLOAD, OTHER, **last)
    assert final_piece[0] == 200 and final_piece[1]["revision"] == "2"
    assert call(UPLOAD, OTHER, **last) == final_piece
    assert call(SAVE, **body)[0] == 409  # A different employee cannot bind staged files.
    result = call(SAVE, OTHER, **body)
    assert result[0] == 200 and result[1]["outcome"] == "draft" and result[1]["revision"] == "1"
    assert call(SAVE, OTHER, **body) == result
    assert call(SAVE, OTHER, **(body | {"content": body["content"] | {"title": "Other"}})) == (
        409,
        {"error": "changed_command"},
    )
    assert call(ROUTE, scope=dict(procedure_id=KEY)) == (409, {"error": "stale_lean"})
    assert call(SAVE, OTHER, **create()) == (409, {"error": "stale_lean"})
    assert call("procedure", OPERATOR.sid, procedure_id=KEY, revision="1")[0] == 409
    assert review(call, procedure_id=KEY)[1]["outcome"] == "approved"
    assert call(SAVE, OTHER, **body) == result
    approved = call("procedure", OPERATOR.sid, procedure_id=KEY)[1]
    assert approved["selected"]["revision"] == "1"
    assert len(approved["content"]["steps"][0]["media"]) == 2


def test_mobile_limits_are_enforced_before_review_and_on_receipt_recovery(lean, monkeypatch):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    monkeypatch.setenv("PCMRP_CAPTURE_ORIGIN", ORIGIN)
    with pytest.raises(Rejected):
        call(UPLOAD, purpose="evidence", **piece(*picture()))
    with pytest.raises(Rejected):
        call(ROUTE, scope=dict(procedure_id=KEY, copy_from={"procedure_id": "OTHER", "revision": "1"}))
    for change in [
        dict(expected_revision="1", expected_status="draft"),
        dict(decision="approve"),
        dict(accountable_owner={"sid": OTHER}),
        dict(content=create(requires_reverification=False)["content"]),
        dict(
            content=create(steps=[visual_content(media=[], link={"procedure_id": "OTHER", "revision": "1"})])["content"]
        ),
        dict(expected_source_snapshot="a" * 64),
    ]:
        with pytest.raises(Rejected):
            call(SAVE, **(create() | change))
    configure(call, NORTH, SOUTH)
    assert call(ROUTE, OTHER)[1]["sites"] == ["North"]
    assert call(SAVE, OTHER, **create("South"))[0] == 409
    work = create("North / Bench")
    assert call(SAVE, OTHER, **work)[0] == 200
    configure(call, NORTH | {"supervisors": []}, SOUTH)
    assert call(SAVE, OTHER, **work)[0] == 409
    assert call(ROUTE, OTHER, scope=dict(procedure_id=KEY, folder="North"))[0] == 409

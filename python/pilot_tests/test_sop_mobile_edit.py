"""Desktop originals, a staff ticket and a second private draft on disposable synthetic data."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_service import crew  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_capture import CLOSED, begin, clip, piece, staff, upload  # noqa: F401
from pilot_tests.test_sop_capture_values import DEST, PAIR, TICKET
from pilot_tests.test_sop_mobile import KEY, ROUTE, SAVE, UPLOAD
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_sop_sites import NORTH, SOUTH, configure, draft
from pilot_tests.test_sop_sources import ACCESS, _approved
from pilot_tests.test_source_publication import store  # noqa: F401

SOURCE = "sop-mobile-source"
FOLDER = "North / Bench"
EDIT = DEST | dict(
    procedure_id=KEY,
    folder=FOLDER,
    expected_revision="1",
    expected_status="draft",
    step=None,
    spaces=1,
    word_space=0,
    max_bytes=0,
    edit_revision=True,
)


def original(call, **kwargs):
    movie, raw = clip()
    for index in (0, 1):
        assert call("sop-upload", purpose="instruction", **piece(movie, raw, index))[0] == 200
    content = draft(KEY, FOLDER, steps=[visual_content(media=[movie])], tags=["Fixture"])
    assert save(call, content, **kwargs)[0] == 200
    return content


def revision(content, **changes):
    return (
        dict(
            command=str(uuid4()),
            ticket=TICKET,
            expect_no_holds=True,
            expected_revision="1",
            expected_status="draft",
            content=content | {"revision_note": "Explain the last turn."},
        )
        | changes
    )


def test_desktop_video_is_revised_from_the_phone_and_recovered_by_both_devices(staff):  # noqa: F811
    call = staff
    original(
        call,
        approvers=[OTHER],
        accountable_owner={"sid": OTHER},
        handoff={"contributors": [OTHER], "note": "Check the turn"},
    )
    assert review(call, OTHER, procedure_id=KEY)[1]["outcome"] == "approved"
    scope = EDIT | {"expected_status": "approved"}
    begin(call, scope=scope)
    check = call("sop-phone", ticket=TICKET)[1]
    assert check["edit_revision"] and check["state"] == "waiting" and "content" not in check
    source = call(SOURCE, ticket=TICKET)[1]
    assert source["expected_revision"] == "1" and source["expected_status"] == "approved"
    assert source["approvers"] == [OTHER] and "handoff" not in source
    content = source["content"]
    assert content == call("procedure", procedure_id=KEY, revision="1")[1]["content"]
    plan = dict(procedure_id=KEY, folder=FOLDER, tags=["Fixture"])
    assert call(ROUTE, ticket=TICKET, scope=plan)[0] == 200
    assert call(ROUTE, ticket=TICKET, scope=plan | {"procedure_id": "OTHER"}) == CLOSED
    assert call(ROUTE, ticket=TICKET, scope=plan | {"tags": []}) == CLOSED
    movie, raw = clip()
    assert content["steps"][0]["media"] == [movie]
    for at in (0, 1):
        result = call(SOURCE, ticket=TICKET, sha256=movie["sha256"], part=at)[1]
        assert "content" not in result and result["piece"] == piece(movie, raw, at)
    for digest, at in ((movie["sha256"], 2), ("a" * 64, 0)):
        assert call(SOURCE, ticket=TICKET, sha256=digest, part=at)[0] == 409
    photo, raw = picture(duration_ms=None)
    packet = dict(command=str(uuid4()), ticket=TICKET, purpose="instruction", **piece(photo, raw))
    assert call(UPLOAD, **packet)[0] == 200
    # A staged attachment is not a source attachment even for the same author.
    assert call(SOURCE, ticket=TICKET, sha256=photo["sha256"], part=0)[0] == 409
    content["steps"][0]["media"].append(photo)
    content["steps"][0]["instruction"] = "Stop at the last turn."
    body = revision(content, approvers=[OTHER], expected_status="approved")
    receipt = call(SAVE, **body)
    assert receipt[0] == 200 and receipt[1]["outcome"] == "draft" and receipt[1]["revision"] == "2"
    assert call(SAVE, **body) == receipt
    assert call(SAVE, **(body | {"command": str(uuid4())}))[0] == 409
    assert call(SOURCE, ticket=TICKET) == CLOSED
    for result in (call("sop-phone", ticket=TICKET), call("sop-capture", scope=scope, pair_id=PAIR)):
        assert result[0] == 200 and result[1]["saved_revision"] == "2" and result[1]["state"] == "ready"
        assert not {"rows", "piece", "content"}.intersection(result[1])
    previous = call("procedure", OPERATOR.sid, procedure_id=KEY)[1]
    assert previous["selected"]["revision"] == "1" and previous["content"]["steps"][0]["media"] == [movie]
    revised = call("procedure", procedure_id=KEY, revision="2")[1]
    assert revised["content"] == body["content"] and revised["accountable_owner"]["sid"] == OTHER
    assert revised["handoff"]["note"] == "Check the turn" and revised["approvers"][0]["sid"] == OTHER
    assert call("sop-pair", scope=scope, pair_id=PAIR, action="close")[0] == 200
    assert call(SAVE, **body) == CLOSED


def test_capture_and_revision_tickets_are_mutually_exclusive(staff):  # noqa: F811
    call = staff
    content = original(call)
    for patch in (
        {"step": 1},
        {"max_bytes": 10},
        {"word_space": 20},
        {"expected_revision": "0", "expected_status": None},
    ):
        with pytest.raises(Rejected):
            call("sop-capture", scope=EDIT | patch)
    assert call("sop-capture", scope=EDIT | {"folder": "South"}) == CLOSED
    assert call("sop-capture", scope=EDIT | {"language": "de"}) == CLOSED
    scope = DEST | dict(procedure_id=KEY, expected_revision="1", expected_status="draft", folder=FOLDER)
    begin(call, scope=scope)
    assert call(SOURCE, ticket=TICKET) == CLOSED
    assert call(SAVE, **revision(content)) == CLOSED
    assert call(UPLOAD, ticket=TICKET, purpose="instruction", **piece(*picture())) == CLOSED
    assert call("sop-phone", ticket=TICKET)[1]["step"] == 1
    assert call("sop-send", **upload(1, rows=[dict(words="Add the mark.")]))[0] == 200


def test_only_the_paired_supervisor_can_edit_and_site_changes_end_reads_and_receipts(staff, lean):  # noqa: F811
    call = staff
    original(call)
    configure(call, NORTH, SOUTH)
    begin(call, OTHER, EDIT)
    assert call(SOURCE, ticket=TICKET) == CLOSED
    with pytest.raises(Forbidden):
        call(SOURCE, OPERATOR.sid, ticket=TICKET)
    assert call("sop-send", OTHER, **upload(1, rows=[dict(words="Unexpected attachment")])) == CLOSED
    source = call(SOURCE, OTHER, ticket=TICKET)[1]
    body = revision(source["content"])
    assert call(SAVE, **body) == CLOSED
    lean[1]("procedures", members=[OTHER])
    with pytest.raises(Forbidden):
        call(SOURCE, OTHER, ticket=TICKET)
    lean[1]("procedures", supervisors=[OTHER])
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call(SOURCE, OTHER, ticket=TICKET) == CLOSED
    assert call(SAVE, OTHER, **body) == CLOSED
    configure(call, NORTH, SOUTH)
    assert call(SAVE, OTHER, **body)[0] == 200
    configure(call, NORTH | {"supervisors": []}, SOUTH | {"supervisors": [OTHER]})
    assert call(SAVE, OTHER, **body) == CLOSED
    assert call("sop-phone", OTHER, ticket=TICKET) == CLOSED


def test_concurrent_phone_and_desktop_edits_never_overwrite_each_other(staff):  # noqa: F811
    call = staff
    original(call)
    begin(call, scope=EDIT)
    source = call(SOURCE, ticket=TICKET)[1]["content"]
    phone = revision(source)
    desktop = dict(
        content=source | {"revision_note": "Desktop correction"}, expected_revision="1", expected_status="draft"
    )
    with ThreadPoolExecutor(2) as pool:
        responses = [pool.submit(call, path, **cmd) for path, cmd in ((SAVE, phone), ("save-procedure", desktop))]
    phone_result, desktop_result = (result.result() for result in responses)
    assert sorted((phone_result[0], desktop_result[0])) == [200, 409]
    current = call("procedure", procedure_id=KEY, revision="2")[1]
    winner = phone if phone_result[0] == 200 else desktop
    assert current["content"] == winner["content"] and current["latest"]["revision"] == "2"
    assert call(SOURCE, ticket=TICKET) == CLOSED
    if winner is phone:
        assert call(SAVE, **phone) == phone_result
    else:
        assert call(SAVE, **phone) == CLOSED
        assert call("sop-capture", scope=EDIT, pair_id=PAIR) == CLOSED


def test_source_preserves_full_resolution_attachments_and_prevents_reference_or_language_loss(staff):  # noqa: F811
    call = staff
    child = draft("CHILD", FOLDER)
    assert save(call, child)[0] == 200
    assert review(call, procedure_id="CHILD")[0] == 200
    source = procedure(procedure_id=KEY, folder=FOLDER).model_dump(mode="json")
    source["translations"][0]["auto_translate_on_save"] = True
    image = Image.new("RGB", (1600, 900), "#0c369f")
    image.putpixel((1599, 899), (245, 39, 8))
    output = BytesIO()
    image.save(output, "PNG")
    raw = output.getvalue()
    media = picture()[0] | {"sha256": sha256(raw).hexdigest(), "size": len(raw)}
    stage(call, media, raw)
    source["steps"][0].update(media=[media], link=dict(procedure_id="CHILD", revision="1"))
    source["translations"][0]["steps"][0]["captions"] = ["Alineado"]
    assert save(call, source, approvers=[OTHER])[0] == 200
    begin(call, scope=EDIT)
    content = call(SOURCE, ticket=TICKET)[1]["content"]
    assert call(SOURCE, ticket=TICKET, sha256=media["sha256"], part=0)[1]["piece"] == piece(media, raw)
    body = revision(content, approvers=[OTHER])
    # A self-link is rejected before the service checks the paired identity.
    with pytest.raises(Rejected):
        call(SAVE, **(body | {"content": content | {"procedure_id": "CHILD"}}))
    for delta in (
        {"procedure_id": "OTHER"},
        {"folder": "North / Other"},
        {"operation": "Mill"},
        {"tags": ["Different"]},
        {"translations": []},
        {"translations": [content["translations"][0] | {"auto_translate_on_save": False}]},
        {"steps": [content["steps"][0] | {"link": None}, content["steps"][1]]},
    ):
        assert call(SAVE, **(body | {"content": content | delta}))[0] == 409
    assert call(SAVE, **(body | {"approvers": []}))[0] == 409
    for change in (
        {"ticket": None},
        {"handoff": {"ordered": False}},
        {"accountable_owner": {"sid": ADMIN.sid}},
        {"expect_no_holds": None},
    ):
        with pytest.raises(Rejected):
            call(SAVE, **(body | change))
    content["translations"][0]["steps"][0]["captions"] = ["Alineado con el borde"]
    assert call(SAVE, **revision(content, approvers=[OTHER]))[0] == 200
    saved = call("procedure", procedure_id=KEY, revision="2")[1]["content"]
    assert saved["translations"] == content["translations"]
    assert saved["steps"][0]["link"] == {"procedure_id": "CHILD", "revision": "1"}
    assert saved["steps"][0]["media"][0]["sha256"] == media["sha256"]


def test_status_changes_and_expiration_cannot_be_overridden_by_the_phone(staff, policies):  # noqa: F811
    call = staff
    source = original(call)
    begin(call, scope=EDIT)
    # A corrupt retained byte outside the requested block must also stop a
    # read. Roll back the injected fault in the detached fixture before review.
    movie, data = clip()
    owner = policies[3]
    digest = movie["sha256"]
    owner.execute("UPDATE companion_service.sop_media SET bytes=%s WHERE sha256=%s", (data[:-1] + b"!", digest))
    try:
        assert call(SOURCE, ticket=TICKET, sha256=digest, part=0) == (409, {"error": "sop_media"})
    finally:
        owner.execute("UPDATE companion_service.sop_media SET bytes=%s WHERE sha256=%s", (data, digest))
    assert review(call, procedure_id=KEY)[1]["outcome"] == "approved"
    assert call(SAVE, **revision(source)) == CLOSED
    assert call(SOURCE, ticket=TICKET) == CLOSED
    policies[3].execute(
        "UPDATE companion_service.sop_capture_inbox SET expires_at=clock_timestamp()-interval '1 second'"
    )
    assert call("sop-phone", ticket=TICKET) == CLOSED
    assert call(SOURCE, ticket=TICKET) == CLOSED


def test_document_permissions_are_required_for_the_paired_source_and_recovered_receipt(staff, lean, crew):  # noqa: F811
    call, enable, _, content = _approved(lean, crew)
    assert save(call, content)[0] == 200
    scope = EDIT | {"procedure_id": content["procedure_id"], "folder": None}
    assert call("sop-capture", OTHER, scope=scope) == ACCESS
    enable("documents", members=[OTHER])
    begin(staff, OTHER, scope)
    enable("documents")
    assert call("sop-phone", OTHER, ticket=TICKET) == ACCESS
    assert call(SOURCE, OTHER, ticket=TICKET) == ACCESS
    enable("documents", members=[OTHER])
    opened = call(SOURCE, OTHER, ticket=TICKET)[1]
    assert opened["content"] == content and "source_snapshot" not in opened
    detached = content | {"steps": [content["steps"][0] | {"document_source": None}]}
    assert call(SAVE, OTHER, **revision(detached)) == CLOSED
    command = revision(content)
    assert call(SAVE, OTHER, **command)[0] == 200
    assert (
        call("procedure", procedure_id=content["procedure_id"], revision="2")[1]["content"]["steps"] == content["steps"]
    )
    enable("documents")
    assert call(SAVE, OTHER, **command) == ACCESS
    assert call("sop-phone", OTHER, ticket=TICKET) == ACCESS

"""Public signed Procedure flows on the repository's detached synthetic database."""

import base64
from io import BytesIO
from uuid import uuid4

import pytest
from docx import Document
from PIL import Image

from book_builder.service.lean_values import scan_grid
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_source_publication import store  # noqa: F401


def stage(call, photo, raw, sid=ADMIN.sid, purpose="instruction"):
    key = str(uuid4())
    body = dict(
        command=key, purpose=purpose, sha256=photo["sha256"], size=len(raw), part=0, data=base64.b64encode(raw).decode()
    )
    original = call("sop-upload", sid, **body)
    assert original[0] == 200 and original == call("sop-upload", sid, **body)


def save(call, content, previous="0", **changes):
    return call(
        "save-procedure",
        content=content,
        expected_revision=previous,
        expected_status="approved" if previous != "0" else None,
        **changes,
    )


def review(call, sid=ADMIN.sid, revision="1", **changes):
    return call(
        "review-procedure",
        sid,
        **(
            dict(
                procedure_id="INS-10",
                revision=revision,
                decision="approve",
                reviewed_languages=["en"],
                note="Checked the photos",
            )
            | changes
        ),
    )


def test_directory_labels_search_and_privacy_on_a_later_draft(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call, folder="Assembly / A & B", tags=["Cell-7"])
    query = {"show": "approved", "directory": True}
    status, response = call("procedures", OPERATOR.sid, search=r"*gauge* & *Cell-7* & *A \& B*", **query)
    assert status == 200
    assert [item["procedure_id"] for item in response["items"]] == ["INS-10"]
    assert "thumbnail" not in response["items"][0]
    locations = response["folder_codes"]
    assert set(locations.values()) == {"Assembly", "Assembly / A & B"}
    code = next(code for code, path in locations.items() if path.endswith("A & B"))
    assert code.startswith("FOLDER/") and len(code) == 27
    status, label = call("procedures", OPERATOR.sid, label_code=code, **query)
    assert status == 200 and len(label["label_grid"]) >= 21
    assert call("procedures", OPERATOR.sid, label_code="REQUEST/SOP", **query)[1]["label_grid"]
    assert not call("procedures", OPERATOR.sid, search="gauge & missing", **query)[1]["items"]
    assert not call("procedures", OPERATOR.sid, search="missing", label_code=code, **query)[1].get("label_grid")
    assert "folder_codes" not in call("procedures", OPERATOR.sid, show="approved")[1]
    assert save(call, procedure(folder="Private / Upcoming").model_dump(mode="json"), "1")[0] == 200
    for sid in (ADMIN.sid, OPERATOR.sid):
        result = call("procedures", sid, **query)[1]
        assert result["folder_codes"] == locations
        assert result["items"][0]["revision"] == "1"
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("procedures", OPERATOR.sid, label_code=code, **query)


def test_visual_draft_assignment_private_media_and_signed_word_copy(lean):  # noqa: F811
    call, enable = lean
    with pytest.raises(Forbidden):
        call("sop-reviewers")
    enable("procedures", supervisors=[OTHER])
    people = call("sop-reviewers")[1]["people"]
    assert {row["sid"] for row in people} == {ADMIN.sid, OTHER}
    with pytest.raises(Forbidden):
        call("sop-reviewers", OPERATOR.sid)
    photo, raw = picture()
    bad, bad_raw = picture("orange", role="bad", alt="Overhang")
    with pytest.raises(Forbidden):
        stage(call, photo, raw, OPERATOR.sid)
    content = procedure(steps=[visual_content()], translations=[], tags=["Left"], signoffs=2).model_dump(mode="json")
    assert save(call, content, approvers=[ADMIN.sid, OPERATOR.sid]) == (409, {"error": "sop_approver"})
    stage(call, photo, raw)
    assert save(call, content, approvers=[ADMIN.sid, OTHER]) == (409, {"error": "sop_media"})
    stage(call, bad, bad_raw)
    assert save(call, content, approvers=[ADMIN.sid, OTHER])[0] == 200
    link = dict(procedure_id="INS-10", revision="1")
    media = dict(**link, sha256=photo["sha256"])
    assert call("sop-media", OPERATOR.sid, **media)[0] == 409
    assert base64.b64decode(call("sop-media", **media)[1]["data"]) == raw
    assert call("procedures", show="mine", search="mix-ups")[1]["items"][0]["step_count"] == 1
    assert call("procedures", show="approved")[1]["items"] == []
    assert call("procedures", OPERATOR.sid, thumbnails=True)[1]["items"] == []
    private = call("procedures", thumbnails=True, kind="critical", tag="left", sort="title")[1]["items"]
    assert private[0]["thumbnail"]["alt"] == photo["alt"]
    assert private[0]["thumbnail"]["mime"] == "image/jpeg"
    assert not call("procedures", kind="video")[1]["items"]
    assert not call("procedures", kind="translated")[1]["items"]
    enable("procedures", supervisors=[OTHER, OPERATOR.sid])
    assert review(call, OPERATOR.sid) == (409, {"error": "sop_approver"})
    assert review(call)[1]["outcome"] == "reviewing"
    assert call("procedures", show="mine")[1]["items"] == []
    word = dict(**link, expected_current="1", language="en", held=False)
    assert call("sop-word", **word)[0] == 409
    assert review(call, OTHER)[1]["outcome"] == "approved"
    enable("procedures")
    assert base64.b64decode(call("sop-media", OPERATOR.sid, **media)[1]["data"]) == raw
    detail = call("procedure", OPERATOR.sid, **link)[1]
    assert not detail.get("approvers") and not detail["reviews"] and ADMIN.sid not in str(detail)
    assert not detail["selected"].get("thumbnail")
    approved = call("procedures", OPERATOR.sid, thumbnails=True, kind="checklist", sort="recent")[1]["items"]
    assert approved[0]["thumbnail"] == private[0]["thumbnail"] and not approved[0].get("open_issues")
    exported = call("sop-word", OPERATOR.sid, **word)[1]
    doc = Document(BytesIO(base64.b64decode(exported["data"])))
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "Read the blue mark." in text and "Overhang" in text and "INS-10" in text
    assert len(doc.inline_shapes) >= 3 and "Critical" in text
    assert save(call, content, "1")[0] == 200
    assert review(call, revision="2")[1]["outcome"] == "reviewing"
    enable("procedures", supervisors=[OTHER])
    assert review(call, OTHER, revision="2")[1]["outcome"] == "approved"
    assert call("sop-word", OPERATOR.sid, **word)[0] == 409
    assert call("sop-media", OPERATOR.sid, **media)[0] == 200
    enable("procedures", off=True)
    with pytest.raises(Forbidden):
        call("sop-media", OPERATOR.sid, **media)


def test_request_assignment_linked_revision_and_private_response(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    request = dict(title="Read the gauge", station="Bench 6", reason="Show the edge to read")
    key = str(uuid4())
    receipt = call("sop-request", OPERATOR.sid, command=key, **request)
    assert receipt[0] == 200 and receipt == call("sop-request", OPERATOR.sid, command=key, **request)
    assert call("sop-requests", OTHER)[1]["items"] == []
    assign = dict(request_id=receipt[1]["reference"], expected_version="1", decision="assigned", assignee=ADMIN.sid)
    with pytest.raises(Forbidden):
        call("sop-decide", OPERATOR.sid, **assign)
    assert call("sop-decide", **assign)[0] == 200
    assert call("sop-decide", **assign)[0] == 409
    finish = dict(
        request_id=assign["request_id"],
        expected_version="2",
        decision="completed",
        note="See step two",
        link={"procedure_id": "INS-10", "revision": "1"},
    )
    assert call("sop-decide", **finish)[0] == 409
    publish(call)
    assert call("sop-decide", **finish)[0] == 200
    own = call("sop-requests", OPERATOR.sid, closed=True)[1]["items"][0]
    assert own["link"] == finish["link"] and own["note"] == finish["note"]
    assert ADMIN.sid not in str(own)
    linked = procedure(
        procedure_id="SETUP",
        steps=[visual_content(media=[], link=finish["link"])],
        translations=[],
    ).model_dump(mode="json")
    assert save(call, linked)[0] == 200
    assert review(call, procedure_id="SETUP")[1]["outcome"] == "approved"
    waiting = linked | {"procedure_id": "WAITING"}
    assert save(call, waiting)[0] == 200
    assert not call("procedure", procedure_id="WAITING")[1].get("link_grids")
    publish(call, "1", title="Use a second gauge")
    assert review(call, procedure_id="WAITING") == (409, {"error": "sop_link"})
    assert review(call, procedure_id="WAITING", decision="return", reviewed_languages=[])[1]["outcome"] == "returned"
    assert call("procedures", show="returned")[1]["items"][0]["procedure_id"] == "WAITING"
    result = call("procedure", OPERATOR.sid, procedure_id="SETUP")[1]
    assert result["content"]["steps"][0]["link"]["revision"] == "1"
    assert result["link_grids"] == {"INS-10/1": list(scan_grid("REV/INS-10/1"))}
    assert result["grid"] == list(scan_grid("SOP/SETUP"))
    assert result["links_changed"] == [{"procedure_id": "INS-10", "revision": "2"}]
    word = call(
        "sop-word", OPERATOR.sid, procedure_id="SETUP", revision="1", language="en", expected_current="1", held=False
    )[1]
    document = Document(BytesIO(base64.b64decode(word["data"])))
    wording = "\n".join(p.text for p in document.paragraphs)
    assert "REV/INS-10/1" in wording and "SOP/INS-10" not in wording
    assert call("procedures", show="linked")[1]["items"][0]["procedure_id"] == "SETUP"
    assert save(call, linked, "1") == (409, {"error": "sop_link"})


def test_record_scope_timing_stop_proof_assignment_filters_and_hold_resolution(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    content = procedure(
        steps=[visual_content(media=[], require_photo=True), visual_content(media=[])],
        translations=[],
    ).model_dump(mode="json")
    assert save(call, content)[0] == 200 and review(call)[1]["outcome"] == "approved"
    work = dict(
        procedure_id="INS-10",
        revision="1",
        expected_current="1",
        job="J55",
        operation="Test",
        serial="S01",
        language="en",
        operator_name="Lee",
        quantity=4,
    )
    # The library can remain the same size while a job changes the printed stop warning.
    from hashlib import sha256

    def snapshot(held):
        status, result = call("procedures", show="approved", directory=True, archive_check="all")
        assert status == 200 and result["items"] == [] and result["next_offset"] is None
        record = f"INS-10\t1\t{int(held)}\t\t\n"
        assert result["archive_snapshot"] == sha256(record.encode()).hexdigest()

    snapshot(False)
    start = call("sop-start", OPERATOR.sid, **work)[1]
    proof, raw = picture("green", role="show", alt="Bent corner")
    stage(call, proof, raw, OPERATOR.sid, "evidence")
    run = dict(
        **work,
        action="run",
        start_id=start["reference"],
        stopped=True,
        note="Wrong label",
        answers=[dict(step=1, value="fail", comment="Edge bent", evidence=proof)],
    )
    assert call("record-procedure", OPERATOR.sid, **(run | {"serial": "S02"})) == (409, {"error": "sop_start"})
    held = call("record-procedure", OPERATOR.sid, **run)[1]
    assert held["outcome"] == "held"
    snapshot(True)
    record = dict(procedure_id="INS-10", revision="1", record_id=held["reference"])
    assert call("sop-start", OPERATOR.sid, **work) == (409, {"error": "lean_hold"})
    source = dict(procedure_id="INS-10", revision="1")
    assert not call("procedure", **source)[1]["held"]
    assert not call("procedure", **source, job="J56", operation="Test")[1]["held"]
    library = dict(**source, check_library_holds=True)
    assert call("procedure", **library)[1]["held"]
    assert call("procedure", OPERATOR.sid, **library)[0] == 409
    link = dict(**source, require_current_approval=True)
    assert call("procedure", OPERATOR.sid, **link) == (409, {"error": "lean_not_approved"})
    export = dict(**library, language="en", expected_current="1")
    assert call("sop-word", **export, held=False)[0] == 409
    assert call("sop-word", **export, held=True)[0] == 200
    assert save(call, content, "1", expect_no_holds=True) == (409, {"error": "lean_hold"})
    assert call("sop-media", **record, sha256=proof["sha256"])[0] == 200
    with pytest.raises(Forbidden):
        call("sop-media", OPERATOR.sid, **record, sha256=proof["sha256"])
    assert call("sop-media", procedure_id="INS-10", revision="1", sha256=proof["sha256"])[0] == 409
    assign = dict(**record, assignee=ADMIN.sid, expected_version="0")
    assert call("sop-assign", **assign)[0] == 200 and call("sop-assign", **assign)[0] == 409
    query = dict(procedure_id="INS-10", show="critical", search="S01")
    row = call("procedure-log", **query)[1]["entries"][0]
    assert row["critical_failed"] == [1] and row["stopped"] and row["started_at"]
    assert row["actor"] == OPERATOR.sid and row["operator_name"] == "Lee" and row["quantity"] == 4
    assert row["assignee"]["sid"] == ADMIN.sid
    assert not call("procedure-log", **query, end_date="2020-01-01")[1]["entries"]
    assert call("procedures", show="issues")[1]["items"][0]["open_issues"] == 1
    assert call("resolve-record", **record, resolution="Replaced and inspected")[0] == 200
    assert not call("procedure", **library)[1]["held"]
    snapshot(False)
    assert call("procedure", OPERATOR.sid, **link)[0] == 200
    assert call("sop-word", **export, held=True)[0] == 409
    assert save(call, content, "1", expect_no_holds=True)[0] == 200
    assert call("record-procedure", OPERATOR.sid, **run) == (409, {"error": "sop_start"})
    assert call("procedures", show="issues")[1]["items"] == []


def test_due_review_feedback_and_edited_french_word_copy(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    photo, raw = picture()
    stage(call, photo, raw)
    local = dict(
        title="Vérifier",
        instruction="Mesurez au repère.",
        expected="Douze à quatorze.",
        warning="Arrêtez en cas de doute.",
        fields=[dict(label="Motif", text="Éviter les erreurs.")],
        captions=["Repère bleu"],
    )
    translation = dict(title="Contrôle du repère", language="fr-CA", steps=[local])
    step = visual_content(
        fields=[{"label": "Reason", "text": "Avoid errors."}],
        warning="Stop if unsure.",
        media=[photo],
        check=dict(kind="measure", minimum="12", maximum="14", unit="mm"),
    )
    content = procedure(
        steps=[step],
        translations=[translation],
        review_on="2025-02-01",
        folder="Fixture",
        tags=["QA"],
    ).model_dump(mode="json")
    assert save(call, content)[0] == 200
    assert review(call)[0] == 409
    assert review(call, reviewed_languages=["en", "fr-CA"])[1]["outcome"] == "approved"
    due = call("procedures", show="due", search="repère", kind="translated", folder="fixture", sort="due")
    assert due[1]["items"][0]["folder"] == "Fixture"
    assert not call("procedures", folder="Not this folder")[1]["items"]
    work = dict(
        procedure_id="INS-10",
        revision="1",
        expected_current="1",
        language="fr-CA",
        job="J55",
        operation="Final",
        serial="00001",
    )
    status, exported = call(
        "sop-word",
        OPERATOR.sid,
        **work,
        held=False,
        paper=dict(
            orientation="landscape",
            colour="teal",
            watermark="Formation",
            cover=True,
            steps_per_page=1,
        ),
    )
    assert status == 200
    doc = Document(BytesIO(base64.b64decode(exported["data"])))
    section = doc.sections[0]
    assert section.page_width > section.page_height and "Formation" in section.footer.paragraphs[0].text
    text = "\n".join(p.text for p in doc.paragraphs)
    for value in [
        "Révision 1",
        "Critique",
        "Repère bleu",
        "Avertissement",
        "12 – 14 mm",
        "J55",
        "00001",
        "Réalisé par",
    ]:
        assert value in text
    assert "Stop if unsure." not in text
    assert "SOP/INS-10" in text and "Historique des révisions · HISTORY/INS-10" in text
    current, history, illustration = [
        doc.part.related_parts[key].blob for key in doc.element.xpath(".//a:blip/@r:embed")
    ]
    assert illustration == raw
    for data, route in ((current, "SOP/INS-10"), (history, "HISTORY/INS-10")):
        grid = scan_grid(route)
        side = len(grid) + 8
        with Image.open(BytesIO(data)) as image:
            assert image.width == image.height and image.width >= side
            modules = image.convert("L").resize((side, side), Image.Resampling.NEAREST)
            white = "0" * side
            expected = [white] * 4 + ["0000" + row + "0000" for row in grid] + [white] * 4
            for y, row in enumerate(expected):
                assert [modules.getpixel((x, y)) for x in range(side)] == [0 if bit == "1" else 255 for bit in row]
    request = dict(**work, action="feedback", step=1, note="Show a second angle.")
    feedback = call("record-procedure", OPERATOR.sid, **request)[1]
    source = dict(procedure_id="INS-10", revision="1", record_id=feedback["reference"])
    assert call("sop-assign", **source, expected_version="0", assignee=OTHER)[0] == 200
    log = call("procedure-log", OTHER, procedure_id="INS-10", open_only=True, show="feedback")[1]
    assert log["entries"][0]["assignee"]["sid"] == OTHER
    assert log["entries"][0]["step"] == 1 and log["entries"][0]["language"] == "fr-CA"
    assert call("resolve-record", OTHER, **source, resolution="Captured on the next draft.")[0] == 200
    assert call("sop-assign", **source, expected_version="1", assignee=ADMIN.sid)[0] == 409
    assert call("procedure-log", procedure_id="INS-10", open_only=True)[1]["entries"] == []
    assert call("procedure-log", procedure_id="INS-10", search="next draft")[1]["entries"][0]["resolved_by"] == OTHER

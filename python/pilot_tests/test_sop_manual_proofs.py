"""Editable signed exports and team tags on new revisions of synthetic procedures."""

from base64 import b64decode
from io import BytesIO
from uuid import uuid4

from docx import Document
from docx.shared import Inches

from book_builder.service.lean_values import scan_grid
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_service import review, save
from pilot_tests.test_source_publication import store  # noqa: F401


def test_signed_editable_seven_section_cover_keeps_sources_history_and_training(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call, revision_note="First clearance check")
    fields = [
        ("Why we check", "Verify the bracket fits."),
        ("Scope", "Only the sample fixture."),
        ("Responsibility", "Assigned inspector."),
        ("Equipment", "Calibrated rule."),
        ("Safety", "Check the fixture."),
        ("Acceptance", "12 to 14 mm"),
        ("Record", "Keep the reading with the job."),
    ]
    sections = [dict(position=i, heading=heading, text=text) for i, (heading, text) in enumerate(fields, 1)]
    sections[4]["quote"] = dict(step=1, field="warning")
    sections[5]["quote"] = dict(step=2, field="expected")
    paper = dict(
        cover=True, cover_notes=dict(language="en", sections=sections), orientation="landscape", steps_per_page=1
    )
    data = procedure(paper=paper, revision_note="Add the safety and acceptance notes").model_dump(mode="json")
    assert save(call, data, "1")[0] == 200
    assert review(call, revision="2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
    assert save(call, data | {"revision_note": "Private wording in draft three"}, "2")[0] == 200
    args = dict(procedure_id="INS-10", revision="2")
    detail = call("procedure", OPERATOR.sid, **args)[1]
    assert detail["history_grid"] == list(scan_grid("HISTORY/INS-10"))
    assert [row["revision"] for row in detail["history"]] == ["2", "1"]
    assert not call("procedure", ADMIN.sid, procedure_id="INS-10", revision="3")[1].get("history_grid")
    request = dict(**args, expected_current="2", held=False)
    reply = call("sop-word", OPERATOR.sid, **request, language="en")[1]
    assert reply["language"] == "en" and reply["revision"] == "2"
    document = Document(BytesIO(b64decode(reply["data"], validate=True)))
    assert document.sections[0].page_width == Inches(11)
    assert document.sections[0].page_height == Inches(8.5)
    text = "\n".join(p.text for p in document.paragraphs)
    assert "HISTORY/INS-10" in text and "SOP/INS-10" in text and len(document.inline_shapes) == 2
    assert "First clearance check" in text and "Private wording" not in text
    assert "requires reassessment" in text and "Date raised " + detail["raised_on"] in text
    assert "Revision saved " + detail["saved_on"] in text
    assert detail["author"] is None and ADMIN.sid not in text
    assert sum(bool(p.paragraph_format.page_break_before) for p in document.paragraphs) >= 2
    for heading, body in fields:
        row = next(p for p in document.paragraphs if p.runs and p.runs[0].text == heading)
        assert row.runs[0].bold and row.text.endswith(body)
        if heading in ("Safety", "Acceptance"):
            assert f"Step {1 if heading == 'Safety' else 2}" in row.text
        row.runs[-1].text = "\nLocal edit for " + heading
    updated = BytesIO()
    document.save(updated)
    edited = Document(BytesIO(updated.getvalue()))
    assert sum("Local edit for " in p.text for p in edited.paragraphs) == 7
    assert call("procedure", OPERATOR.sid, **args)[1]["content"] == detail["content"]
    localized = call("sop-word", OPERATOR.sid, **request, language="es")[1]
    assert localized["language"] == "es"
    translated = Document(BytesIO(b64decode(localized["data"])))
    words = "\n".join(p.text for p in translated.paragraphs)
    assert "HISTORY/INS-10" in words and "Notas" in words and "Calibrated rule" not in words


def test_new_team_tags_restrict_history_and_export_only_on_approval(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    group = dict(name="Night readers", tags=["Shift B"], folders=[], members=[OTHER])
    assert call("sop-set-access", **proposal(call, {"groups": [group]}))[0] == 200
    members = ("TEST-01", "TEST-02")
    for key in members:
        first = procedure(procedure_id=key, folder="Shop / Inspection", tags=["Fixture"]).model_dump(mode="json")
        assert save(call, first)[0] == 200
        assert review(call, procedure_id=key, reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
        update = first | {
            "tags": ["Shift B"],
            "requires_reverification": False,
            "revision_note": "Review the new reading group",
        }
        command = str(uuid4())
        created = save(call, update, "1", command=command, expect_no_holds=True)
        assert created[1]["reference"] == key and created[1]["revision"] == "2" and created[1]["outcome"] == "draft"
        assert save(call, update, "1", command=command, expect_no_holds=True) == created
        visible = call("procedure", OPERATOR.sid, procedure_id=key)[1]
        assert visible["selected"]["revision"] == "1" and len(visible["history"]) == 1
    for key in members:
        assert review(call, procedure_id=key, revision="2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
        assert call("procedure", OPERATOR.sid, procedure_id=key) == (409, {"error": "lean_missing"})
        assert call("procedure", OPERATOR.sid, procedure_id=key, revision="1") == (409, {"error": "lean_missing"})
        request = dict(procedure_id=key, revision="2", expected_current="2", language="en", held=False)
        assert call("sop-word", OPERATOR.sid, **request) == (409, {"error": "lean_missing"})
        assert call("sop-word", OTHER, **request)[0] == 200
        allowed = call("procedure", OTHER, procedure_id=key)[1]
        assert [row["revision"] for row in allowed["history"]] == ["2", "1"]
        assert allowed["content"]["tags"] == ["Shift B"] and not allowed["content"]["requires_reverification"]
    assert not call("procedures", OPERATOR.sid, show="approved", directory=True)[1]["items"]
    assert len(call("procedures", OTHER, show="approved", directory=True)[1]["items"]) == 2

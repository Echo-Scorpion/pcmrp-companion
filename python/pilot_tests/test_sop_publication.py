"""Signed, synthetic coverage of stable scanner targets and pinned linked work."""

from base64 import b64decode, b64encode
from datetime import UTC, date, datetime
from io import BytesIO
from uuid import uuid4

from docx import Document
from docx.shared import Inches
from PIL import Image
from pypdf import PdfReader

from book_builder.service.lean_values import scan_grid
from book_builder.service.sop_access import SopReadPolicy
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import begin, link
from pilot_tests.test_posted_guides import NO_ACCESS, activate, posted  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_skills_station import answer, prepare
from pilot_tests.test_skills_training import COURSE, GAUGE, TRAINEE
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import review, save, stage
from pilot_tests.test_source_publication import store  # noqa: F401


def test_scanner_tracks_only_approved_versions_and_preserves_date_raised(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    publish(call)
    key = dict(procedure_id="INS-10")
    first = call("procedure", OPERATOR.sid, **key)[1]
    assert first["grid"] == list(scan_grid("SOP/INS-10"))
    assert date.fromisoformat(first["raised_on"]) == date.fromisoformat(first["saved_on"])
    content = procedure(title="New gauge position").model_dump(mode="json")
    assert save(call, content, "1")[0] == 200
    for sid in (OPERATOR.sid, ADMIN.sid):
        result = call("procedure", sid, **key)[1]
        assert result["selected"]["revision"] == "1"
        assert result["saved_on"] == first["saved_on"]
    assert review(call, revision="2", reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
    current = call("procedure", OPERATOR.sid, **key)[1]
    assert current["grid"] == first["grid"]
    assert current["selected"]["revision"] == "2"
    assert current["content"]["title"] == "New gauge position"
    assert current["raised_on"] == first["raised_on"] <= current["saved_on"]
    assert not current["author"] and not current["reviews"]
    assert call("procedure", OPERATOR.sid, **key, revision="1")[1]["content"] == first["content"]


def test_link_pause_binds_preview_to_approved_links_and_open_work(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    assert "pause_changed_links" not in SopReadPolicy().model_dump(mode="json")
    publish(call)
    child = dict(procedure_id="INS-10", revision="1")
    parent = procedure(procedure_id="SETUP", steps=[visual_content(media=[], link=child)], translations=[])
    assert save(call, parent.model_dump(mode="json"))[0] == 200
    assert review(call, procedure_id="SETUP")[1]["outcome"] == "approved"
    policy = dict(groups=[], pause_changed_links=True)
    stale = proposal(call, policy)
    work = dict(procedure_id="SETUP", revision="1", expected_current="1", language="en", job="J55", operation="Test")
    plan = dict(
        procedure_id="SETUP",
        revision="1",
        worker_sid=OPERATOR.sid,
        station="Inspection",
        schedule={"first_on": datetime.now(UTC).date().isoformat(), "due_time": "23:59", "zone": "UTC"},
        instruction="Check the setup.",
    )
    task = link(call, plan)
    publish(call, "1", title="Use the second gauge")
    wanted = call("procedure", OPERATOR.sid, procedure_id="SETUP")[1]
    assert wanted["links_changed"] == [dict(child, revision="2")]
    assert not wanted.get("link_review_required")
    refused = (409, {"error": "sop_access_changed"})
    assert call("sop-set-access", **stale, reviewed_links=True) == refused
    before = proposal(call, policy)
    command = str(uuid4())
    started = call("sop-start", OPERATOR.sid, command=command, **work)
    assert started[0] == 200
    assert call("sop-set-access", **before, reviewed_links=True) == refused
    preview = call("sop-access", proposed=policy)[1]["preview"]
    assert preview["link_pause_changed"] and preview["link_revisions"] == 1
    assert preview["linked_tasks"] == preview["linked_starts"] == 1
    ready = proposal(call, policy)
    assert call("sop-set-access", **ready) == refused
    assert call("sop-set-access", **ready, reviewed_links=True)[0] == 200
    paused = call("procedure", OPERATOR.sid, procedure_id="SETUP")[1]
    assert paused["link_review_required"] and paused["content"] == wanted["content"]
    assert call("sop-start", OPERATOR.sid, command=command, **work) == started
    run = dict(**work, action="run", start_id=started[1]["reference"], answers=[dict(step=1, value="pass")])
    conflict = (409, {"error": "sop_link"})
    assert call("sop-start", OPERATOR.sid, **work) == conflict
    assert call("record-procedure", OPERATOR.sid, **run) == conflict
    assert call("task-start", OPERATOR.sid, **begin(task)) == conflict
    assert call("record-procedure", OPERATOR.sid, **work, action="feedback", note="Review the new gauge.")[0] == 200
    assert call("sop-set-access", **proposal(call, {"groups": []}), reviewed_links=True)[0] == 200
    assert call("record-procedure", OPERATOR.sid, **run)[1]["outcome"] == "recorded"


def test_posted_pdf_uses_approved_step_groups_in_both_languages_without_sharing_settings(posted):  # noqa: F811
    call, _, view = posted
    for size in (2, 4, 6):
        key = {"procedure_id": f"GROUP-{size}"}

        def steps(prefix):
            return [
                dict(
                    title=prefix + str(i),
                    instruction="Read." if prefix == "Gauge" else "Lea.",
                    expected="OK",
                    warning="Stop." if prefix == "Gauge" else "Alto.",
                )
                for i in range(1, 8)
            ]

        content = procedure(
            **key,
            steps=steps("Gauge"),
            paper={"steps_per_page": size},
            translations=[dict(language="es", title="Lecturas", steps=steps("Lectura"))],
        )
        assert save(call, content.model_dump(mode="json"))[0] == 200
        assert review(call, **key, reviewed_languages=["en", "es"])[1]["outcome"] == "approved"
        token = activate(call, key)
        for language, prefix, warning in (("en", "Gauge", "Stop."), ("es", "Lectura", "Alto.")):
            visible = view(token, language=language)[1]
            assert "paper" not in visible and "steps_per_page" not in visible
            raw = view(token, "pdf", language=language)[1]
            assert "paper" not in raw and "steps_per_page" not in raw
            reader = PdfReader(BytesIO(b64decode(raw["data"], validate=True)))
            groups = []
            for page in reader.pages:
                text = page.extract_text()
                group = [i for i in range(1, 8) if prefix + str(i) in text]
                assert len(group) <= size and key["procedure_id"] in text
                if group:
                    groups.append(group)
            assert [n for group in groups for n in group] == list(range(1, 8))
            assert all((group[0] - 1) // size == (group[-1] - 1) // size for group in groups)
            assert sum(page.extract_text().count(warning) for page in reader.pages) == 7


def test_expanded_portrait_original_and_file_on_posted_and_editable_word_copies(posted):  # noqa: F811
    call, _, view = posted
    photo, raw = picture()
    stage(call, photo, raw)
    buffer = BytesIO()
    Image.new("RGB", (160, 320), color="orange").save(buffer, format="PNG")
    inline = dict(mime="image/png", data=b64encode(buffer.getvalue()).decode(), alt="Vertical mark")
    content = procedure(
        steps=[dict(title="Mark", instruction="Read the mark.", expected="Flush.", photo=inline, media=[photo])],
        translations=[],
        paper={"full_images": True, "steps_per_page": 2},
    )
    assert save(call, content.model_dump(mode="json"))[0] == 200
    assert review(call)[1]["outcome"] == "approved"
    token = activate(call)
    reader = PdfReader(BytesIO(b64decode(view(token, "pdf")[1]["data"], validate=True)))
    transforms = [args for page in reader.pages for args, kind in page.get_contents().operations if kind == b"cm"]
    assert any(args[0] == 215 and args[3] == 430 for args in transforms)
    assert any(args[0] == 516 and args[3] == 290.25 for args in transforms)
    request = dict(procedure_id="INS-10", revision="1", expected_current="1", held=False, language="en")
    for orientation, large, height in (("portrait", False, 3), ("portrait", True, 5.5), ("landscape", True, 4)):
        paper = dict(orientation=orientation, full_images=large, steps_per_page=2)
        status, reply = call("sop-word", OPERATOR.sid, **request, paper=paper)
        assert status == 200
        word = Document(BytesIO(b64decode(reply["data"], validate=True)))
        # The first inline image is the ordinary station code.
        _, upright, wide = word.inline_shapes
        assert upright.height == Inches(height) and upright.width == Inches(height / 2)
        assert wide.width == Inches(6 if large else 3.8)
        text = "\n".join(p.text for p in word.paragraphs)
        assert inline["alt"] in text and photo["alt"] in text


def test_full_photos_and_changed_links_on_station_and_posted_readers(posted):  # noqa: F811
    call, enable, view = posted
    publish(call)
    photo, raw = picture()
    stage(call, photo, raw)
    child = dict(procedure_id="INS-10", revision="1")
    key = {"procedure_id": "SETUP"}
    parent = procedure(
        **key,
        steps=[visual_content(media=[photo], link=child)],
        translations=[],
        paper={"full_images": True, "watermark": "Fixture copy"},
    )
    assert save(call, parent.model_dump(mode="json"))[0] == 200
    assert review(call, **key)[1]["outcome"] == "approved"
    token = activate(call, key)
    page = view(token)[1]
    assert page["full_images"] and "paper" not in page and "raised_on" not in page
    assert "full_images" not in view(token, "status")[1]
    reader = PdfReader(BytesIO(b64decode(view(token, "pdf")[1]["data"], validate=True)))
    transforms = [args for sheet in reader.pages for args, kind in sheet.get_contents().operations if kind == b"cm"]
    assert any(args[0] == 516 and args[3] == 290.25 for args in transforms)
    linked = GAUGE | key | {"procedure_revision": "1"}
    code, keys = prepare(call, enable, COURSE | {"sections": [dict(title="Inspect", items=[linked])]})
    lesson = call("skills-page", TRAINEE, skill_id="GAUGE", **keys)[1]
    assert lesson["full_images"] and not lesson["content"].get("paper") and "Fixture copy" not in str(lesson)
    publish(call, "1", title="Check another gauge")
    assert view(token) == view(token, "pdf") == NO_ACCESS
    warning = call("skills-page", TRAINEE, skill_id="GAUGE", **keys)
    assert warning[0] == 200 and warning[1]["link_change_warning"]
    assert "links_changed" not in warning[1]
    rule = proposal(call, {"pause_changed_links": True, "groups": []})
    assert call("sop-set-access", **rule, reviewed_links=True)[0] == 200
    assert "GAUGE" in call("skills-class", TRAINEE, **keys)[1]["blocked"]
    denied = (409, {"error": "skills_changed"})
    assert call("skills-page", TRAINEE, skill_id="GAUGE", **keys) == denied
    assert call("skills-illustration", TRAINEE, skill_id="GAUGE", sha256=photo["sha256"], **keys) == denied
    assert answer(call, code, keys, skill="GAUGE", answers=[1]) == denied
    assert view(token, "status") == NO_ACCESS

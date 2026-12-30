"""Synthetic SOP cover checks at the saved revision and editable document boundaries."""

import base64
from io import BytesIO

import pytest
from docx import Document
from docx.shared import Inches
from pydantic import ValidationError

from book_builder.service import sop_word
from book_builder.service.lean_procedures import ProcedureSummary, ReviewEvidence, SaveProcedure
from book_builder.service.lean_values import LeanConflict, scan_grid
from book_builder.service.sop_values import SopLink
from pilot_tests.test_lean_rules import CONTEXT, procedure


def cover(**changes):
    return {
        "cover": True,
        "cover_notes": {
            "language": "en",
            "sections": [
                {"position": 1, "heading": "Purpose", "text": "Final fit check"},
                {
                    "position": 5,
                    "heading": "Safety",
                    "text": "Check the fixture.",
                    "quote": {"step": 1, "field": "warning"},
                },
            ],
        }
        | changes,
    }


def test_saved_cover_keeps_authored_sections_and_exact_excerpts_without_changing_old_receipts():
    previous = procedure(paper={"cover": True})
    assert previous.paper.model_dump_json() == (
        '{"orientation":"portrait","steps_per_page":4,"cover":true,'
        '"colour":"navy","watermark":null,"full_images":false}'
    )
    command = SaveProcedure(
        expected_context=CONTEXT, content=procedure(paper=cover()), expected_revision="0", expected_status=None
    )
    reopened = SaveProcedure.model_validate_json(command.model_dump_json())
    purpose, safety = reopened.content.paper.cover_notes.sections
    assert purpose.quote is None and purpose.text == "Final fit check"
    assert safety.quote.step == 1 and safety.text == "Check the fixture."


def test_a_cover_cannot_hide_notes_duplicate_sections_or_misattribute_a_step():
    first, warning = cover()["cover_notes"]["sections"]
    for paper in (
        cover() | {"cover": False},
        cover(language="es"),
        cover(sections=[]),
        cover(sections=[first, first]),
        cover(sections=[first, warning | {"heading": "PURPOSE "}]),
        cover(sections=[first | {"position": n} for n in range(1, 9)]),
        cover(sections=[first | {"heading": " "}]),
        cover(sections=[first | {"text": "Reset\u202e status"}]),
        cover(sections=[first | {"text": "x" * 1201}]),
        cover(sections=[first | {"link": "file:///example"}]),
        cover(sections=[warning | {"text": "Invented warning"}]),
        cover(sections=[warning | {"quote": {"step": 2, "field": "warning"}}]),
        cover(sections=[warning | {"quote": {"step": 3, "field": "warning"}}]),
        cover(sections=[warning | {"quote": {"step": 1, "field": "detail"}}]),
        cover(sections=[warning | {"quote": {"step": 1, "field": "warning", "label": "Forged"}}]),
    ):
        with pytest.raises(ValidationError):
            procedure(paper=paper)


def test_changing_a_quoted_step_requires_a_fresh_choice_or_explicit_author_wording():
    steps = procedure().model_dump(mode="json")["steps"]
    steps[0]["fields"] = [{"label": "Tools", "text": "Gauge A"}]
    item = {
        "position": 4,
        "heading": "Equipment",
        "text": "Gauge A",
        "quote": {"step": 1, "field": "detail", "label": "Tools"},
    }
    procedure(paper=cover(sections=[item]), steps=steps, translations=[])
    steps[0]["fields"][0]["text"] = "Gauge B"
    with pytest.raises(ValidationError):
        procedure(paper=cover(sections=[item]), steps=steps, translations=[])
    procedure(paper=cover(sections=[item | {"quote": None, "text": "Gauge B or C"}]), steps=steps, translations=[])


def approved():
    steps = procedure().model_dump(mode="json")["steps"]
    steps[1]["link"] = {"procedure_id": "GAUGE", "revision": "6"}
    content = procedure(paper=cover(), steps=steps)
    selected = ProcedureSummary(
        procedure_id="INS-10",
        revision="3",
        title=content.title,
        station=content.station,
        part_number=content.part_number,
        operation=None,
        languages=content.languages(),
        status="approved",
        requires_reverification=True,
        revision_note=content.revision_note,
        changed_at="2026-11-02",
        approvals=1,
        signoffs=1,
    )
    current = selected.model_copy(update={"revision": "4", "revision_note": "Later limit"})
    return {
        "content": content,
        "selected": selected,
        "current": current,
        "author": "private-author",
        "author_name": "Lee Example",
        "reviews": [
            ReviewEvidence(
                reviewer="private-reviewer",
                reviewer_name="Jo Example",
                reviewed_at="2026-11-02",
                decision="approved",
                note="Fit confirmed",
            )
        ],
        "held": True,
        "grid": scan_grid("SOP/INS-10"),
        "link_grids": {"GAUGE/6": scan_grid("REV/GAUGE/6")},
        "links_changed": [SopLink(procedure_id="GAUGE", revision="9")],
        "history": [
            current,
            selected,
            selected.model_copy(update={"revision": "2", "status": "returned", "revision_note": "Private draft"}),
            selected.model_copy(update={"revision": "1", "revision_note": "Initial issue"}),
        ],
        "next_offset": None,
    }


def editable_copy(info, **changes):
    query = sop_word.SopWordQuery(
        **(
            dict(
                expected_context=CONTEXT,
                procedure_id="INS-10",
                revision="3",
                expected_current="4",
                language="en",
                held=True,
                job="WO-20",
                operation="Inspect",
                operation_id=2,
            )
            | changes
        )
    )
    return Document(BytesIO(base64.b64decode(sop_word.approved_word(None, query, info))))


def test_word_keeps_identity_and_hold_on_each_letter_page_and_uses_only_saved_sections():
    info = approved()
    override = cover(sections=({"position": 1, "heading": "Unapproved", "text": "Override"},))
    doc = editable_copy(info, paper=override | {"orientation": "landscape", "watermark": "Practice"})
    page = doc.sections[0]
    assert page.page_width == Inches(11) and page.page_height == Inches(8.5)
    header = page.header.paragraphs[0].text
    assert "INS-10" in header and "Revision 3" in header and "Current revision 4" in header and "Hold" in header
    assert "Practice" in page.footer.paragraphs[0].text and "Editable copy" in page.footer.paragraphs[0].text
    text = "\n".join(p.text for p in doc.paragraphs)
    for word in (
        "Final fit check",
        "Safety",
        "Step 1",
        "Check the fixture.",
        "REV/GAUGE/6",
        "Revision 9",
        "WO-20",
        "Operation 2",
        "Lee Example",
        "Jo Example",
        "Fit confirmed",
        "Initial issue",
    ):
        assert word in text
    assert len(doc.inline_shapes) == 2
    for word in ("Private draft", "Later limit", "private-author", "private-reviewer", "Override", "Unapproved"):
        assert word not in text


def test_all_seven_approved_sections_remain_editable_in_word_in_the_saved_order():
    info = approved()
    source = info["content"].model_dump(mode="json")
    sections = [{"position": i, "heading": f"Heading {i}", "text": f"Approved content {i}."} for i in range(1, 8)]
    source["paper"] = cover(sections=sections)
    info["content"] = procedure(**source)
    document = editable_copy(info)
    words = "\n".join(p.text for p in document.paragraphs)
    start = 0
    for item in sections:
        start = words.index(item["heading"], start) + len(item["heading"])
        start = words.index(item["text"], start) + len(item["text"])
        assert words.count(item["text"]) == 1
    # Editable text must survive a round-trip through an ordinary Word reader.
    target = next(p for p in document.paragraphs if "Approved content 5." in p.text)
    target.text = "Revised note for the next approval"
    copy = BytesIO()
    document.save(copy)
    reopened = Document(BytesIO(copy.getvalue()))
    assert any(p.text == target.text for p in reopened.paragraphs)
    assert info["content"].paper.cover_notes.sections[4].text == "Approved content 5."


def test_editable_revision_uses_utc_and_signoff_count_without_raw_account_ids():
    info = approved()
    info["selected"] = info["selected"].model_copy(
        update={"changed_at": "2026-12-31T23:00:00-06:00", "review_on": "2027-06-05"}
    )
    info["author_name"] = None
    info["reviews"] = [row.model_copy(update={"reviewer_name": None}) for row in info["reviews"]]
    text = "\n".join(p.text for p in editable_copy(info).paragraphs)
    for label in ("Approved 2027-01-01", "Review by 2027-06-05", "Signatures 1/1", "Fit confirmed"):
        assert label in text
    assert text.count("Name unavailable") == 2
    assert "private-reviewer" not in text and "private-author" not in text


def test_translated_word_does_not_leak_source_excerpts_and_rechecks_approval():
    info = approved()
    doc = editable_copy(info, language="es")
    page = doc.sections[0]
    assert page.page_width == Inches(8.5) and page.page_height == Inches(11)
    assert "En espera" in page.header.paragraphs[0].text
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "Revise el soporte." in text and "REV/GAUGE/6" in text and "Notas" in text
    assert "Check the fixture." not in text and "Final fit check" not in text
    for changes in ({"held": False}, {"revision": "4"}, {"expected_current": "3"}, {"language": "fr"}):
        with pytest.raises(LeanConflict, match="stale_lean"):
            editable_copy(info, **changes)
    with pytest.raises(LeanConflict, match="stale_lean"):
        editable_copy(info | {"selected": info["selected"].model_copy(update={"status": "draft"})})


def test_word_marks_only_the_superseded_child_when_both_revisions_appear_on_the_same_cover():
    info = approved()
    data = info["content"].model_dump(mode="json")
    data["steps"][0]["link"] = {"procedure_id": "GAUGE", "revision": "9"}
    info["content"] = procedure(**data)
    info["link_grids"]["GAUGE/9"] = scan_grid("REV/GAUGE/9")
    doc = editable_copy(info)
    labels = [p.text for p in doc.paragraphs if "GAUGE/" in p.text]
    # The cover lists the approved links beside the two QR codes. Each
    # corresponding step also retains its own revision when read separately.
    assert len(labels) == 4 and len(doc.inline_shapes) == 3
    for current, replaced in (labels[:2], labels[2:]):
        assert "REV/GAUGE/9" in current and "Review" not in current
        assert "REV/GAUGE/6" in replaced and "Review" in replaced

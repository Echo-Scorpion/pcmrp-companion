"""Synthetic steps for the saved and editable formatting boundaries."""

import pytest
from pydantic import ValidationError

from book_builder.service.lean_procedures import SaveProcedure
from pilot_tests.test_lean_rules import CONTEXT, procedure
from pilot_tests.test_sop_cover import approved, editable_copy


def marked(text, start=0, style="bold"):
    return {"start": start, "text": text, "style": style}


def test_literals_and_legacy_receipts_survive_an_optional_formatting_round_trip():
    old = procedure().model_dump(mode="json")
    step = old["steps"][0]
    step["instruction"] = "**Turn** <b>the clip</b>"
    step["fields"] = [{"label": "Tools", "text": "Gauge"}]
    old["translations"] = []
    plain = procedure(**old)
    assert plain.model_dump(mode="json") == old
    step.update(instruction_marks=[], expected_marks=[])
    step["fields"][0]["marks"] = []
    assert procedure(**old).model_dump_json() == plain.model_dump_json()

    step.update(
        instruction="  🔧 Set\r\n• 12 mm. ",
        instruction_marks=[marked("Set", 2), marked("12 mm", 8, "both")],
        expected_marks=[marked("visible", 10, "italic")],
    )
    step["fields"][0]["marks"] = [marked("Gauge")]
    command = SaveProcedure(
        expected_context=CONTEXT, content=procedure(**old), expected_revision="0", expected_status=None
    )
    opened = SaveProcedure.model_validate_json(command.model_dump_json()).content.steps[0]
    assert opened.instruction == "🔧 Set\r\n• 12 mm."
    assert opened.instruction_marks[1].text == "12 mm"
    assert opened.expected_marks[0].style == "italic"
    assert opened.fields[0].marks[0].text == "Gauge"


def test_unknown_overlapping_out_of_order_or_mismatched_formatting_cannot_be_saved():
    source = procedure().model_dump(mode="json")
    for invalid in (
        [marked("Face", -1)],
        [marked("Face", True)],
        [marked("Face", 1)],
        [marked("Face", 0, "link")],
        [marked("Face") | {"href": "file:///secret"}],
        [marked("Face"), marked("ace", 1)],
        [marked("the", 5), marked("Face")],
        [marked("")],
        [marked(" ", 4)],
        [marked("Face the label. DROP")],
    ):
        with pytest.raises(ValidationError):
            procedure(steps=[source["steps"][0] | {"instruction_marks": invalid}], translations=[])
    with pytest.raises(ValidationError):
        procedure(steps=[source["steps"][0] | {"warning_marks": [marked("Check")]}], translations=[])
    with pytest.raises(ValidationError):
        extra = {"fields": [{"label": "Tools", "text": "Gauge", "marks": [marked("Tube")]}]}
        procedure(steps=[source["steps"][0] | extra], translations=[])
    with pytest.raises(ValidationError):
        source["translations"][0]["steps"][1]["expected_marks"] = [marked("14 mm")]
        procedure(**source)
    with pytest.raises(ValidationError):
        too_many = {"instruction": "a" * 41, "instruction_marks": [marked("a", n) for n in range(41)]}
        procedure(steps=[source["steps"][0] | too_many], translations=[])


def test_word_uses_editable_runs_for_only_the_selected_language_and_preserves_hold_and_values():
    info = approved()
    data = info["content"].model_dump(mode="json")
    step = data["steps"][0]
    step["instruction"] = "🔧 Set\r\n• 12 mm.\n<b>Gauge</b>"
    step["instruction_marks"] = [marked("Set", 2), marked("12 mm", 8, "both")]
    step["expected_marks"] = [marked("visible", 10, "italic")]
    step["fields"] = [{"label": "Tools", "text": "Use clip", "marks": [marked("clip", 4)]}]
    local = data["translations"][0]["steps"][0]
    local["instruction_marks"] = [marked("Mire", 0, "italic")]
    local["fields"] = [{"label": "Equipo", "text": "Use clip"}]
    info["content"] = procedure(**data)

    english = editable_copy(info)
    assert "Hold" in english.sections[0].header.paragraphs[0].text
    lines = {p.text: p.runs for p in english.paragraphs}
    runs = lines["🔧 Set\n• 12 mm.\n<b>Gauge</b>"]
    assert [(r.text, bool(r.bold), bool(r.italic)) for r in runs] == [
        ("🔧 ", False, False),
        ("Set", True, False),
        ("\n• ", False, False),
        ("12 mm", True, True),
        (".\n<b>Gauge</b>", False, False),
    ]
    assert lines["Expected result · Left edge visible"][-1].italic
    assert lines["Use clip"][-1].bold
    assert any("Check the fixture." in r.text and r.bold for row in lines.values() for r in row)
    spanish = {p.text: p.runs for p in editable_copy(info, language="es").paragraphs}
    assert spanish["Mire la etiqueta."][0].italic
    assert not any(r.bold or r.italic for r in spanish["Use clip"])
    assert not any("Gauge" in line or "Set" in line for line in spanish)

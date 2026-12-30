"""Complete supported-content admission; malformed packages never reach Office."""

import pytest
from checklist_fixture import checklist_bytes
from docx_content import admit
from inert_document import bootstrap_bytes


def test_fixed_letter_document_is_admitted_with_an_explicit_feature_inventory():
    admitted = admit(bootstrap_bytes(letter=True))
    assert admitted.main_part == "word/document.xml"
    assert admitted.inventory["stories"] == {
        "word/document.xml": ["PCMRP synthetic startup. No production information."]
    }
    assert admitted.inventory["images"] == {}
    assert admitted.inventory["fields"] == {}


def test_static_checklist_features_have_complete_story_image_and_field_inventory():
    admitted = admit(checklist_bytes())
    assert admitted.inventory["stories"] == {
        "word/document.xml": [
            "Synthetic Production Checklist",
            "Serial {{SERIAL}} / Model {{MODEL}}",
            "Table {{SERIAL}}",
            "Inspect frame",
            "Check fasteners",
            "□ Accepted    Signature:",
            "Second synthetic page",
            "Internal JPEG marker",
        ],
        "word/header1.xml": ["Header {{SERIAL}}"],
        "word/footer1.xml": ["Page 1 of 2"],
    }
    assert {name: (value["width"], value["height"]) for name, value in admitted.inventory["images"].items()} == {
        "word/media/marker.png": (8, 8),
        "word/media/marker.jpg": (8, 8),
    }
    assert admitted.inventory["fields"] == {"word/footer1.xml": ["PAGE", "NUMPAGES"]}


def test_serial_and_model_replacement_preserves_every_opaque_part_and_nontext_node():
    from docx_transform import replace_admitted

    before = checklist_bytes()
    result = replace_admitted(before, (("{{SERIAL}}", "TEST-742"), ("{{MODEL}}", "SYNTHETIC-2")))
    assert result.counts == {"{{SERIAL}}": 3, "{{MODEL}}": 1}
    assert result.after.inventory["stories"]["word/document.xml"][1] == "Serial TEST-742 / Model SYNTHETIC-2"
    assert result.after.inventory["stories"]["word/document.xml"][2] == "Table TEST-742"
    assert result.after.inventory["stories"]["word/header1.xml"] == ["Header TEST-742"]
    assert result.after.inventory["images"] == result.before.inventory["images"]
    assert result.after.inventory["fields"] == result.before.inventory["fields"]
    assert result.nontext_preserved is True
    assert result.before.package.data == before


@pytest.mark.parametrize(
    ("node", "character"), [("<w:noBreakHyphen/>", "-"), ("<w:tab/>", "\t"), ("<w:cr/>", "\n"), ("<w:br/>", "\n")]
)
def test_replacement_inventory_respects_text_controls(node, character):
    from checklist_fixture import checklist_parts, package_bytes
    from docx_transform import replace_admitted

    parts = checklist_parts()
    parts["word/document.xml"] = parts["word/document.xml"].replace(
        "<w:t>Inspect frame</w:t>", "<w:t>OLD</w:t>" + node + "<w:t>SERIAL</w:t>"
    )
    result = replace_admitted(package_bytes(parts), (("OLD" + character + "SERIAL", "NEW"),))
    assert result.counts == {"OLD" + character + "SERIAL": 1}
    assert result.after.inventory["stories"]["word/document.xml"][3] == "NEW"


def test_preservation_rejects_same_paragraph_text_moved_across_an_inline_picture(monkeypatch):
    from docx.oxml.ns import qn
    from docx_envelope import AdmissionError
    from docx_transform import replace_admitted

    from book_builder.checklist_manager import ChecklistManager

    replace_text = ChecklistManager._docx_replace

    def broken_replace(document, old, new):
        count = replace_text(document, old, new)
        texts = document.paragraphs[1].runs[0]._r.findall(qn("w:t"))
        texts[1].text = texts[0].text + (texts[1].text or "")
        texts[0].text = ""
        return count

    monkeypatch.setattr(ChecklistManager, "_docx_replace", broken_replace)
    with pytest.raises(AdmissionError, match="^replacement-text-position$"):
        replace_admitted(checklist_bytes(), (("{{MODEL}}", "SYNTHETIC-2"),))

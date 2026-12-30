"""Serial/model substitution must not discard non-text checklist content."""

import io

import pytest
from docx import Document
from docx.enum.text import WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree
from PIL import Image

from book_builder.checklist_manager import ChecklistManager


def picture(run):
    data = io.BytesIO()
    Image.new("RGB", (2, 2), "blue").save(data, format="PNG")
    data.seek(0)
    run.add_picture(data)


def round_trip(document):
    output = io.BytesIO()
    document.save(output)
    output.seek(0)
    return Document(output)


def non_text_xml(paragraph):
    return [etree.tostring(child) for run in paragraph.runs for child in run._r if child.tag != qn("w:t")]


@pytest.mark.parametrize("placement", ["before", "after", "same-run", "between-text-nodes"])
def test_replacement_preserves_inline_picture_xml_and_saved_relationship(placement):
    document = Document()
    paragraph = document.add_paragraph()
    if placement == "before":
        picture(paragraph.add_run())
    run = paragraph.add_run("SERIAL-OLD" if placement != "between-text-nodes" else "SERIAL-")
    run.bold = True
    if placement in ("same-run", "between-text-nodes"):
        picture(run)
    if placement == "between-text-nodes":
        run.add_text("OLD")
    if placement == "after":
        picture(paragraph.add_run())
    original = non_text_xml(paragraph)
    assert ChecklistManager._docx_replace(document, "SERIAL-OLD", "SERIAL-NEW") == 1
    assert paragraph.text == "SERIAL-NEW"
    assert non_text_xml(paragraph) == original
    restored = round_trip(document)
    assert len(restored.inline_shapes) == 1
    shape = restored.inline_shapes[0]
    image_id = shape._inline.graphic.graphicData.pic.blipFill.blip.embed
    assert restored.part.related_parts[image_id].blob
    assert restored.paragraphs[0].runs[0 if placement != "before" else 1].bold


def test_split_multiple_replacements_keep_fields_breaks_and_formatting():
    document = Document()
    paragraph = document.add_paragraph()
    first = paragraph.add_run("Prefix OLD-")
    first.bold = True
    middle = paragraph.add_run("SERIAL middle OLD-")
    middle.italic = True
    last = paragraph.add_run("SERIAL suffix")
    last.add_break(WD_BREAK.PAGE)
    last.add_tab()
    last.add_break()
    field = paragraph.add_run()
    for kind in ("begin", "separate", "end"):
        element = OxmlElement("w:fldChar")
        element.set(qn("w:fldCharType"), kind)
        field._r.append(element)
    original = non_text_xml(paragraph)
    assert ChecklistManager._docx_replace(document, "OLD-SERIAL", "NEW") == 2
    assert paragraph.text == "Prefix NEW middle NEW suffix\t\n"
    assert non_text_xml(paragraph) == original
    assert first.bold and middle.italic
    restored = round_trip(document)
    assert restored.paragraphs[0].text == paragraph.text
    assert non_text_xml(restored.paragraphs[0]) == original


@pytest.mark.parametrize("location", ["body", "table", "header", "footer"])
def test_existing_paragraph_locations_and_space_preservation(location):
    document = Document()
    paragraph = {
        "body": lambda: document.add_paragraph(),
        "table": lambda: document.add_table(rows=1, cols=1).cell(0, 0).paragraphs[0],
        "header": lambda: document.sections[0].header.paragraphs[0],
        "footer": lambda: document.sections[0].footer.paragraphs[0],
    }[location]()
    paragraph.add_run("AOLD")
    paragraph.add_run("OLDZ")
    picture(paragraph.add_run())
    original = non_text_xml(paragraph)
    assert ChecklistManager._docx_replace(document, "OLD", " new ") == 2
    assert paragraph.text == "A new  new Z"
    assert non_text_xml(paragraph) == original
    for text in paragraph._p.xpath("w:r/w:t"):
        if (text.text or "").strip() != text.text:
            assert text.get(qn("xml:space")) == "preserve"


def test_no_match_preserves_whole_paragraph_xml():
    document = Document()
    paragraph = document.add_paragraph("unrelated")
    picture(paragraph.add_run())
    original = paragraph._p.xml
    assert ChecklistManager._docx_replace(document, "OLD", "NEW") == 0
    assert paragraph._p.xml == original


@pytest.mark.parametrize("replacement", ["", "X", "OLD-NEW", "Unicode \u03a9", "two\tlines\nend"])
def test_literal_replacement_counts_and_text_across_individual_characters(replacement):
    document = Document()
    text = "OLDOLD unchanged OLD end"
    paragraph = document.add_paragraph()
    for character in text:
        paragraph.add_run(character)
    picture(paragraph.add_run())
    original = non_text_xml(paragraph)
    assert ChecklistManager._docx_replace(document, "OLD", replacement) == text.count("OLD")
    assert paragraph.text == text.replace("OLD", replacement)
    assert len(round_trip(document).inline_shapes) == 1
    # Textual tabs/line breaks in a replacement are intentionally new content.
    if "\t" not in replacement:
        assert non_text_xml(paragraph) == original

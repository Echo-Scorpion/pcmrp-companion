"""Filling identification fields must not rewrite model-specific instructions."""

import io
import sys
from types import ModuleType, SimpleNamespace

import pytest
from docx import Document
from docx.enum.text import WD_BREAK
from lxml import etree

from book_builder.checklist_manager import ChecklistManager

BASE = "UTN & UTI Production Checklist"


def checklist(model_fields=1):
    document = Document()
    for _ in range(model_fields):
        paragraph = document.add_paragraph()
        paragraph.add_run("Model Num").bold = True
        paragraph.add_run("ber: UTI").italic = True
        paragraph.add_run("3424").underline = True
        paragraph.add_run("\tUTEM S/N: UTI34034")
        paragraph.add_run().add_break(WD_BREAK.PAGE)
    document.add_paragraph("Set main hydraulic system relief valve pressure.")
    document.add_paragraph("\t1800PSI for UTN/UTI3424")
    document.add_paragraph("\t2200PSI for UTN/UTI3827")
    return document


def package(document):
    stream = io.BytesIO()
    document.save(stream)
    return stream.getvalue()


def word_stub(monkeypatch):
    captured = {}

    def open_document(path):
        captured["document"] = Document(path)
        return SimpleNamespace(SaveAs=lambda *args, **kwargs: None, Close=lambda *args: None)

    client = ModuleType("win32com.client")
    client.DispatchEx = lambda name: SimpleNamespace(Documents=SimpleNamespace(Open=open_document), Quit=lambda: None)
    parent = ModuleType("win32com")
    parent.client = client
    monkeypatch.setitem(sys.modules, "win32com", parent)
    monkeypatch.setitem(sys.modules, "win32com.client", client)
    monkeypatch.setitem(
        sys.modules, "pythoncom", SimpleNamespace(CoInitialize=lambda: None, CoUninitialize=lambda: None)
    )
    return captured


def test_fill_changes_only_model_identification_preserving_pressure_instructions(tmp_path, monkeypatch):
    original = checklist()
    instruction_xml = [etree.tostring(p._p) for p in original.paragraphs[1:]]
    captured = word_stub(monkeypatch)
    manager = ChecklistManager(str(tmp_path))
    manager._fill_docx(tmp_path / "retained.docx", BASE, "TEST-3827", "UTI3827", str(tmp_path), data=package(original))
    filled = captured["document"]
    assert filled.paragraphs[0].text == "Model Number: UTI3827\tUTEM S/N: TEST-3827"
    assert [etree.tostring(p._p) for p in filled.paragraphs[1:]] == instruction_xml
    assert filled.paragraphs[0].runs[0].bold
    assert filled.paragraphs[0].runs[1].italic
    assert filled.paragraphs[0].runs[2].underline
    assert len(filled.paragraphs[0]._p.xpath('w:r/w:br[@w:type="page"]')) == 1


@pytest.mark.parametrize("model_fields", [0, 2, "spaced-alternatives", "different-values"])
def test_missing_or_ambiguous_model_field_stops_before_conversion(tmp_path, monkeypatch, model_fields):
    captured = word_stub(monkeypatch)
    manager = ChecklistManager(str(tmp_path))
    original = checklist(model_fields if isinstance(model_fields, int) else 1)
    if model_fields == "spaced-alternatives":
        original.paragraphs[0].text = "Model Number: UTI3424 / UTI3827\tUTEM S/N: UTI34034"
    elif model_fields == "different-values":
        original.add_paragraph("Model Number: UTI3827")
    with pytest.raises(ValueError, match="exactly one Model Number field"):
        manager._fill_docx(
            tmp_path / "retained.docx",
            BASE,
            "TEST-3827",
            "UTI3827",
            str(tmp_path),
            data=package(original),
        )
    assert captured == {}
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    "prefix", ["Model Number: ", "  Model Number:\t", "Other field\tModel Number:  ", "Line\nModel Number: "]
)
@pytest.mark.parametrize("location", ["body", "table", "header", "footer"])
def test_labeled_split_runs_preserve_other_model_references(prefix, location):
    document = Document()
    paragraph = {
        "body": lambda: document.add_paragraph(),
        "table": lambda: document.add_table(rows=1, cols=1).cell(0, 0).paragraphs[0],
        "header": lambda: document.sections[0].header.paragraphs[0],
        "footer": lambda: document.sections[0].footer.paragraphs[0],
    }[location]()
    for character in prefix + "UTI3424\tUTI3424 is a static reference":
        paragraph.add_run(character)
    assert ChecklistManager._docx_replace(document, "UTI3424", "UTI3827", field_label="Model Number:") == 1
    assert paragraph.text == prefix + "UTI3827\tUTI3424 is a static reference"


@pytest.mark.parametrize(
    "text",
    [
        "1800PSI for UTN/UTI3424",
        "Reference Model Number: UTI3424",
        "Model Number: UTI34240",
        "Model Number: UTI3424A",
        "Model Number: UTI3424/UTI3827",
        "Model Number: UTI3424 / UTI3827",
        "Model Number: another value UTI3424",
    ],
)
def test_nonfield_or_partial_value_remains_unchanged(text):
    document = Document()
    paragraph = document.add_paragraph(text)
    original = paragraph._p.xml
    assert ChecklistManager._docx_replace(document, "UTI3424", "NEW", field_label="Model Number:") == 0
    assert paragraph._p.xml == original


def test_unchanged_model_still_counts_as_one_field():
    document = checklist()
    original = document._element.xml
    assert ChecklistManager._docx_replace(document, "UTI3424", "UTI3424", field_label="Model Number:") == 1
    assert document._element.xml == original


@pytest.mark.parametrize("second_value", ["UTI3424", "UTI3827", ""])
def test_ambiguous_fields_leave_the_entire_document_unchanged(second_value):
    document = checklist()
    document.add_paragraph("Model Number: " + second_value)
    original = document._element.xml
    assert ChecklistManager._docx_replace(document, "UTI3424", "UTI3827", field_label="Model Number:") == 0
    assert document._element.xml == original


@pytest.mark.parametrize("dimensions", [(1, 2), (2, 1)])
@pytest.mark.parametrize("model", ["UTI3424", "UTI3827"])
def test_merged_model_field_fills_once(tmp_path, monkeypatch, dimensions, model):
    original = checklist(0)
    rows, columns = dimensions
    table = original.add_table(rows=rows, cols=columns)
    cell = table.cell(0, 0).merge(table.cell(rows - 1, columns - 1))
    cell.text = "Model Number: UTI3424\tUTEM S/N: UTI34034"
    captured = word_stub(monkeypatch)
    manager = ChecklistManager(str(tmp_path))
    manager._fill_docx(tmp_path / "retained.docx", BASE, "TEST-3827", model, str(tmp_path), data=package(original))
    assert captured["document"].tables[0].cell(0, 0).text == f"Model Number: {model}\tUTEM S/N: TEST-3827"

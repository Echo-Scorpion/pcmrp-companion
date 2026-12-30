"""Required faces and embedded PDF fonts must survive the native boundary."""

import io
import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject


def descriptors(weights=(100.0, 150.0), *, name="Times New Roman", slant="NONE"):
    return [SimpleNamespace(Name=name, Weight=weight, Slant=SimpleNamespace(value=slant)) for weight in weights]


def reference_pdf():
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen.canvas import Canvas

    fonts = Path(os.environ["WINDIR"]) / "Fonts"
    if not all((fonts / name).is_file() for name in ("times.ttf", "timesbd.ttf")):
        pytest.skip("PDF font tests require installed Windows Times New Roman faces")
    for label, filename in (("ProofRegular", "times.ttf"), ("ProofBold", "timesbd.ttf")):
        pdfmetrics.registerFont(TTFont(label, str(fonts / filename)))
    stream = io.BytesIO()
    canvas = Canvas(stream, pagesize=(612, 792), invariant=True)
    for y, face in ((700, "ProofRegular"), (680, "ProofBold")):
        canvas.setFont(face, 12)
        canvas.drawString(50, y, "Synthetic mismatched output")
    canvas.save()
    reader = PdfReader(io.BytesIO(stream.getvalue()))
    # ReportLab reserves an unused Helvetica resource before drawing our text.
    resources = reader.pages[0]["/Resources"]["/Font"]
    for key in list(resources):
        if resources[key]["/BaseFont"] == "/Helvetica":
            del resources[key]
    return reader


def test_renderer_inventory_requires_regular_and_bold_faces():
    from libreoffice_content_contract import reference_font_inventory, verify_reference_font_inventory

    inventory = reference_font_inventory(descriptors())
    assert inventory["missingFaces"] == []
    verify_reference_font_inventory(inventory)
    missing = reference_font_inventory(descriptors((100.0,)))
    assert missing["missingFaces"] == [{"name": "Times New Roman", "weight": 150.0, "slant": "NONE"}]
    with pytest.raises(RuntimeError, match="font inventory"):
        verify_reference_font_inventory(missing)


@pytest.mark.parametrize("change", ["family", "slant", "weight", "empty"])
def test_substitution_or_italic_face_cannot_satisfy_required_fonts(change):
    from libreoffice_content_contract import reference_font_inventory

    values = {
        "family": descriptors(name="Liberation Serif"),
        "slant": descriptors(slant="ITALIC"),
        "weight": descriptors((110.0,)),
        "empty": [],
    }[change]
    assert len(reference_font_inventory(values)["missingFaces"]) == 2


def test_missing_font_probe_requires_real_absence_and_retains_real_required_faces():
    from libreoffice_content_contract import (
        MISSING_FONT_NAME,
        reference_font_inventory,
        verify_reference_font_inventory,
    )

    inventory = reference_font_inventory(descriptors(), missing_test=True)
    assert inventory["missingFaces"] == [{"name": MISSING_FONT_NAME, "weight": 100.0, "slant": "NONE"}]
    verify_reference_font_inventory(inventory, missing_test=True)
    for values in (descriptors((100.0,)), descriptors() + descriptors((100.0,), name=MISSING_FONT_NAME)):
        with pytest.raises(RuntimeError, match="font inventory"):
            verify_reference_font_inventory(reference_font_inventory(values, missing_test=True), missing_test=True)


@pytest.mark.parametrize("change", ["requiredFaces", "availableFaces", "missingFaces", "enumeratedCount"])
def test_surviving_witness_rejects_altered_font_evidence(change):
    from libreoffice_content_contract import reference_font_inventory, verify_reference_font_inventory

    inventory = reference_font_inventory(descriptors())
    inventory[change] = -1 if change == "enumeratedCount" else [{"unexpected": True}]
    with pytest.raises(RuntimeError, match="font inventory"):
        verify_reference_font_inventory(inventory)


def test_available_font_scan_has_an_explicit_bound():
    from libreoffice_content_contract import reference_font_inventory

    with pytest.raises(RuntimeError, match="font inventory"):
        reference_font_inventory(descriptors() * 4097)


def test_reference_pdf_records_both_embedded_faces():
    from checklist_fonts import verify_reference_pdf_fonts

    result = verify_reference_pdf_fonts(reference_pdf())
    assert {item["postScriptName"] for item in result} == {"TimesNewRomanPSMT", "TimesNewRomanPS-BoldMT"}
    assert all(item["embeddedBytes"] > 0 and len(item["fontSha256"]) == 64 for item in result)


@pytest.mark.parametrize("signature", [b"true", b"BAD!", b""])
def test_font_subset_header_recognizes_legacy_truetype_but_not_arbitrary_bytes(signature):
    from checklist_fonts import verify_reference_pdf_fonts

    reader = reference_pdf()
    for reference in reader.pages[0]["/Resources"]["/Font"].values():
        descriptor = reference.get_object()["/FontDescriptor"]
        data = descriptor["/FontFile2"].get_data()
        replacement = DecodedStreamObject()
        replacement.set_data(signature + data[4:] if signature else b"")
        descriptor[NameObject("/FontFile2")] = replacement
    if signature == b"true":
        assert len(verify_reference_pdf_fonts(reader)) == 2
    else:
        with pytest.raises(ValueError, match="Reference PDF font"):
            verify_reference_pdf_fonts(reader)


@pytest.mark.parametrize("change", ["substitution", "descriptor", "embedding", "unicode", "wrong-face", "missing-bold"])
def test_reference_pdf_rejects_unavailable_substituted_or_unembedded_fonts(change):
    from checklist_fonts import verify_reference_pdf_fonts

    reader = reference_pdf()
    resources = reader.pages[0]["/Resources"]["/Font"]
    regular = next(
        font.get_object() for font in resources.values() if "Bold" not in str(font.get_object()["/BaseFont"])
    )
    if change == "substitution":
        regular[NameObject("/BaseFont")] = NameObject("/AAAAAA+LiberationSerif")
    elif change == "descriptor":
        del regular["/FontDescriptor"]
    elif change == "embedding":
        del regular["/FontDescriptor"]["/FontFile2"]
    elif change == "unicode":
        del regular["/ToUnicode"]
    elif change == "wrong-face":
        regular["/FontDescriptor"][NameObject("/FontName")] = NameObject("/AAAAAA+LiberationSerif")
    else:
        for key in list(resources):
            if "Bold" in str(resources[key]["/BaseFont"]):
                del resources[key]
    with pytest.raises(ValueError, match="Reference PDF font"):
        verify_reference_pdf_fonts(reader)


def test_missing_font_witness_rejects_a_load_or_unrelated_failure(tmp_path):
    from checklist_acceptance import verify_case
    from libreoffice_content_contract import reference_font_inventory
    from test_checklist_reference_recovery import reference_evidence

    identity, result = reference_evidence(tmp_path, "load-failure", True)
    font_record = reference_font_inventory(descriptors(), missing_test=True)
    (tmp_path / "controller/font-check.json").write_text(json.dumps(font_record))
    controller = {"stage": "font-preflight", "outcome": "failed", "error": "Required checklist font unavailable"}
    (tmp_path / "controller/controller-result.json").write_text(json.dumps(controller))
    verify_case(tmp_path, "missing-font", result, reference_identity=identity, reference_fill=True)
    (tmp_path / "controller/loaded.json").write_text('{"loaded":true}')
    with pytest.raises(RuntimeError, match="font absence"):
        verify_case(tmp_path, "missing-font", result, reference_identity=identity, reference_fill=True)


@pytest.mark.parametrize("container", ["form", "pattern", "graphics-state", "annotation", "type3"])
def test_reference_pdf_rejects_unreviewed_text_containers(container):
    from checklist_fonts import verify_reference_pdf_fonts

    reader = reference_pdf()
    page = reader.pages[0]
    resources = page["/Resources"]
    if container == "form":
        unchecked = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        form = DecodedStreamObject()
        form.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Form"),
                NameObject("/BBox"): ArrayObject([NumberObject(v) for v in (0, 0, 300, 100)]),
                NameObject("/Resources"): DictionaryObject(
                    {NameObject("/Font"): DictionaryObject({NameObject("/Unchecked"): unchecked})}
                ),
            }
        )
        form.set_data(b"BT /Unchecked 12 Tf 1 0 0 1 20 20 Tm (Wrong font) Tj ET")
        resources[NameObject("/XObject")] = DictionaryObject({NameObject("/ProofForm"): form})
        content = DecodedStreamObject()
        content.set_data(page.get_contents().get_data() + b"\n/ProofForm Do\n")
        page[NameObject("/Contents")] = content
        assert "Wrong font" in page.extract_text()
    elif container == "annotation":
        page[NameObject("/Annots")] = ArrayObject([DictionaryObject({NameObject("/Subtype"): NameObject("/FreeText")})])
    elif container == "type3":
        next(iter(resources["/Font"].values())).get_object()[NameObject("/Subtype")] = NameObject("/Type3")
    else:
        resources[NameObject("/Pattern" if container == "pattern" else "/ExtGState")] = DictionaryObject()
    with pytest.raises(ValueError, match="Reference PDF font"):
        verify_reference_pdf_fonts(reader)

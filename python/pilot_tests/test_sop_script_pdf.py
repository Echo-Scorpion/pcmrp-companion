"""Synthetic text only. No station, installed application or customer data is needed."""

import sys
from io import BytesIO

import pytest
from PIL import ImageOps
from pypdf import PdfReader

from book_builder.service import sop_approval_render, sop_pdf_text, sop_post_pdf
from book_builder.service.sop_post_values import PublicGuide
from pilot_tests.test_lean_rules import procedure

SAMPLES = {
    "en": "Check the valve",
    "pt": "Verifique a válvula",
    "es": "Revise la válvula",
    "ru": "Проверьте клапан",
    "pl": "Sprawdź zawór",
    "hu": "Ellenőrizze a szelepet",
    "ro": "Verificați supapa",
    "bg": "Проверете клапана",
    "id": "Periksa katup",
    "hi": "वाल्व की जाँच करें",
    "fr": "Vérifiez la vanne",
    "de": "Ventil prüfen",
    "sv": "Kontrollera ventilen",
    "nl": "Controleer de klep",
    "it": "Controllare la valvola",
    "vi": "Kiểm tra van",
    "zh": "检查阀门",
    "sk": "Skontrolujte ventil",
    "ht": "Tcheke valv la",
    "no": "Kontroller ventilen",
    "uk": "Перевірте клапан",
    "km": "ពិនិត្យសន្ទះបិទបើក",
    "ja": "バルブの点検",
    "ar": "تحقق من الصمام",
    "si": "කපාටය පරීක්ෂා කරන්න",
    "fil": "Suriin ang balbula",
    "th": "ตรวจสอบวาล์ว",
    "my": "အဆို့ရှင်ကို စစ်ဆေးပါ",
}
WINDOWS = pytest.mark.skipif(sys.platform != "win32", reason="Windows desktop font shaping")


def _content(language, value):
    step = dict(title="Station", instruction=value, expected="Aligned")
    return procedure(language=language, translations=[], steps=[step])


def marked(page):
    return [
        str(args[1]["/ActualText"])
        for args, op in page.get_contents().operations
        if op == b"BDC" and "/ActualText" in args[1]
    ]


@WINDOWS
@pytest.mark.parametrize("language", list(SAMPLES))
def test_approved_language_passages_survive_the_complete_passive_pdf(language):
    body = SAMPLES[language] + " 617894"
    [record] = sop_approval_render.render(_content(language, body), "1", "a" * 64, {})
    [page] = PdfReader(BytesIO(record.data)).pages
    assert not page.get("/Annots")
    searchable = page.extract_text()
    assert "[U+" not in searchable.replace("[U+code]", "")
    assert body in searchable or body in marked(page)
    if body in marked(page):
        [image] = page.images
        assert ImageOps.invert(image.image.convert("L")).getbbox()


@WINDOWS
@pytest.mark.parametrize("archive", [False, True], ids=["station", "audit"])
def test_arabic_and_part_number_keep_rtl_alignment_and_a_logical_text_alternative(archive):
    body = "تحقق من الصمام 617894 قبل التشغيل"
    content = _content("ar", body)
    if archive:
        [file] = sop_approval_render.render(content, "1", "a" * 64, {})
        pdf = file.data
    else:
        pdf = sop_post_pdf.render(
            PublicGuide(
                status="steps", title="Gauge", procedure_id="SOP-6", revision="1", language="ar", steps=content.steps
            ),
            {},
        )
    [page] = PdfReader(BytesIO(pdf)).pages
    assert marked(page) == [body]
    [passage] = page.images
    image = ImageOps.invert(passage.image.convert("L"))
    x0, y0, x1, y1 = image.getbbox()
    assert 0 < y0 < y1 < image.height
    assert image.width * 0.52 < x0 < x1 < image.width
    assert image.width - x1 < image.width * 0.05
    assert b"Segoe" not in pdf and b"segoeui.ttf" not in pdf


@WINDOWS
def test_short_station_steps_keep_their_expected_result_with_the_instruction():
    content = procedure(
        language="ar",
        translations=[],
        steps=[
            dict(title=f"Valve {n}", instruction=SAMPLES[lang] + " 617894", expected=f"Ready {n}")
            for n, lang in enumerate(["ar", "ja", "zh", "ru", "hi", "km", "si"])
        ],
    )
    data = sop_post_pdf.render(
        PublicGuide(
            status="steps",
            title="فحص الصمام 617894",
            procedure_id="SOP-6",
            revision="1",
            language="ar",
            steps=content.steps,
        ),
        {},
    )
    pages = [page.extract_text() for page in PdfReader(BytesIO(data)).pages]
    assert len(pages) == 2
    for n in range(7):
        [sheet] = [text for text in pages if f"Valve {n}" in text]
        assert f"Ready {n}" in sheet


@WINDOWS
def test_multiline_instruction_never_loses_the_end_and_station_watermarks_keep_their_own_script():
    lines = [f"检查阀门 {n:03d}" for n in range(60)]
    content = _content("zh", "\n".join(lines))
    watermark = "仅供参考"
    [record] = sop_approval_render.render(content, "1", "a" * 64, {})
    station = sop_post_pdf.render(
        PublicGuide(
            status="steps",
            title="Gauge",
            procedure_id="SOP-6",
            revision="1",
            language="zh",
            steps=content.steps,
            watermark=watermark,
        ),
        {},
    )
    for data in (record.data, station):
        pages = PdfReader(BytesIO(data)).pages
        assert len(pages) > 1
        for page in pages:
            if data is station:
                assert watermark in marked(page)
        drawn = "\n".join(block for page in pages for block in marked(page) if block != watermark)
        assert drawn.splitlines() == lines


@WINDOWS
def test_missing_glyph_never_silently_turns_into_a_square_or_a_different_character():
    assert sop_pdf_text._pixels("\U0010ffff", "zh", 516, 10, "#173546", False, ()) is None


def test_latin_station_labels_keep_author_emphasis_and_do_not_interpret_embedded_tags():
    content = procedure(
        translations=[],
        steps=[
            dict(
                title="Valve",
                instruction="Before <a> & after\r\nStop on red.",
                instruction_marks=[dict(start=19, text="Stop", style="bold")],
                expected="In range",
                expected_marks=[dict(start=3, text="range", style="italic")],
                fields=[dict(label="Reason", text="Avoid injury", marks=[dict(start=6, text="injury", style="both")])],
            )
        ],
    )
    data = sop_post_pdf.render(
        PublicGuide(
            status="steps", title="Valve", procedure_id="SOP-6", revision="1", language="en", steps=content.steps
        ),
        {},
    )
    [page] = PdfReader(BytesIO(data)).pages
    fonts = {}

    def capture(text, _matrix, _position, font, _size):
        if font and text.strip():
            fonts[text.strip()] = str(font["/BaseFont"])

    text = page.extract_text(visitor_text=capture)
    assert not page.get("/Annots")
    assert "Before <a> & after" in text
    assert "Bold" in fonts["Stop"] and "Oblique" in fonts["range"]
    assert "Bold" in fonts["injury"] and "Oblique" in fonts["injury"]


def test_no_desktop_fonts_preserves_explicit_audit_codes_and_refuses_an_unreadable_station_copy(monkeypatch):
    from book_builder.service.lean_values import LeanConflict

    body = "不可用"
    monkeypatch.setattr(sop_pdf_text, "_pixels", lambda *_: None)
    [record] = sop_approval_render.render(_content("zh", body), "1", "b" * 64, {})
    [page] = PdfReader(BytesIO(record.data)).pages
    assert "[U+4E0D][U+53EF][U+7528]" in page.extract_text()
    with pytest.raises(LeanConflict, match="sop_output"):
        sop_post_pdf._p(body, language="zh")

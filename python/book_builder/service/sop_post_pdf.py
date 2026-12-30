"""A current, read-only station handout. Never reuse the archival or signed issue files."""

import base64
from html import escape
from io import BytesIO
from pathlib import Path

import reportlab
from PIL import Image as Raster
from PIL import ImageOps
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer

from .lean_values import LeanConflict
from .sop_formatting import marked_text
from .sop_pdf_text import shape

_FACE = "CompanionGuide"
_BOLD = "CompanionGuideBold"
_STYLES = {"bold": _BOLD, "italic": "CompanionItalic", "both": "CompanionBoth"}
_INK = "#142F48"
_TEAL = "#00645F"
_GOLD = "#854600"


def _font():
    directory = Path(reportlab.__file__).parent / "fonts"
    for name, file in (
        (_FACE, "Vera.ttf"),
        (_BOLD, "VeraBd.ttf"),
        (_STYLES["italic"], "VeraIt.ttf"),
        (_STYLES["both"], "VeraBI.ttf"),
    ):
        if name not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont(name, str(directory / file)))
    pdfmetrics.registerFontFamily(_FACE, normal=_FACE, bold=_BOLD, italic=_STYLES["italic"], boldItalic=_STYLES["both"])


def _styled(value, marks):
    # Only the renderer supplies tags. Use the original wording and LF offsets
    # even when the saved instruction contains angle brackets, tabs or CRLF.
    tags = {"bold": ("<b>", "</b>"), "italic": ("<i>", "</i>"), "both": ("<b><i>", "</i></b>")}
    end = 0
    for mark in marks:
        start = mark.start
        yield escape(value[end:start], quote=False)
        end = start + len(mark.text)
        before, after = tags[mark.style]
        yield before + escape(value[start:end], quote=False) + after
    yield escape(value[end:], quote=False)


def _p(words, *, bold=False, ink=_INK, size=11, after=6, language="en", marks=()):
    face = _BOLD if bold else _FACE
    passages = shape(str(words), face, size, ink, bold=bold, after=after, language=language, marks=marks)
    if passages:
        return passages[0] if len(passages) == 1 else KeepTogether(list(passages))
    value = marked_text(str(words))
    # Do not substitute missing glyphs on a production instruction.
    if any(ord(char) not in pdfmetrics.getFont(face).face.charWidths for char in value if char not in "\t\n"):
        raise LeanConflict("sop_output")
    style = ParagraphStyle(
        "posted",
        fontName=face,
        fontSize=size,
        leading=size * 1.43,
        textColor=colors.HexColor(ink),
        spaceAfter=after,
        splitLongWords=1,
    )
    return Paragraph("".join(_styled(value, marks)).replace("\t", "    ").replace("\n", "<br/>"), style)


def _print_pixels(raw, *, compact=False):
    """Fit the entire oriented photo and remove camera metadata from the paper copy."""
    output = BytesIO()
    with Raster.open(BytesIO(raw), formats=("PNG", "JPEG")) as original:
        image = ImageOps.exif_transpose(original)
        size = image.size
        image.thumbnail((420, 238) if compact else (1080, 780), Raster.Resampling.LANCZOS)
        white = Raster.new("RGB", image.size, "white")
        rgba = image.convert("RGBA")
        white.paste(rgba, mask=rgba.getchannel("A"))
        white.save(output, "JPEG", quality=78 if compact else 87)
    return output.getvalue(), size


def _full_scale(width, height):
    # Letter width, less 42 pt margins and the frame's 6 pt padding on each side.
    return min(516 / width, 430 / height)


def _image(raw, full_images):
    pixels, (width, height) = _print_pixels(raw)
    scale = _full_scale(width, height) if full_images else min(460 / width, 245 / height, 1)
    return Image(BytesIO(pixels), width * scale, height * scale, hAlign="LEFT")


def _check(step):
    if not step.check:
        return None
    item = step.check
    if item.kind == "measure":
        return f"Measure   {item.minimum} to {item.maximum} {item.unit}"
    if item.kind == "choice":
        return "Choose   " + "  /  ".join(item.options)
    return {"pass": "Pass or fail", "text": "Record a reading", "confirm": "Confirm completion"}[item.kind]


def _step_text(step, number, language):
    heading = f"{number:02d}   {step.title}"
    story = [Spacer(1, 8), _p(heading, bold=True, size=14, language=language)]
    if step.critical:
        story.append(_p("Critical check", ink=_GOLD, bold=True))
    if step.warning:
        story.append(_p(step.warning, ink=_GOLD, bold=True, language=language))
    story.append(_p(step.instruction, language=language, marks=step.instruction_marks))
    story.append(_p("Expected result", size=9, ink=_TEAL, bold=True, after=2))
    story.append(_p(step.expected, language=language, marks=step.expected_marks))
    for field in step.fields:
        story.append(_p(field.label, bold=True, size=10, after=2, language=language))
        story.append(_p(field.text, language=language, marks=field.marks))
    requirement = _check(step)
    if requirement:
        story.append(_p(requirement, bold=True, ink=_TEAL, language=language))
    if step.require_photo:
        story.append(_p("A photo is required in Companion."))
    return story


def _step(story, step, number, assets, full_images, language="en"):
    text = _step_text(step, number, language)
    # Keep short steps intact. Long shaped passages already span pages, so
    # let those split directly without nesting pagination instructions.
    if any(isinstance(piece, KeepTogether) for piece in text):
        story.extend(text)
    else:
        story.append(KeepTogether(text))
    if step.photo:
        story.append(
            KeepTogether(
                [
                    _image(base64.b64decode(step.photo.data, validate=True), full_images),
                    _caption(step.photo_role, step.photo.alt, language),
                ]
            )
        )
    for item in step.media:
        caption = _caption(item.role, item.alt, language)
        if item.duration_ms:
            story.append(_p("Open the video in the step-by-step guide.", size=10))
            story.append(caption)
        else:
            story.append(KeepTogether([_image(assets[item.sha256], full_images), caption]))


def _caption(role, alt, language="en"):
    prefix = {"bad": "Incorrect    ", "good": "Correct    "}.get(role, "")
    return _p(prefix + alt, ink=_GOLD if role == "bad" else _TEAL, size=10, language=language)


def render(guide, assets, steps_per_page=None):
    _font()
    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=42,
        rightMargin=42,
        topMargin=66,
        bottomMargin=64,
        title=guide.title,
        author="UTEM Companion",
        pageCompression=1,
    )
    label = f"{guide.procedure_id}    /    Rev {guide.revision}    /    {guide.language}"
    stamp = guide.watermark and shape(guide.watermark, _BOLD, 9, _TEAL, bold=True, language=guide.language, width=490)

    def frame(canvas, page):
        canvas.saveState()
        canvas.setFillColor(colors.HexColor(_INK))
        canvas.rect(0, 740, 612, 52, stroke=0, fill=1)
        canvas.setFillColor(colors.white)
        canvas.setFont(_BOLD, min(12, 358 / pdfmetrics.stringWidth(label, _BOLD, 1)))
        canvas.drawString(44, 761, label)
        canvas.setFont(_BOLD, 12)
        canvas.drawRightString(568, 761, "WORK INSTRUCTIONS")
        canvas.setFillColor(colors.HexColor(_TEAL))
        canvas.setFont(_BOLD, 9)
        canvas.drawString(44, 30, "Check the posted code for the current revision before use.")
        canvas.drawRightString(568, 30, str(page.page))
        if stamp:
            canvas.translate(44, 40)
            fit = min(1, 18 / stamp[0].height)
            canvas.scale(fit, fit)
            stamp[0].paint(canvas, 0, 0)
        elif guide.watermark:
            width = pdfmetrics.stringWidth(guide.watermark, _BOLD, 10)
            canvas.setFont(_BOLD, min(10, 4900 / max(width, 1)))
            canvas.drawString(44, 45, guide.watermark)
        canvas.restoreState()

    story = [_p(guide.title, bold=True, size=21, language=guide.language)]
    if guide.watermark:
        story.append(_p(guide.watermark, size=12, bold=True, ink=_GOLD, language=guide.language))
    story.append(_p("Read-only copy. Record checks and sign-offs in Companion.", size=10, ink=_TEAL))
    for number, step in enumerate(guide.steps, 1):
        # Overflow can continue naturally. Never shrink warnings to force a step count.
        if steps_per_page and number > 1 and (number - 1) % steps_per_page == 0:
            story.append(PageBreak())
        _step(story, step, number, assets, guide.full_images, guide.language)
    doc.build(story, onFirstPage=frame, onLaterPages=frame)
    raw = buffer.getvalue()
    if len(raw) > 10 * 1024 * 1024:
        raise LeanConflict("sop_output")
    return raw

"""Bounded, self-contained approval records. No URLs, QR codes, file attachments or live lookups."""

import base64
from hashlib import sha256
from io import BytesIO
from itertools import groupby
from operator import itemgetter
from typing import NamedTuple

from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfgen.canvas import Canvas

from .controlled_content import validate_original
from .controlled_values import ControlledConflict, ControlledFile
from .lean_values import LeanConflict
from .sop_formatting import marked_text
from .sop_pdf_text import shape
from .sop_post_pdf import _BOLD, _FACE, _STYLES, _check, _font, _full_scale, _print_pixels

_PAGES = 64
_IMAGE_BYTES = 3 * 1024 * 1024
_INK = "#183246"
_TEAL = "#006458"
_STOP = "#91351C"


class Record(NamedTuple):
    language: str
    volume: int
    sha256: str
    pages: int
    data: bytes


def _lines(words, face, size, marks):
    """Wrap after measuring each approved run. Offsets refer to the original normalized text."""
    words = marked_text(words)
    fonts = [face] * len(words)
    for mark in marks:
        fonts[mark.start : mark.start + len(mark.text)] = [_STYLES[mark.style]] * len(mark.text)
    tables = {font: pdfmetrics.getFont(font).face.charWidths for font in set(fonts)}
    row = []
    width = wrap = 0
    for char, font in zip(words, fonts, strict=True):
        if char == "\n":
            if row:
                yield row
            row = []
            width = wrap = 0
            continue
        widths = tables[font]
        # Keep an unsupported character's code on a single line and never silently drop a glyph.
        if char == "\t":
            char = "    "
        elif ord(char) not in widths:
            char = f"[U+{ord(char):04X}]"
        advance = sum(widths[ord(c)] for c in char) * size
        if width + advance > 524000:
            split = wrap or len(row)
            yield row[:split]
            row = row[split:]
            width = sum(item[2] for item in row)
            wrap = 0
            if row and width + advance > 524000:
                yield row
                row, width = [], 0
        row.append((font, char, advance))
        width += advance
        if char.isspace():
            wrap = len(row)
    if row:
        yield row


class _Record:
    def __init__(self, content, revision, language, digest):
        self.language = language
        self.digest = digest
        self.full_images = bool(content.paper and content.paper.full_images)
        self.heading = f"{content.procedure_id}    /    Revision {revision}    /    {language}"
        self.files = []
        self._start()

    def _start(self):
        self.buffer = BytesIO()
        self.doc = Canvas(self.buffer, pagesize=letter, pageCompression=1, invariant=1)
        self.doc.setTitle("Approval record - " + self.heading)
        self.images = self.pages = 0
        self._page()

    def _page(self):
        if self.pages:
            self.doc.showPage()
        self.pages += 1
        # Keep the warning on its own line even for a 31-character reference and bigint revision.
        self.doc.setFont(_BOLD, 10)
        self.doc.setFillColor(_STOP)
        self.doc.drawString(42, 764, "AUDIT ONLY   /   DO NOT USE AT STATION")
        self.doc.setFont(_BOLD, min(10, 526 / pdfmetrics.stringWidth(self.heading, _BOLD, 1)))
        self.doc.setFillColor(_INK)
        self.doc.drawString(42, 748, self.heading)
        self.doc.setStrokeColor(_TEAL)
        self.doc.line(42, 737, 570, 737)
        self.doc.line(42, 57, 570, 57)
        self.doc.setFillColor(_INK)
        self.doc.setFont(_FACE, 8)
        self.doc.drawString(42, 41, "Source SHA-256   " + self.digest)
        self.doc.drawRightString(570, 41, f"Part {len(self.files) + 1}    /    Page {self.pages}")
        self.doc.drawString(
            42,
            27,
            "An unavailable character is shown as [U+code]. Check the signed revision for original text and media.",
        )
        self.y = 715

    def _space(self, height, image_size=0):
        if self.images + image_size > _IMAGE_BYTES or (self.y - height < 64 and self.pages >= _PAGES):
            self.finish()
            self._start()
        elif self.y - height < 64:
            self._page()
        self.images += image_size

    def write(self, value, *, size=10, bold=False, color=_INK, marks=()):
        face = _BOLD if bold else _FACE
        passages = shape(value, face, size, color, width=524, language=self.language, bold=bold, marks=marks)
        if passages:
            for passage in passages:
                self._space(passage.height + 6, len(passage.pixels) + len(passage.words) * 4)
                passage.paint(self.doc, 42, self.y + size - passage.height)
                self.y -= passage.height + 5
            return
        for line in _lines(value, face, size, marks):
            self._space(size * (2.6 if bold else 1.35))
            self.doc.setFillColor(color)
            text = self.doc.beginText(42, self.y)
            for font, run in groupby(line, key=itemgetter(0)):
                text.setFont(font, size)
                text.textOut("".join(part[1] for part in run))
            self.doc.drawText(text)
            self.y -= size * 1.35
        self.y -= 5

    def image(self, preview, caption, role):
        raw, (width, height) = preview
        scale = _full_scale(width, height) if self.full_images else min(210 / width, 119 / height, 1)
        self._space(height * scale + 50, len(raw))
        self.y -= height * scale
        self.doc.drawImage(ImageReader(BytesIO(raw)), 42, self.y, width * scale, height * scale)
        self.y -= 13
        prefix = {"bad": "Incorrect example   ", "good": "Correct example   "}.get(role, "")
        self.write(prefix + caption, size=9, color=_STOP if role == "bad" else _TEAL)

    def finish(self):
        self.doc.save()
        raw = self.buffer.getvalue()
        digest = sha256(raw).hexdigest()
        file = ControlledFile(sha256=digest, byte_length=len(raw), media_type="application/pdf")
        try:
            pages = validate_original(file, raw)
        except ControlledConflict as exc:
            raise LeanConflict("sop_copy_busy" if str(exc) == "upload_limit" else "sop_output") from None
        if pages != self.pages:
            raise LeanConflict("sop_output")
        self.files.append(Record(self.language, len(self.files) + 1, digest, pages, raw))


def _step(out, number, source, local, previews):
    out.y -= 8
    out.write(f"{number:02d}   {local.title}", size=13, bold=True, color=_TEAL)
    if source.critical:
        out.write("Critical check", bold=True, color=_STOP)
    if local.warning:
        out.write(local.warning, bold=True, color=_STOP)
    out.write(local.instruction, marks=local.instruction_marks)
    out.write("Expected result", size=9, bold=True, color=_TEAL)
    out.write(local.expected, marks=local.expected_marks)
    for field in local.fields:
        out.write(field.label, bold=True)
        out.write(field.text, marks=field.marks)
    check = "Choose   " + "  /  ".join(local.choices) if local.choices else _check(source)
    if check:
        out.write(check, bold=True, color=_TEAL)
    if source.require_photo:
        out.write("Photo evidence required.")
    if source.planned_seconds or source.seconds_per_part:
        out.write(f"Planned seconds: {source.planned_seconds or '-'}    Per part: {source.seconds_per_part or '-'}")
    captions = iter(local.captions)
    if source.photo:
        out.image(previews[number], next(captions, source.photo.alt), source.photo_role)
    for media in source.media:
        caption = next(captions, media.alt)
        if media.duration_ms:
            out.write(f"Video ({media.duration_ms} ms)    {caption}")
            out.write("Media SHA-256   " + media.sha256, size=8)
        else:
            out.image(previews[media.sha256], caption, media.role)
    if source.link:
        out.write(f"Related instruction   {source.link.procedure_id}   Revision {source.link.revision}")
    if source.document_source:
        out.write("Controlled source on file. Access to the original is checked separately.")


def render(content, revision, digest, assets):
    _font()
    compact = not (content.paper and content.paper.full_images)
    previews = {key: _print_pixels(raw, compact=compact) for key, raw in assets.items()}
    for number, step in enumerate(content.steps, 1):
        if step.photo:
            previews[number] = _print_pixels(base64.b64decode(step.photo.data, validate=True), compact=compact)
    files = []
    for version in (content, *content.translations):
        out = _Record(content, revision, version.language, digest)
        out.write(version.title, size=17, bold=True)
        out.write(content.station + (f"    /    {content.part_number}" if content.part_number else ""), color=_TEAL)
        if content.operation:
            out.write(f"Operation    {content.operation}", size=9)
        if content.occurrence:
            out.write(f"Occurrence    {content.occurrence}", size=9)
        if content.review_on:
            out.write(f"Review due    {content.review_on.isoformat()}", size=9)
        if content.requires_reverification:
            out.write("Linked skills require reassessment for this revision.", size=9)
        out.write("Revision note    " + content.revision_note, size=9)
        paper = content.paper
        if paper and paper.cover_notes and paper.cover_notes.language == version.language:
            for section in sorted(paper.cover_notes.sections, key=lambda item: item.position):
                out.write(section.heading, bold=True)
                out.write(section.text)
        for n, (source, local) in enumerate(zip(content.steps, version.steps, strict=True), 1):
            _step(out, n, source, local, previews)
        out.finish()
        files.extend(out.files)
    return files

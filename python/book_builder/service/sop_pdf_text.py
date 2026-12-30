"""Offline passage shaping for text outside the packaged Vera fonts.

Windows draws an entire approved passage at print resolution. The PDF carries
that passage and its Unicode text alternative, never a Windows font or glyph set.
The renderer accepts no path, URL, markup, external process or customer font.
"""

import math
import sys
import unicodedata
from io import BytesIO

from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.platypus import Flowable

from .sop_formatting import marked_text

_SCALE = 3  # 216 dpi
_PAD = 3 * _SCALE


class _TooTall(Exception):
    pass


class Passage(Flowable):
    def __init__(self, words, pixels, width, height, after):
        super().__init__()
        self.words = words
        self.pixels = pixels
        self.width = width
        self.height = height
        self.spaceAfter = after

    def draw(self):
        self.paint(self.canv, 0, 0)

    def paint(self, canvas, x, y):
        # PDF strings are hex-encoded. Nothing in a procedure is a PDF operator.
        text = self.words.encode("utf-16-be").hex()
        canvas.saveState()
        canvas.addLiteral(f"/Span << /ActualText <FEFF{text}> >> BDC")
        canvas.drawImage(ImageReader(BytesIO(self.pixels)), x, y, self.width, self.height)
        canvas.addLiteral("EMC")
        canvas.restoreState()


def _rtl(words):
    for char in words:
        direction = unicodedata.bidirectional(char)
        if direction in ("R", "AL", "L"):
            return direction != "L"
    return False


def _units(words):
    return len(words.encode("utf-16-le")) // 2


def _runs(group):
    for drawing in group.Children:
        if hasattr(drawing, "GlyphRun"):
            yield drawing.GlyphRun
        elif hasattr(drawing, "Children"):
            yield from _runs(drawing)


def _pixels(words, language, width, size, ink, bold, marks):
    # Delay CLR startup until the first unsupported script. Use the existing
    # signed Windows framework assemblies. No WebView, network or print spooler.
    import clr

    suffix = ", Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35"
    clr.AddReference("PresentationCore" + suffix)
    clr.AddReference("WindowsBase" + suffix)
    from System.Globalization import CultureInfo, CultureNotFoundException
    from System.IO import MemoryStream
    from System.Windows import FlowDirection, FontStyles, FontWeights, Point, Rect, TextTrimming
    from System.Windows.Media import (
        Brushes,
        Color,
        DrawingVisual,
        FormattedText,
        NumberCultureSource,
        NumberSubstitution,
        NumberSubstitutionMethod,
        PixelFormats,
        SolidColorBrush,
        Typeface,
    )
    from System.Windows.Media.Imaging import BitmapFrame, PngBitmapEncoder, RenderTargetBitmap

    try:
        culture = CultureInfo.GetCultureInfo(language)
    except CultureNotFoundException:
        culture = CultureInfo.GetCultureInfo("en-US")
    brush = SolidColorBrush(Color.FromRgb(*bytes.fromhex(ink.removeprefix("#"))))
    direction = FlowDirection.RightToLeft if _rtl(words) else FlowDirection.LeftToRight
    paragraph = FormattedText(words, culture, direction, Typeface("Segoe UI"), size * _SCALE, brush, 1.0)
    paragraph.Trimming = getattr(TextTrimming, "None")
    paragraph.MaxTextWidth = width * _SCALE - 2 * _PAD
    # Windows can localize an ASCII part number into different digits in Arabic
    # and Khmer text. Keep the exact digits typed by the author.
    paragraph.SetNumberSubstitution(
        NumberSubstitution(
            NumberCultureSource.Override, CultureInfo.GetCultureInfo("en-US"), NumberSubstitutionMethod.European
        )
    )
    if bold:
        paragraph.SetFontWeight(FontWeights.Bold)
    for mark in marks:
        start, count = _units(words[: mark.start]), _units(mark.text)
        if mark.style in ("bold", "both"):
            paragraph.SetFontWeight(FontWeights.Bold, start, count)
        if mark.style in ("italic", "both"):
            paragraph.SetFontStyle(FontStyles.Italic, start, count)
    height = math.ceil(paragraph.Height) + 2 * _PAD
    if height > 570 * _SCALE:
        raise _TooTall
    if paragraph.Width > paragraph.MaxTextWidth + 1:
        return None
    visual = DrawingVisual()
    context = visual.RenderOpen()
    try:
        context.DrawText(paragraph, Point(_PAD, _PAD))
    finally:
        context.Close()
    box = visual.ContentBounds
    if box.IsEmpty or box.Left < 0 or box.Top < 0 or box.Right > width * _SCALE or box.Bottom > height:
        return None
    runs = tuple(_runs(visual.Drawing))
    if not runs or any(0 in run.GlyphIndices for run in runs):
        # .notdef is a box. Preserve explicit missing-character handling instead.
        return None
    bitmap = RenderTargetBitmap(width * _SCALE, height, 96, 96, PixelFormats.Pbgra32)
    background = DrawingVisual()
    painter = background.RenderOpen()
    try:
        painter.DrawRectangle(Brushes.White, None, Rect(0, 0, width * _SCALE, height))
    finally:
        painter.Close()
    stream = MemoryStream()
    try:
        bitmap.Render(background)
        bitmap.Render(visual)
        encoder = PngBitmapEncoder()
        encoder.Frames.Add(BitmapFrame.Create(bitmap))
        encoder.Save(stream)
        return bytes(stream.ToArray()), height / _SCALE
    finally:
        stream.Dispose()
        bitmap.Clear()


def _slice(marks, words, start, end):
    for mark in marks:
        first = max(mark.start, start)
        last = min(mark.start + len(mark.text), end)
        if first < last:
            yield mark.model_copy(update={"start": first - start, "text": words[first:last]})


def _passages(words, language, width, size, ink, bold, marks, after):
    try:
        result = _pixels(words, language, width, size, ink, bold, marks)
    except _TooTall:
        # Keep full paragraphs intact where possible. Reapply the approved marks
        # to both halves if one was selected across a newline.
        center = len(words) // 2
        breaks = [n for n, c in enumerate(words) if c == "\n" and 0 < n < len(words) - 1]
        if not breaks:
            breaks = [n for n, c in enumerate(words) if c == " " and 0 < n < len(words) - 1]
        if not breaks:
            raise
        cut = min(breaks, key=lambda n: abs(center - n))
        for start, end in ((0, cut), (cut + 1, len(words))):
            subset = tuple(_slice(marks, words, start, end))
            yield from _passages(words[start:end], language, width, size, ink, bold, subset, after)
        return
    if result is None:
        raise ValueError("Missing font coverage")
    pixels, height = result
    yield Passage(words, pixels, width, height, after)


def shape(words, face, size, ink, *, bold=False, width=516, after=6, language="en", marks=()):
    if sys.platform != "win32" or words.isascii():
        return None
    widths = pdfmetrics.getFont(face).face.charWidths
    if not any(ord(char) not in widths and unicodedata.category(char)[0] in "LMN" for char in words):
        return None
    words = marked_text(words)
    try:
        return tuple(_passages(words, language, width, size, ink, bold, marks, after))
    except Exception:
        # A headless host may have no .NET desktop framework. Never pass an
        # exception with instruction text to the service log or a caller.
        return None

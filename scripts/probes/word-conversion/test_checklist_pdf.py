"""Actual PDF drawing operations, including shared unused image resources."""

import io

import pytest
from checklist_probe import drawn_images
from PIL import Image
from pypdf import PdfReader
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas


def test_drawn_image_inventory_does_not_count_other_pages_shared_resources():
    stream = io.BytesIO()
    canvas = Canvas(stream, pagesize=(612, 792), invariant=True)
    for color in ((30, 160, 70), (40, 80, 200)):
        canvas.drawImage(ImageReader(Image.new("RGB", (8, 8), color)), 72, 640, 72, 72)
        canvas.showPage()
    canvas.save()
    reader = PdfReader(io.BytesIO(stream.getvalue()))
    first, second = reader.pages
    first["/Resources"]["/XObject"].update(second["/Resources"]["/XObject"])
    assert len(first.images) == 2
    actual = drawn_images(reader, first)
    assert len(actual) == 1
    assert actual[0].image.getpixel((0, 0)) == (30, 160, 70)


def test_extra_inline_image_is_rejected_even_with_expected_direct_image():
    stream = io.BytesIO()
    canvas = Canvas(stream, pagesize=(612, 792), invariant=True)
    image = Image.new("RGB", (8, 8), (30, 160, 70))
    canvas.drawImage(ImageReader(image), 72, 640, 72, 72)
    canvas.drawInlineImage(image, 200, 640, 72, 72)
    canvas.save()
    reader = PdfReader(io.BytesIO(stream.getvalue()))
    assert len(reader.pages[0].images) == 2
    with pytest.raises(ValueError, match="Unexpected inline"):
        drawn_images(reader, reader.pages[0])

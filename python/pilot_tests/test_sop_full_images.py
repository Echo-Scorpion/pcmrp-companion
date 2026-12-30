"""Asymmetric marks detect cropping, mirroring and missed phone rotation in printed instructions."""

from base64 import b64encode
from hashlib import sha256
from io import BytesIO

import pytest
from docx import Document
from PIL import Image, ImageDraw
from pypdf import PdfReader

from book_builder.service import sop_approval_render, sop_post_pdf, sop_word
from book_builder.service.sop_post_values import PublicGuide
from pilot_tests.test_lean_rules import procedure

_CORNERS = [(247, 34, 54), (30, 202, 64), (181, 9, 222), (41, 53, 242)]


def _marked_photo(rotate):
    photo = Image.new("RGB", (480, 160), "#127477")
    brush = ImageDraw.Draw(photo)
    for (x, y), color in zip([(0, 0), (456, 0), (456, 136), (0, 136)], _CORNERS, strict=True):
        brush.rectangle((x, y, x + 23, y + 23), fill=color)
    output = BytesIO()
    if rotate:
        exif = Image.Exif()
        exif[274] = 6
        exif[270] = "Private phone metadata"
        photo.save(output, "JPEG", quality=95, subsampling=0, exif=exif)
    else:
        photo.save(output, "PNG")
    return output.getvalue()


def _check_colors(image):
    w, h = image.size
    expected = _CORNERS if w > h else _CORNERS[-1:] + _CORNERS[:-1]
    pixels = image.convert("RGB")
    for (x, y), color in zip([(9, 9), (w - 10, 9), (w - 10, h - 10), (9, h - 10)], expected, strict=True):
        assert pixels.getpixel((x, y)) == pytest.approx(color, abs=24)


@pytest.mark.parametrize("archive", [False, True], ids=["posted", "audit"])
def test_expanded_photos_keep_phone_orientation_every_corner_and_caption(archive):
    inline, file = _marked_photo(True), _marked_photo(False)
    digest = sha256(file).hexdigest()
    media = dict(mime="image/png", sha256=digest, size=len(file), alt="Wide shot", role="good")
    photo = dict(mime="image/jpeg", data=b64encode(inline).decode(), alt="Upright mark")
    content = procedure(
        steps=[dict(title="Marks", instruction="Read.", expected="Flush.", photo=photo, media=[media])],
        translations=[],
        paper={"full_images": True},
    )
    if archive:
        [record] = sop_approval_render.render(content, "3", "a" * 64, {digest: file})
        data = record.data
    else:
        guide = PublicGuide(
            status="steps",
            title=content.title,
            procedure_id=content.procedure_id,
            revision="3",
            language="en",
            full_images=True,
            steps=content.steps,
        )
        data = sop_post_pdf.render(guide, {digest: file})
    pages = PdfReader(BytesIO(data)).pages
    photos = [obj.image for page in pages for obj in page.images]
    assert len(photos) == 2
    for image in photos:
        _check_colors(image)
    sizes = [args for page in pages for args, op in page.get_contents().operations if op == b"cm" and args[0] > 1]
    assert len(sizes) == 2
    upright, wide = sizes
    assert (upright[0], upright[3]) == pytest.approx((430 / 3, 430))
    assert (wide[0], wide[3]) == pytest.approx((516, 172))
    for page in pages:
        if archive:
            assert "AUDIT ONLY" in page.extract_text()
        for obj in page.images:
            assert ("Upright mark" if obj.image.height > obj.image.width else "Wide shot") in page.extract_text()


def test_editable_copy_keeps_rotated_photo_upright_without_phone_metadata():
    document = Document()
    picture = sop_word._image(document, _marked_photo(True), 6, 5.5)
    assert picture.height.inches == pytest.approx(5.5)
    assert picture.width.inches == pytest.approx(5.5 / 3)
    [part] = document.part.package.image_parts
    assert b"Private phone metadata" not in part.blob
    with Image.open(BytesIO(part.blob)) as image:
        assert image.size == (160, 480)
        _check_colors(image)


def test_large_pictures_still_split_records_before_the_combined_image_cap(monkeypatch):
    file = _marked_photo(False)
    photo = dict(mime="image/png", data=b64encode(file).decode(), alt="Marks on all four corners")
    content = procedure(
        steps=[dict(title=f"Marks {n}", instruction="Read.", expected="Flush.", photo=photo) for n in range(2)],
        translations=[],
        paper={"full_images": True},
    )
    encoded, _ = sop_post_pdf._print_pixels(file)
    monkeypatch.setattr(sop_approval_render, "_IMAGE_BYTES", len(encoded) + 1)
    parts = sop_approval_render.render(content, "3", "a" * 64, {})
    assert [part.volume for part in parts] == [1, 2]
    for part in parts:
        pages = PdfReader(BytesIO(part.data)).pages
        [picture] = [obj for page in pages for obj in page.images]
        _check_colors(picture.image)
        assert all("AUDIT ONLY" in page.extract_text() for page in pages)
        assert sum(page.extract_text().count(photo["alt"]) for page in pages) == 1

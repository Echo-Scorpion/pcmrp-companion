"""Revision thumbnails come exclusively from that revision's eligible step photos."""

import base64
from io import BytesIO
from unittest.mock import Mock

import pytest
from PIL import Image
from pydantic import ValidationError

from book_builder.service import sop_media
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_sop_rules import picture, visual_content


def inline(colour):
    item, raw = picture(colour, alt=colour)
    return {"mime": item["mime"], "data": base64.b64encode(raw).decode(), "alt": colour}


def test_automatic_preview_skips_bad_examples_and_does_not_change_legacy_receipts():
    steps = [
        visual_content(photo=inline("red"), photo_role="bad", media=[]),
        visual_content(photo=inline("blue"), media=[]),
    ]
    original = procedure(steps=steps, translations=[])
    cleared = procedure(steps=steps, translations=[], thumbnail_sha256=None)
    assert "thumbnail_sha256" not in original.model_dump(mode="json")
    assert cleared.model_dump_json() == original.model_dump_json()
    assert sop_media.thumbnail(None, original.steps)["alt"] == "blue"
    assert sop_media.thumbnail(None, original.steps[:1]) is None


def test_manual_preview_follows_image_after_reorder_and_revalidates_its_bytes():
    chosen, raw = picture("green", alt="Correct green mark")
    first = visual_content(photo=inline("blue"), media=[])
    second = visual_content(media=[picture("pink")[0], chosen])
    connection = Mock()
    connection.execute.return_value.fetchone.return_value = {"bytes": raw}
    for steps in ([first, second], [second, first]):
        data = procedure(steps=steps, translations=[], thumbnail_sha256=chosen["sha256"])
        preview = sop_media.thumbnail(connection, data.steps, data.thumbnail_sha256)
        assert preview["alt"] == chosen["alt"]
        assert preview["mime"] == "image/jpeg"
        with Image.open(BytesIO(base64.b64decode(preview["data"]))) as image:
            assert image.width <= 192 and image.height <= 128
            assert image.getpixel((0, 0))[1] > 100
    assert [call.args[1] for call in connection.execute.call_args_list] == [(chosen["sha256"],)] * 2
    connection.execute.return_value.fetchone.return_value = {"bytes": picture("pink")[1]}
    with pytest.raises(LeanConflict):
        sop_media.thumbnail(connection, data.steps, data.thumbnail_sha256)


def test_inline_selection_survives_conversion_to_an_attachment(monkeypatch):
    chosen, raw = picture("blue", alt="blue")
    monkeypatch.setattr(sop_media, "retained_bytes", lambda *_: raw)
    previews = []
    for step in (visual_content(photo=inline("blue"), media=[]), visual_content(media=[chosen])):
        data = procedure(
            steps=[visual_content(photo=inline("red"), media=[]), step],
            translations=[],
            thumbnail_sha256=chosen["sha256"],
        )
        previews.append(sop_media.thumbnail(None, data.steps, data.thumbnail_sha256))
    assert previews[0] == previews[1]
    assert previews[0]["alt"] == "blue"


def test_a_digest_cannot_select_a_video_bad_example_or_unrelated_image():
    video = picture("purple", mime="video/webm", duration_ms=1900, role="show")[0]
    bad = picture("red", role="bad")[0]
    steps = [visual_content(photo=inline("orange"), photo_role="bad", media=[video, bad, picture()[0]])]
    for key in ("not a digest", "a" * 64, video["sha256"], bad["sha256"], picture("orange")[0]["sha256"]):
        with pytest.raises(ValidationError):
            procedure(steps=steps, translations=[], thumbnail_sha256=key)

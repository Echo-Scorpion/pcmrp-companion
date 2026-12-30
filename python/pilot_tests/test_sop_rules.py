"""Public procedure decisions, including upgraded and earlier clients."""

import base64
import io
import json
import struct
from hashlib import sha256

import pytest
from PIL import Image
from pydantic import ValidationError

from book_builder.service.lean_procedures import ProcedureRecord, SaveProcedure, evaluate_record
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_lean_rules import CONTEXT, procedure


def picture(colour="teal", **changes):
    buffer = io.BytesIO()
    Image.new("RGB", (320, 180), color=colour).save(buffer, format="PNG")
    raw = buffer.getvalue()
    return {
        "sha256": sha256(raw).hexdigest(),
        "mime": "image/png",
        "size": len(raw),
        "alt": "Flush with the edge",
        "role": "good",
    } | changes, raw


def visual_content(**changes):
    return {
        "title": "Test the label",
        "instruction": "Read the size on the edge.",
        "expected": "The label matches the job.",
        "critical": True,
        "planned_seconds": 20,
        "seconds_per_part": 4,
        "fields": [{"label": "Key points", "text": "Read the blue mark."}, {"label": "Why", "text": "Avoid mix-ups."}],
        "check": {"kind": "pass"},
        "media": [picture()[0], picture("orange", role="bad", alt="Overhang")[0]],
    } | changes


def record(**changes):
    return ProcedureRecord.model_validate_json(
        json.dumps(
            dict(
                expected_context=CONTEXT,
                procedure_id="INS-10",
                revision="1",
                expected_current="1",
                action="run",
                language="en",
                job="JOB-22",
                operation="Check",
                answers=[{"step": 1, "value": "pass"}],
            )
            | changes
        )
    )


def test_directory_only_serves_authorized_approved_metadata_and_known_label_formats():
    from book_builder.service.lean_procedures import ProceduresQuery

    query = {"expected_context": CONTEXT, "directory": True, "show": "approved"}
    assert ProceduresQuery(**query).directory
    for changes in [
        {"show": "pending"},
        {"thumbnails": True},
        {"directory": False, "label_code": "REQUEST/SOP"},
        {"label_code": "https://example.org"},
        {"label_code": "FOLDER/123"},
    ]:
        with pytest.raises(ValidationError):
            ProceduresQuery(**(query | changes))


def test_critical_steps_require_an_objective_test_and_complete_translated_fields():
    content = procedure(steps=[visual_content()], translations=[])
    assert content.steps[0].planned_seconds == 20 and content.steps[0].critical
    for bad in [
        {"check": None},
        {"check": {"kind": "text"}},
        {"planned_seconds": -1},
        {"seconds_per_part": 0},
        {"fields": visual_content()["fields"] * 3},
        {"link": {"procedure_id": "INS-10", "revision": "1"}},
        {"media": [picture(mime="text/html")[0]]},
    ]:
        with pytest.raises(ValidationError):
            procedure(steps=[visual_content(**bad)], translations=[])
    local = {"title": "Lea", "instruction": "Lea la etiqueta.", "expected": "Coincide."}
    translation = {"language": "es", "title": "Etiquetas", "steps": [local]}
    with pytest.raises(ValidationError):
        procedure(steps=[visual_content()], translations=[translation])
    local["fields"] = [{"label": "Clave", "text": "Lea la marca."}, {"label": "Razón", "text": "Evitar errores."}]
    local["captions"] = ["Alineado", "Sobresale"]
    assert procedure(steps=[visual_content()], translations=[translation]).languages() == ("en", "es")


def test_choice_confirmation_and_photo_proof_are_checked_against_the_exact_step():
    content = procedure(
        steps=[
            visual_content(),
            visual_content(critical=False, check={"kind": "choice", "options": ["Blue", "Amber"]}, media=[]),
            visual_content(critical=False, check={"kind": "confirm"}, require_photo=True, media=[]),
        ],
        translations=[],
    )
    answers = [
        {"step": 1, "value": "pass"},
        {"step": 2, "value": "Amber", "comment": "Outer edge"},
        {"step": 3, "value": "confirmed", "evidence": picture(role="show")[0]},
    ]
    assert evaluate_record(content, record(answers=answers), "1") == ()
    for index, fields in [(1, {"value": "Green"}), (2, {"value": "yes"}), (2, {"evidence": None})]:
        altered = list(answers)
        altered[index] = answers[index] | fields
        with pytest.raises(LeanConflict, match="lean_check"):
            evaluate_record(content, record(answers=altered), "1")
    with pytest.raises(LeanConflict):
        evaluate_record(content, record(stopped=True, note="Incomplete"), "1")
    stop = record(stopped=True, answers=[{"step": 1, "value": "fail"}], note="Stop at the first mismatch")
    assert evaluate_record(content, stop, "1") == (1,)
    with pytest.raises(LeanConflict):
        evaluate_record(content, record(answers=[{"step": 1, "value": "fail"}], note="Missing"), "1")


def test_retries_of_old_commands_keep_the_exact_pre_extension_json():
    save = SaveProcedure(expected_context=CONTEXT, content=procedure(), expected_revision="0", expected_status=None)
    data = json.loads(save.model_dump_json())
    assert list(data) == ["expected_context", "content", "expected_revision", "expected_status"]
    assert list(data["content"]) == [
        "procedure_id",
        "title",
        "language",
        "station",
        "part_number",
        "operation",
        "occurrence",
        "revision_note",
        "requires_reverification",
        "signoffs",
        "steps",
        "translations",
    ]
    assert list(data["content"]["steps"][0]) == ["title", "instruction", "expected", "warning", "photo", "check"]
    assert list(data["content"]["steps"][0]["check"]) == ["kind", "unit", "minimum", "maximum"]
    assert list(json.loads(record().model_dump_json())) == [
        "expected_context",
        "procedure_id",
        "revision",
        "expected_current",
        "action",
        "language",
        "job",
        "operation",
        "serial",
        "answers",
        "note",
        "step",
    ]


def test_upload_chunks_are_bounded_and_actual_image_or_video_bytes_are_required():
    from book_builder.service.sop_media import SopUpload, validate_media
    from book_builder.service.sop_values import SopMedia

    image, raw = picture()
    validate_media(SopMedia(**image), raw)
    with pytest.raises(LeanConflict, match="sop_media"):
        validate_media(SopMedia(**image), raw[:-1] + b"x")
    with pytest.raises(LeanConflict, match="sop_media"):
        validate_media(SopMedia(**(image | {"mime": "video/mp4", "duration_ms": 2200, "role": "show"})), raw)
    params = dict(expected_context=CONTEXT, purpose="instruction", sha256=image["sha256"], size=len(raw), part=0)
    SopUpload(**params, data=base64.b64encode(raw).decode())
    for invalid in [{"part": 1}, {"size": 0}, {"size": 8_388_609}, {"data": "/no!"}]:
        with pytest.raises(ValidationError):
            SopUpload(**(params | {"data": base64.b64encode(raw).decode()} | invalid))


def test_clip_metadata_requires_a_video_track_and_a_matching_duration_below_one_minute():
    """Exercise structural boundaries. The signed browser walk separately decodes a finalized WebM."""
    from book_builder.service.sop_video import valid_clip

    def box(tag, payload):
        return struct.pack(">I4s", 8 + len(payload), tag) + payload

    def mp4(duration, track=b"vide"):
        header = box(b"mvhd", bytes(12) + struct.pack(">II", 1000, duration))
        handler = box(b"hdlr", bytes(8) + track)
        movie = box(b"moov", header + box(b"trak", box(b"mdia", handler)))
        return box(b"ftyp", b"mp42") + movie + box(b"mdat", b"test data")

    assert valid_clip("video/mp4", mp4(59999), 59999)
    for data in [mp4(60000), mp4(0), mp4(59999, b"soun"), mp4(59999)[:-1], mp4(3)]:
        assert not valid_clip("video/mp4", data, 59999)

    def element(key, payload):
        return bytes.fromhex(key) + bytes([128 + len(payload)]) + payload

    def webm(duration, track=1):
        header = element("1a45dfa3", element("4282", b"webm"))
        info = element("1549a966", element("4489", struct.pack(">d", duration)))
        tracks = element("1654ae6b", element("ae", element("83", bytes([track]))))
        return header + element("18538067", info + tracks + element("1f43b675", b"test data"))

    assert valid_clip("video/webm", webm(2500), 2500)
    for data in [webm(60000), webm(float("nan")), webm(3000), webm(2500, 2), webm(2500)[:-1], mp4(2500), bytes(300)]:
        assert not valid_clip("video/webm", data, 2500)

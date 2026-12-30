"""No services or shop data. Exercise the exact validators used by the signed routes."""

import base64
import json
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

import pytest
from PIL import Image
from pydantic import ValidationError
from pypdf import PdfWriter
from reportlab.pdfgen import canvas

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, MAX_BODY_BYTES, READ_ROUTES, WRITE_ROUTES, ServiceRequest
from book_builder.service.api import openapi
from book_builder.service.api_contract import parse_body
from book_builder.service.controlled import _pin
from book_builder.service.controlled_content import candidate, validate_original
from book_builder.service.controlled_read import definition
from book_builder.service.controlled_values import (
    CHUNK_BYTES,
    CONTROLLED_ROUTES,
    MAX_ORIGINAL,
    ControlledConflict,
    ControlledDocumentApproval,
    ControlledField,
    ControlledFile,
    ControlledFormApproval,
    ControlledPin,
    ControlledScope,
    ControlledSubmission,
    ControlledUpload,
)

CONTEXT = {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1001"}
SCOPE = {"part": "BRACKET", "job": "WO-15", "operation": "20 WELD", "serial": "23"}
FIELDS = [
    {"key": "reading", "label": "Weld", "kind": "measurement", "unit": "mm", "required": True, "minimum": "2.502"},
    {"key": "holes", "label": "Hole count", "kind": "integer", "required": False},
    {"key": "side", "label": "Side", "kind": "choice", "choices": ["Left", "Right"], "required": True},
    {"key": "due", "label": "Due", "kind": "date", "required": False},
    {"key": "surface", "label": "Surface finish", "kind": "pass_fail", "required": True},
    {"key": "inspect", "label": "I inspected the weld", "kind": "signoff", "required": True},
    {"key": "lot", "label": "Lot", "kind": "text", "required": False},
]
VALID = {"reading": "2.5020", "side": "Left", "surface": "Pass", "inspect": True}


def reading(values=None, **changes):
    submission = {
        "expected_context": CONTEXT,
        "link_id": str(uuid4()),
        "expected_version": "0",
        "stage": "complete",
        "answers": [{"key": key, "value": value} for key, value in (values or VALID).items()],
        "signed": True,
    } | changes
    return ControlledSubmission.model_validate_json(json.dumps(submission))


def fields():
    return tuple(ControlledField.model_validate_json(json.dumps(item)) for item in FIELDS)


def sample_pdf():
    result = BytesIO()
    document = canvas.Canvas(result)
    for line in ("A bracket", "Weld detail"):
        document.drawString(20, 30, line)
        document.showPage()
    document.save()
    return result.getvalue()


def sample_image(kind="PNG"):
    result = BytesIO()
    Image.new("RGB", (24, 32), "blue").save(result, format=kind)
    return result.getvalue()


def file_for(data, media_type="application/pdf"):
    return ControlledFile(sha256=sha256(data).hexdigest(), byte_length=len(data), media_type=media_type)


def test_passive_originals_only_verified_hashes_sizes_and_page_counts():
    for data, kind, count in (
        (sample_pdf(), "application/pdf", 2),
        (sample_image(), "image/png", 1),
        (sample_image("JPEG"), "image/jpeg", 1),
    ):
        assert validate_original(file_for(data, kind), data) == count
        for bad in (data[:-5], data + b"other content"):
            with pytest.raises(ControlledConflict):
                validate_original(file_for(bad, kind), bad)
        with pytest.raises(ControlledConflict):
            validate_original(file_for(data, kind), data[::-1])
    with pytest.raises(ValidationError):
        ControlledFile(sha256="a" * 64, byte_length=MAX_ORIGINAL + 1, media_type="application/pdf")
    with pytest.raises(ControlledConflict):
        validate_original(file_for(sample_image(), "image/jpeg"), sample_image())
    with pytest.raises(ControlledConflict):
        validate_original(file_for(b"%PDF-1.7\nfake\n%%EOF"), b"%PDF-1.7\nfake\n%%EOF")


def test_last_chunk_verifies_every_byte_before_preview_and_rejects_missing_prefix():
    # Valid JPEG comment segments cross the signed request boundary.
    first = sample_image("JPEG")
    comment = b"\xff\xfe" + (50002).to_bytes(2, "big") + b"x" * 50000
    data = first[:2] + comment * 4 + first[2:]
    file = file_for(data, "image/jpeg")
    upload = ControlledUpload(
        expected_context=CONTEXT,
        upload_id=str(uuid4()),
        offset=CHUNK_BYTES,
        file=file,
        data_base64=base64.b64encode(data[CHUNK_BYTES:]).decode(),
    )
    rows = [
        {
            "content": data[:CHUNK_BYTES],
            "file_sha256": file.sha256,
            "byte_length": len(data),
            "media_type": file.media_type,
        }
    ]

    class Chunks:
        def execute(self, _query, params):
            assert params[0] == CONTEXT["actor_sid"] and str(params[1]) == upload.upload_id
            return self

        def fetchall(self):
            return rows

    entire = candidate(Chunks(), CONTEXT["actor_sid"], upload)
    assert entire == data and validate_original(file, entire) == 1
    rows.clear()
    with pytest.raises(ControlledConflict, match="upload_changed"):
        candidate(Chunks(), CONTEXT["actor_sid"], upload)


@pytest.mark.parametrize("mode", ["script", "attachment", "encrypted", "too_many", "escaped_name"])
def test_rejects_active_indirect_and_unbounded_content(mode):
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    if mode in ("script", "escaped_name"):
        writer.add_js("void 0")
    elif mode == "attachment":
        writer.add_attachment("notes.txt", b"sample")
    elif mode == "encrypted":
        writer.encrypt("example")
    else:
        for _ in range(64):
            writer.add_blank_page(width=72, height=72)
    writer.write(output)
    data = output.getvalue()
    if mode == "escaped_name":
        data = data.replace(b"/JavaScript", b"/J#61vaScript").replace(b"/JS", b"/J#53")
    with pytest.raises(ControlledConflict, match="invalid_original"):
        validate_original(file_for(data), data)


@pytest.mark.parametrize(
    "change",
    [
        {"kind": "measurement", "unit": None},
        {"minimum": "5", "maximum": "4"},
        {"kind": "integer", "minimum": "1.5"},
        {"minimum": "NaN"},
        {"kind": "choice", "choices": ["same", "SAME"], "minimum": None, "unit": None},
        {"choices": ["not", "allowed"]},
        {"required": "true"},
        {"key": "__proto__"},
    ],
)
def test_field_design_enforces_closed_types_and_units(change):
    with pytest.raises(ValidationError):
        ControlledField.model_validate_json(json.dumps(FIELDS[0] | change))


@pytest.mark.parametrize(
    "change",
    [
        {"side": "Other"},
        {"reading": "2.50 mm"},
        {"reading": "1e1000"},
        {"holes": "1.5"},
        {"holes": True},
        {"inspect": "yes"},
        {"inspect": False},
        {"surface": "Done"},
        {"due": "2025-02-29"},
        {"unknown": "23"},
    ],
)
def test_answers_always_match_the_released_definition(change):
    with pytest.raises(ControlledConflict, match="invalid_response"):
        reading(VALID | change).validate_answers(fields())


def test_complete_requires_fields_and_fresh_signoff_and_keeps_exception_measurements():
    assert reading().validate_answers(fields()) == []
    assert reading({"holes": "0"}, stage="draft", signed=False).validate_answers(fields()) == []
    with pytest.raises(ControlledConflict):
        reading({"side": "Right"}).validate_answers(fields())
    with pytest.raises(ControlledConflict):
        reading(VALID, stage="draft", signed=False).validate_answers(fields())
    outside = VALID | {"reading": "2.50199999", "surface": "Fail"}
    with pytest.raises(ControlledConflict, match="exception_note_required"):
        reading(outside).validate_answers(fields())
    assert reading(outside, note="Sent for review").validate_answers(fields()) == ["reading", "surface"]
    with pytest.raises(ValidationError):
        reading(stage="correct", reason=" ")
    with pytest.raises(ValidationError):
        reading(signed=False)
    with pytest.raises(ValidationError):
        reading(answers=[{"key": "reading", "value": "2.5"}] * 2)


@pytest.mark.parametrize("key", ["part", "serial", "order_number", "bom_revision"])
def test_released_work_references_keep_their_full_length_and_require_plain_text(key):
    value = "A" * 255 + "B"
    work = ControlledScope(**(SCOPE | {key: value, "operation": "Operation 1"}))
    assert work.keys_only()[key] == value
    assert work.operation_identity()["operation"] == "Operation 1"
    for invalid in (value + "C", "X" * 121 + " https://example.invalid", "X" * 121 + "\nY"):
        with pytest.raises(ValidationError):
            ControlledScope(**{key: invalid})
    with pytest.raises(ValidationError):
        ControlledScope(operation="X" * 121)


def test_operation_identity_uses_the_numbered_step_serial_and_exact_placement():
    required = {"job": "WO-15", "serial": "23", "operation": "1 · Finish"}
    enhanced = required | {"part": "BRACKET", "order_number": "SO-43", "bom_revision": "D"}
    assert (
        ControlledScope(**required).operation_identity() == ControlledScope(**enhanced).operation_identity() == required
    )
    for key in required:
        assert ControlledScope(**{k: v for k, v in enhanced.items() if k != key}).operation_identity() is None
    for field in ({"operation": "2 · Finish"}, {"serial": "24"}, {"occurrence": "ROOT/010/020"}):
        assert ControlledScope(**(enhanced | field)).operation_identity() == required | field


def test_pinning_preserves_the_actor_and_rejects_reissuing_with_extra_or_conflicting_details():
    connection = Mock()
    actor = (CONTEXT["actor_sid"], "Operator")
    prior = {"revision": 1, "withdrawn": None}
    for system, scope in (("documents", {"part": "BRACKET"}), ("forms", SCOPE)):
        pin = ControlledPin(expected_context=CONTEXT, code="WELD", revision="1", scope=scope)
        connection.execute.return_value.fetchone.side_effect = [prior, {"scope": {}}, None]
        _pin(connection, actor, system, pin)
        values = connection.execute.call_args.args[1]
        assert values[1:4] == (system, "WELD", 1) and values[4].obj == scope and values[-2:] == actor
    for part, error in (("BRACKET", "already_issued"), ("OTHER", "scope_mismatch")):
        existing = {"scope": SCOPE | {"part": part, "order_number": "SO-43"}}
        connection.execute.return_value.fetchone.side_effect = [prior, {"scope": {}}, existing]
        with pytest.raises(ControlledConflict, match=error):
            _pin(connection, actor, "forms", pin)


def test_withdrawal_closes_only_open_work_on_the_affected_revision():
    completion = reading(expected_version="1")
    completion.validate_transition(1, "draft", withdrawn=False)
    with pytest.raises(ControlledConflict, match="withdrawn_form"):
        completion.validate_transition(1, "draft", withdrawn=True)
    with pytest.raises(ControlledConflict, match="withdrawn_form"):
        reading().validate_transition(0, None, withdrawn=True)
    with pytest.raises(ControlledConflict, match="withdrawn_form"):
        reading({"side": "Left"}, stage="draft", signed=False, expected_version="1").validate_transition(
            1, "draft", withdrawn=True
        )
    correction = reading(expected_version="1", stage="correct", reason="Review of signed evidence")
    with pytest.raises(ControlledConflict, match="stale_response"):
        correction.validate_transition(1, "draft", withdrawn=True)
    correction.validate_transition(1, "complete", withdrawn=True)
    with pytest.raises(ControlledConflict, match="stale_response"):
        correction.validate_transition(2, "correct", withdrawn=True)


def test_no_paths_remote_links_forged_actors_or_ambiguous_context():
    body = {
        "expected_context": CONTEXT,
        "code": "doc-2",
        "expected_revision": "0",
        "label": "a",
        "title": "Bracket",
        "scope": SCOPE,
        "reason": "New",
        "confirmed": True,
    }
    file = {"kind": "drawing", "source": "Engineering", "sha256": "a" * 64, "upload_id": str(uuid4())}
    value = parse_body(json.dumps(body | file).encode(), ControlledDocumentApproval)
    assert (value.code, value.label) == ("DOC-2", "A")
    for change in (
        {"reference": r"C:\sample.pdf"},
        {"reference": "/home/public/file.pdf"},
        {"reference": "C:/tmp/notes.pdf"},
        {"reference": "//public/document"},
        {"reference": "../private.pdf"},
        {"reference": "https://example.invalid/a.pdf"},
        {"reference": "file:relative"},
        {"path": "image.png"},
        {"actor_sid": CONTEXT["actor_sid"]},
        {"instructions": "api_key = sample"},
        {"scope": {"occurrence": "01L"}},
        {"reuse_revision": "1"},
        {"confirmed": False},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps(body | file | change).encode(), ControlledDocumentApproval)
    with pytest.raises(ControlledConflict):
        ControlledScope(operation="Weld", job="WO-1").require_target("forms")
    for bad in ([], FIELDS * 2, [FIELDS[0] | {"label": "Side"}, FIELDS[2]]):
        with pytest.raises(Rejected):
            parse_body(json.dumps(body | {"fields": bad}).encode(), ControlledFormApproval)


@pytest.mark.parametrize("source", ["SharePoint", "Vault"])
@pytest.mark.parametrize("retained", [True, False])
def test_each_new_external_approval_requires_separate_plain_source_reference_and_version(source, retained):
    body = {
        "expected_context": CONTEXT,
        "code": "DW-15",
        "expected_revision": "1",
        "label": "B",
        "title": "Bracket",
        "scope": SCOPE,
        "reason": "Revised",
        "confirmed": True,
        "kind": "drawing",
        "source": source,
        "sha256": "a" * 64,
    } | ({"reuse_revision": "1"} if retained else {"upload_id": str(uuid4())})
    metadata = {"reference": "Item 0147", "source_version": "004.20"}
    for invalid in (
        {},
        {"reference": "Item 0147 Rev 004.20"},
        {"source_version": "004.20"},
        metadata | {"reference": None},
        metadata | {"source_version": None},
        metadata | {"reference": "  "},
        metadata | {"source_version": "  "},
        metadata | {"source_version": "https://example.invalid/item"},
        metadata | {"source_version": "C:/files/document"},
        metadata | {"source_version": "api_key=sample"},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps(body | invalid).encode(), ControlledDocumentApproval)
    value = parse_body(json.dumps(body | metadata).encode(), ControlledDocumentApproval)
    assert value.reference == "Item 0147" and value.source_version == "004.20" and value.label == "B"


def test_legacy_approval_reads_preserve_reference_without_guessing_a_version():
    original = {
        "source": "SharePoint",
        "reference": "DW-15 A",
        "file": file_for(sample_pdf()).model_dump(),
        "instructions": "Read before fitting.",
        "pages": 2,
        "fields": [],
    }
    retained = definition({"definition": original})
    assert retained.source_version is None and retained.reference == "DW-15 A"
    assert retained.model_dump(mode="json", exclude={"source_version"}) == original


def test_every_route_has_the_same_command_contract_at_all_boundaries():
    routes = openapi()["paths"]
    root = Path(__file__).resolve().parents[2]
    rust = (root / "crates/pilot-client/src/lib.rs").read_text(encoding="utf-8")
    gateway = (root / "scripts/service/gateway/ServiceRequest.cs").read_text(encoding="utf-8")
    for path, name, body, response in CONTROLLED_ROUTES:
        write = path.split("/")[-1] not in ("list", "detail", "content")
        assert (path in WRITE_ROUTES) == write and (path in READ_ROUTES) != write
        endpoint = routes[path]["post"]
        assert endpoint["operationId"] == name
        assert endpoint["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith("/" + body.__name__)
        assert endpoint["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
            "/" + response.__name__
        )
        assert ("409" in endpoint["responses"]) == write
        assert f'"{path}"' in rust and f'"{path}"' in gateway
        request = ServiceRequest("POST", path, b"{}", "application/json", CONTRACT, "", str(uuid4()) if write else "")
        request.validate()
        with pytest.raises(Rejected):
            ServiceRequest(
                "POST", path, b"{}", "application/json", CONTRACT, "", "" if write else str(uuid4())
            ).validate()
    raw = b"a" * CHUNK_BYTES
    upload = ControlledUpload(
        expected_context=CONTEXT,
        upload_id=str(uuid4()),
        offset=0,
        file=file_for(raw),
        data_base64=base64.b64encode(raw).decode(),
    )
    assert len(upload.model_dump_json().encode()) < MAX_BODY_BYTES

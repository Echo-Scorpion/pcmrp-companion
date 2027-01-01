"""Signed Documents transfers in a disposable database. No media, site or shared storage access."""

import base64
import struct
from hashlib import sha256
from io import BytesIO
from uuid import uuid4
from zipfile import ZipFile

import psycopg
import pytest
from pydantic import ValidationError

from book_builder.service.api_contract import DocumentNotFound
from book_builder.service.controlled_values import CHUNK_BYTES, CertificateFile, ControlledFile, ControlledUpload
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import CONTEXT, sample_pdf
from pilot_tests.test_controlled_service import TEMPLATE, crew, upload  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def movie(size=100, track=b"vide"):
    def box(tag, payload):
        return struct.pack(">I4s", 8 + len(payload), tag) + payload

    header = box(b"mvhd", bytes(12) + struct.pack(">II", 1000, 3_600_000))
    handler = box(b"hdlr", bytes(8) + track)
    metadata = box(b"moov", header + box(b"trak", box(b"mdia", handler)))
    return box(b"ftyp", b"mp42") + box(b"mdat", bytes(size)) + metadata


def workbook(extra=None):
    output = BytesIO()
    with ZipFile(output, "w") as z:
        z.writestr(
            "[Content_Types].xml",
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
        )
        z.writestr(
            "_rels/.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        z.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="Run" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        z.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>4</v></c></row></sheetData></worksheet>',
        )
        if extra:
            z.writestr(*extra)
    return output.getvalue()


def piece(raw, mime, *, upload_id=None, offset=0):
    return {
        "upload_id": upload_id or str(uuid4()),
        "file": {"sha256": sha256(raw).hexdigest(), "byte_length": len(raw), "media_type": mime},
        "offset": offset,
        "data_base64": base64.b64encode(raw[offset : offset + CHUNK_BYTES]).decode(),
    }


def test_whole_file_reads_stay_pinned_beside_segmented_content(crew):  # noqa: F811
    request, switch, _ = crew
    switch("documents")
    raw = sample_pdf()
    first = upload(request, raw)
    assert request("/documents/approve", **first)[0] == 200
    video = movie(CHUNK_BYTES + 37)
    second = upload(request, video, "video/mp4") | {"label": "B", "expected_revision": "1"}
    assert request("/documents/approve", **second)[0] == 200
    original = {"code": "WELD", "revision": "1", "sha256": first["sha256"]}
    current = {"code": "WELD", "revision": "2", "sha256": second["sha256"]}
    # A client without offsets must never mistake a partial file for the whole original.
    with pytest.raises(DocumentNotFound):
        request("/documents/content", **current)
    status, chunk = request("/documents/content", **current, offset=0)
    assert status == 200 and base64.b64decode(chunk["data_base64"]) == video[:CHUNK_BYTES]
    status, whole = request("/documents/content", **original)
    assert status == 200 and base64.b64decode(whole["data_base64"]) == raw
    switch("documents", mode="off", members=[])
    with pytest.raises(Forbidden):
        request("/documents/content", **original)


def test_long_video_uses_chunked_readback_replays_and_stays_pinned(crew, operations):  # noqa: F811
    request, switch, _ = crew
    switch("documents")
    raw = movie(8 * 1024 * 1024 + 31)
    first = upload(request, raw, "video/mp4")
    cmd = str(uuid4())
    result = request("/documents/approve", key=cmd, **first)
    assert result[0] == 200
    assert request("/documents/approve", key=cmd, **first) == result
    query = {"code": "WELD", "revision": "1", "sha256": first["sha256"]}
    current = upload(request, b"Check the fixture.", "text/plain")
    assert request("/documents/approve", **(current | {"label": "B", "expected_revision": "1"}))[0] == 200
    for offset in range(0, len(raw), CHUNK_BYTES):
        status, reply = request("/documents/content", **query, offset=offset)
        assert status == 200 and reply["offset"] == offset and reply["file"]["byte_length"] == len(raw)
        assert base64.b64decode(reply["data_base64"]) == raw[offset : offset + CHUNK_BYTES]
    with pytest.raises(DocumentNotFound):
        request("/documents/content", **query, offset=CHUNK_BYTES * 100)
    with pytest.raises(DocumentNotFound):
        request("/documents/content", **(query | {"revision": "2"}), offset=0)
    with pytest.raises(psycopg.errors.InsufficientPrivilege), operations.users.store.transaction(write=True) as db:
        db.execute("DELETE FROM companion_service.controlled_parts")
    switch("documents", mode="off", members=[])
    with pytest.raises(Forbidden):
        request("/documents/content", **query, offset=0)


def test_video_may_cross_signed_32_bit_offsets_and_evidence_keeps_its_limits():
    offset = 20_000 * CHUNK_BYTES
    body = piece(b"tail", "video/webm")
    body["file"]["byte_length"] = offset + 4
    request = ControlledUpload(expected_context=CONTEXT, **(body | {"offset": offset}))
    assert request.offset == offset
    for mime in ("application/pdf", "video/webm", "text/plain", XLSX):
        with pytest.raises(ValidationError):
            CertificateFile(**(body["file"] | {"media_type": mime}))
    with pytest.raises(ValidationError):
        ControlledFile(**(body["file"] | {"media_type": "text/html"}))


def test_abandoned_invalid_and_swapped_files_never_become_revisions(crew):  # noqa: F811
    request, switch, _ = crew
    switch("documents")
    raw = movie(CHUNK_BYTES * 2)
    first = piece(raw, "video/mp4")
    uid = first["upload_id"]
    second = piece(raw, "video/mp4", upload_id=uid, offset=CHUNK_BYTES)
    last = piece(raw, "video/mp4", upload_id=uid, offset=2 * CHUNK_BYTES)
    conflict = (409, {"error": "upload_changed"})
    assert request("/documents/upload", **second) == conflict
    assert request("/documents/upload", **first)[0] == 200
    assert request("/documents/upload", **last) == conflict
    with pytest.raises(Forbidden):
        request("/documents/upload", OPERATOR.sid, **second)
    assert request("/documents/upload", **(first | {"data_base64": second["data_base64"]})) == conflict
    assert request("/documents/upload", **second)[0] == 200
    assert request("/documents/upload", **first)[1]["resume_at"] == 2 * CHUNK_BYTES
    premature = {key: item for key, item in TEMPLATE.items() if key != "fields"}
    premature.update(kind="drawing", source="Engineering", upload_id=uid, sha256=first["file"]["sha256"])
    assert request("/documents/approve", **premature) == conflict
    broken = last | {"data_base64": base64.b64encode(bytes(len(raw) - 2 * CHUNK_BYTES)).decode()}
    assert request("/documents/upload", **broken) == (409, {"error": "invalid_original"})
    assert request("/documents/upload", **last)[0] == 200
    assert request("/documents/approve", **premature)[0] == 200
    command = upload(request, raw, "video/mp4")
    assert request("/documents/approve", **(command | {"code": "SECOND"}))[0] == 200


def test_new_formats_are_validated_before_preview_and_never_run_workbook_code(crew):  # noqa: F811
    request, switch, _ = crew
    switch("documents")
    for raw, mime in [
        (workbook(), XLSX),
        (b"SKU,Qty\nBracket,2", "text/csv"),
        (b"SKU\tQty\nPlate\t1", "text/tab-separated-values"),
        (b"Fixture instructions", "text/plain"),
        (b"WEBVTT\n\n00:00.000 --> 00:04.000\nMove", "text/vtt"),
    ]:
        command = upload(request, raw, mime) | {"code": "DOC-" + sha256(raw).hexdigest()[:8].upper()}
        assert request("/documents/approve", **command)[0] == 200
        query = {"code": command["code"], "revision": "1", "sha256": command["sha256"], "offset": 0}
        assert base64.b64decode(request("/documents/content", **query)[1]["data_base64"]) == raw
    status, page = request(
        "/documents/list", state="current", view="catalog", include_summary=True, media_types=[XLSX, "text/csv"]
    )
    assert status == 200 and page["summary"]["media_uploads"] and page["summary"]["total"] == 2
    assert {row["card"]["file"]["media_type"] for row in page["items"]} == {XLSX, "text/csv"}
    for raw, mime in [
        (movie(track=b"soun"), "video/mp4"),
        (movie()[:-1], "video/mp4"),
        (movie(), "video/webm"),
        (b"MZ\0\0", "text/plain"),
        (b"\xff", "text/csv"),
        (b"not a workbook", XLSX),
        (workbook(("xl/vbaProject.bin", b"blocked")), XLSX),
        (workbook(("../other.xml", b"<test/>")), XLSX),
        (workbook(("xl/externalLinks/externalLink1.xml", b"<test/>")), XLSX),
        (
            workbook(
                (
                    "xl/worksheets/_rels/sheet1.xml.rels",
                    '<Relationships><Relationship TargetMode="External" Target="https://example.invalid/"/></Relationships>',
                )
            ),
            XLSX,
        ),
    ]:
        assert request("/documents/upload", **piece(raw, mime)) == (409, {"error": "invalid_original"})


def test_storage_reserves_bytes_until_expiry_and_freezes_the_approved_copy(crew, policies, operations):  # noqa: F811
    from book_builder.service.controlled_media_schema import verify_media

    request, switch, save = crew
    save()
    switch("documents", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])
    raw = movie(CHUNK_BYTES + 1)
    owner = policies[3]
    owner.execute("UPDATE companion_service.controlled_media_schema SET staging_bytes=%s", (len(raw),))
    item = piece(raw, "video/mp4")
    assert request("/documents/upload", **item)[0] == 200
    assert request("/documents/upload", OTHER, **piece(raw, "video/mp4")) == (409, {"error": "upload_limit"})
    owner.execute("UPDATE companion_service.controlled_parts SET received_at=now()-interval '25 hours'")
    approved = upload(request, raw, "video/mp4")
    assert request("/documents/approve", OTHER, **approved) == (409, {"error": "upload_changed"})
    assert request("/documents/approve", **approved)[0] == 200
    assert owner.execute("SELECT count(*) FROM companion_service.controlled_streams").fetchone() == (1,)
    with operations.users.store.transaction() as db:
        verify_media(db)
    with pytest.raises(psycopg.errors.ForeignKeyViolation), operations.users.store.transaction(write=True) as db:
        db.execute("DELETE FROM companion_service.controlled_streams")
    with pytest.raises(psycopg.errors.InsufficientPrivilege), operations.users.store.transaction(write=True) as db:
        db.execute("UPDATE companion_service.controlled_media_schema SET staging_bytes=1")
    owner.execute("UPDATE companion_service.controlled_parts SET received_at=now()-interval '2 days'")
    assert request("/documents/upload", **item)[0] == 200
    fetch = {"code": "WELD", "revision": "1", "sha256": approved["sha256"], "offset": 0}
    assert request("/documents/content", OPERATOR.sid, **fetch)[1]["data_base64"] == item["data_base64"]


def test_finalized_webm_and_quicktime_keep_long_durations(crew):  # noqa: F811
    def element(key, payload):
        return bytes.fromhex(key) + bytes([128 + len(payload)]) + payload

    header = element("1a45dfa3", element("4282", b"webm"))
    info = element("1549a966", element("4489", struct.pack(">d", 3600000)))
    tracks = element("1654ae6b", element("ae", element("83", bytes([1]))))
    raw = header + element("18538067", info + tracks + element("1f43b675", b"fixture"))
    request, switch, _ = crew
    switch("documents")
    for mime, content in [("video/webm", raw), ("video/quicktime", movie().replace(b"mp42", b"qt  "))]:
        assert request("/documents/upload", **piece(content, mime))[0] == 200

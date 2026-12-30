"""Bounded intake over the existing signed 256 KiB request envelope."""

import base64
import math
import re
from hashlib import sha256
from io import BytesIO
from threading import BoundedSemaphore
from uuid import UUID

from book_builder.bridge_assertions import Rejected

from .controlled_values import (
    CHUNK_BYTES,
    MAX_DOCUMENT,
    TEXT_TYPES,
    WORD_MIME,
    XLSX_MIME,
    ControlledConflict,
    ControlledFile,
)

# Avoid tying up interactive service workers on concurrent decodes. Parsing
# happens outside the state lock, with no connection or filesystem handle held.
_DECODER = BoundedSemaphore(1)
MAX_PIXELS = 16_000_000
MAX_PAGES = 64
_BLOCKED_PDF = re.compile(
    rb"/(?:JavaScript|JS|OpenAction|AA|Launch|SubmitForm|ImportData|URI|Link|GoToR|GoToE|"
    rb"EmbeddedFiles?|Filespec|EF|RichMedia|Movie|Sound|3D|XFA|AcroForm|Encrypt|ObjStm|"
    rb"XRefStm|Prev|Collection|Rendition|Hide|ResetForm|GoTo3DView|FileAttachment)"
    rb"(?=[\s\x00()<>\[\]{}/%]|$)",
    re.IGNORECASE,
)


def _pdf_pages(data):
    from pypdf import PdfReader
    from pypdf.generic import IndirectObject

    # Require a passive, single-revision PDF with a traditional cross-reference
    # table. Reject compressed object containers rather than scanning only the
    # visible half of a PDF. Names may contain escaped bytes such as /J#53.
    if not re.match(rb"%PDF-(?:1\.[0-7]|2\.0)[\r\n]", data):
        raise ValueError
    end = re.search(rb"startxref\s+([0-9]{1,10})\s+%%EOF\s*\Z", data[-1024:])
    if not end or data[int(end[1]) : int(end[1]) + 4] != b"xref":
        raise ValueError
    if data.count(b"endobj") > 20_000 or data.count(b"startxref") != 1 or data.count(b"#") > 100_000:
        raise ValueError
    # Cap declared work as well as actual bytes before the parser reads any
    # cross-reference subsection. Accept only plain, bounded entry tables.
    xref_start = int(end[1])
    trailer = data.find(b"trailer", xref_start)
    if not xref_start < trailer <= xref_start + 1_000_000:
        raise ValueError
    table = iter(data[xref_start + 4 : trailer].strip().splitlines())
    entries = 0
    for section in table:
        first, count = map(int, section.split())
        entries += count
        if first < 0 or count < 1 or first + count > 20_001 or entries > 20_001:
            raise ValueError
        for _ in range(count):
            if not re.fullmatch(rb"[0-9]{10} [0-9]{5} [fn] ?", next(table)):
                raise ValueError
    if not entries:
        raise ValueError
    names = re.sub(rb"#([0-9a-fA-F]{2})", lambda match: bytes([int(match[1], 16)]), data)
    if _BLOCKED_PDF.search(names):
        raise ValueError
    reader = PdfReader(BytesIO(data), strict=True)
    if reader.is_encrypted or reader.trailer["/Size"] > 20_001:
        raise ValueError
    # Count a bounded tree before asking a reader to flatten or decode pages.
    root = reader.trailer["/Root"]
    pending = [(root.raw_get("/Pages"), None, 0)]
    seen = set()
    pages = 0
    while pending:
        ref, media, depth = pending.pop()
        if not isinstance(ref, IndirectObject) or ref.idnum in seen or len(seen) >= 256 or depth > 16:
            raise ValueError
        seen.add(ref.idnum)
        node = ref.get_object()
        if "/MediaBox" in node:
            media = node["/MediaBox"]
        if node["/Type"] == "/Pages":
            kids = node["/Kids"]
            if not 1 <= len(kids) <= MAX_PAGES:
                raise ValueError
            pending.extend((kid, media, depth + 1) for kid in kids)
        elif node["/Type"] == "/Page" and media:
            x1, y1, x2, y2 = map(float, media)
            if any(not math.isfinite(n) or not 1 <= n <= 20_000 for n in (x2 - x1, y2 - y1)):
                raise ValueError
            pages += 1
        else:
            raise ValueError
    if not 1 <= pages <= MAX_PAGES or root["/Pages"]["/Count"] != pages:
        raise ValueError
    return pages


def _image(data, media_type):
    from PIL import Image

    if media_type == "image/png":
        format_name = "PNG"
        if not data.startswith(b"\x89PNG\r\n\x1a\n") or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82"):
            raise ValueError
    else:
        format_name = "JPEG"
        if not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
            raise ValueError
    with Image.open(BytesIO(data), formats=[format_name]) as image:
        if image.width * image.height > MAX_PIXELS or max(image.size) > 16_384 or getattr(image, "n_frames", 1) != 1:
            raise ValueError
        image.verify()
    with Image.open(BytesIO(data), formats=[format_name]) as image:
        image.load()
    return 1


def validate_original(file, content):
    if (
        not 1 <= len(content) <= MAX_DOCUMENT
        or len(content) != file.byte_length
        or sha256(content).hexdigest() != file.sha256
    ):
        raise ControlledConflict("invalid_original")
    if not _DECODER.acquire(blocking=False):
        raise ControlledConflict("upload_limit")
    try:
        if file.media_type in TEXT_TYPES:
            text = content.decode("utf-8-sig")
            if not text.strip() or re.search(r"[\x00-\x08\x0b\x0e-\x1f\x7f]", text):
                raise ValueError
            if file.media_type == "text/vtt" and not text.startswith("WEBVTT"):
                raise ValueError
            return 1
        if file.media_type == XLSX_MIME:
            from .controlled_sheets import validate_workbook

            return validate_workbook(content, _image)
        if file.media_type == WORD_MIME:
            from .controlled_word import validate_word

            return validate_word(content, _image)
        return _pdf_pages(content) if file.media_type == "application/pdf" else _image(content, file.media_type)
    except Exception:
        # A parser failure must never echo embedded document data in a response.
        raise ControlledConflict("invalid_original") from None
    finally:
        _DECODER.release()


def _file(row):
    return ControlledFile(sha256=row["file_sha256"], byte_length=row["byte_length"], media_type=row["media_type"])


def chunk_bytes(upload):
    try:
        content = base64.b64decode(upload.data_base64, validate=True)
    except ValueError as error:
        raise Rejected("request_json") from error
    if not content or len(content) != min(upload.file.byte_length - upload.offset, CHUNK_BYTES):
        raise ControlledConflict("invalid_original")
    return content


def candidate(connection, sid, upload):
    """Verify the final chunk with its preceding bytes before a preview is offered."""
    prefix = connection.execute(
        "SELECT file_sha256,byte_length,media_type,content FROM companion_service.controlled_chunks "
        "WHERE actor_sid=%s AND upload_id=%s AND position<%s AND received_at >= now() - interval '1 day' "
        "ORDER BY position",
        (sid, UUID(upload.upload_id), upload.offset),
    ).fetchall()
    data = b"".join(row["content"] for row in prefix)
    if len(data) != upload.offset or any(_file(row) != upload.file for row in prefix):
        raise ControlledConflict("upload_changed")
    return data + chunk_bytes(upload)


def stage_chunk(connection, sid, upload):
    if upload.file.media_type == WORD_MIME:
        from .controlled_schema import has_word_intake

        if not has_word_intake(connection):
            raise ControlledConflict("invalid_original")
    content = chunk_bytes(upload)
    connection.execute(
        "DELETE FROM companion_service.controlled_chunks c USING companion_service.controlled_chunks first_chunk "
        "WHERE first_chunk.position=0 AND first_chunk.received_at < now() - interval '1 day' "
        "AND c.actor_sid=first_chunk.actor_sid AND c.upload_id=first_chunk.upload_id"
    )
    upload_id = UUID(upload.upload_id)
    rows = connection.execute(
        "SELECT file_sha256,byte_length,media_type,position,octet_length(content) AS size,"
        "CASE WHEN position=%s THEN content=%s ELSE false END AS same "
        "FROM companion_service.controlled_chunks WHERE actor_sid=%s AND upload_id=%s",
        (upload.offset, content, sid, upload_id),
    ).fetchall()
    if rows and _file(rows[0]) != upload.file:
        raise ControlledConflict("upload_changed")
    for row in rows:
        if row["position"] == upload.offset:
            if row["same"]:
                return
            raise ControlledConflict("upload_changed")
    if upload.offset != sum(row["size"] for row in rows):
        raise ControlledConflict("upload_changed")
    # Reserve the full length on the first chunk. Abandoned intakes therefore
    # cannot consume unlimited staging storage or hold a database connection.
    if not rows:
        limits = connection.execute(
            "SELECT count(*) FILTER (WHERE actor_sid=%s) AS mine,coalesce(sum(byte_length),0) AS total "
            "FROM companion_service.controlled_chunks WHERE position=0",
            (sid,),
        ).fetchone()
        if limits["mine"] >= 8 or limits["total"] + upload.file.byte_length > 256 * 1024 * 1024:
            raise ControlledConflict("upload_limit")
    connection.execute(
        "INSERT INTO companion_service.controlled_chunks "
        "(actor_sid,upload_id,file_sha256,byte_length,media_type,position,content) VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (sid, upload_id, upload.file.sha256, upload.file.byte_length, upload.file.media_type, upload.offset, content),
    )


def assembled(connection, sid, change):
    rows = connection.execute(
        "SELECT file_sha256,byte_length,media_type,content FROM companion_service.controlled_chunks "
        "WHERE actor_sid=%s AND upload_id=%s AND received_at >= now() - interval '1 day' ORDER BY position",
        (sid, UUID(change.upload_id)),
    ).fetchall()
    if not rows or rows[0]["file_sha256"] != change.sha256:
        raise ControlledConflict("upload_changed")
    return _file(rows[0]), b"".join(row["content"] for row in rows)


def retain(connection, sid, change, verified):
    # Recheck membership and identity under the state lock. The original was
    # decoded before acquiring this lock and never comes from the workstation again.
    file, pages, content = verified
    same_file, current = assembled(connection, sid, change)
    if file != same_file or current != content:
        raise ControlledConflict("upload_changed")
    connection.execute(
        "INSERT INTO companion_service.controlled_files(sha256,content) VALUES (%s,%s) ON CONFLICT (sha256) DO NOTHING",
        (file.sha256, content),
    )
    connection.execute(
        "DELETE FROM companion_service.controlled_chunks WHERE actor_sid=%s AND upload_id=%s",
        (sid, UUID(change.upload_id)),
    )
    return file, pages

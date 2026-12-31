"""Signed, resumable originals. Only completed transfers can back a publication."""

from dataclasses import dataclass
from hashlib import sha256
from threading import BoundedSemaphore
from uuid import UUID, uuid4

from .api_contract import DocumentNotFound
from .controlled_content import chunk_bytes, validate_original
from .controlled_media_schema import has_media
from .controlled_values import CHUNK_BYTES, VIDEO_TYPES, ControlledConflict, ControlledFile
from .controlled_video import validate_video
from .store import StoreConflict

_VERIFY = BoundedSemaphore(1)
_ACTIVE = """
    FROM companion_service.controlled_streams s
    JOIN LATERAL (
        SELECT position+octet_length(content) AS received,received_at,pages
        FROM companion_service.controlled_parts WHERE stream_id=s.stream_id
        ORDER BY position DESC LIMIT 1
    ) last ON true
    WHERE NOT EXISTS (SELECT FROM companion_service.controlled_files f WHERE f.stream_id=s.stream_id)
"""


@dataclass(frozen=True)
class Transfer:
    stream_id: UUID | None
    file: ControlledFile
    pages: int
    received: int


def _staged(db, sid, uid):
    row = db.execute(
        "SELECT s.*,last.received,last.pages,last.received_at >= now()-interval '1 day' AS active "
        + _ACTIVE
        + " AND s.actor_sid=%s AND s.upload_id=%s",
        (sid, UUID(uid)),
    ).fetchone()
    if not row or not row["active"]:
        return None
    file = ControlledFile(media_type=row["media_type"], byte_length=row["byte_length"], sha256=row["file_sha256"])
    return Transfer(row["stream_id"], file, row["pages"] or 0, row["received"])


def _reserve(db, sid, upload):
    # Only unapproved uploads can expire. The permanent file FK also prevents a
    # service role from deleting a retained stream, even through cascading cleanup.
    db.execute(
        "DELETE FROM companion_service.controlled_streams WHERE stream_id IN (SELECT s.stream_id "
        + _ACTIVE
        + " AND last.received_at < now()-interval '1 day')"
    )
    limits = db.execute(
        "SELECT count(*) FILTER(WHERE s.actor_sid=%s) AS mine, coalesce(sum(s.byte_length),0) AS total,"
        "(SELECT staging_bytes FROM companion_service.controlled_media_schema WHERE singleton) AS budget " + _ACTIVE,
        (sid,),
    ).fetchone()
    file = upload.file
    if limits["mine"] >= 8 or limits["total"] + file.byte_length > limits["budget"]:
        raise ControlledConflict("upload_limit")
    uid = UUID(upload.upload_id)
    if db.execute(
        "SELECT 1 FROM companion_service.controlled_chunks WHERE actor_sid=%s AND upload_id=%s LIMIT 1", (sid, uid)
    ).fetchone():
        raise ControlledConflict("upload_changed")
    token = uuid4()
    created = db.execute(
        "INSERT INTO companion_service.controlled_streams "
        "(stream_id,actor_sid,upload_id,file_sha256,byte_length,media_type) VALUES (%s,%s,%s,%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING stream_id",
        (token, sid, uid, file.sha256, file.byte_length, file.media_type),
    ).fetchone()
    if not created:
        raise ControlledConflict("upload_changed")
    return token


def _part(db, token, position):
    row = db.execute(
        "SELECT content,checksum FROM companion_service.controlled_parts WHERE stream_id=%s AND position=%s",
        (token, position),
        binary=True,
    ).fetchone()
    if not row or sha256(row["content"]).digest() != row["checksum"]:
        raise StoreConflict("Document part missing or damaged")
    return row["content"]


def _prefix(db, token, stop):
    seen = 0
    if stop:
        # Fetch a few parts at once, never a whole movie or a single giant bytea.
        with db.cursor(name="document_prefix", binary=True) as cursor:
            cursor.itersize = 8
            cursor.execute(
                "SELECT position,content FROM companion_service.controlled_parts "
                "WHERE stream_id=%s AND position<%s ORDER BY position",
                (token, stop),
            )
            for row in cursor:
                if row["position"] != seen:
                    raise ControlledConflict("upload_changed")
                seen += len(row["content"])
                yield row["content"]
    if seen != stop:
        raise ControlledConflict("upload_changed")


def verify_last(db, sid, upload):
    """Run the expensive pass on a read-only snapshot, outside the shared state lock."""
    if not has_media(db):
        raise ControlledConflict("invalid_original")
    current = _staged(db, sid, upload.upload_id)
    token = current.stream_id if current else None
    file = upload.file
    data = chunk_bytes(upload)
    if current and current.file != file:
        raise ControlledConflict("upload_changed")
    if current and current.pages:
        if _part(db, token, upload.offset) != data:
            raise ControlledConflict("upload_changed")
        return current
    if (current.received if current else 0) != upload.offset:
        raise ControlledConflict("upload_changed")
    if not _VERIFY.acquire(blocking=False):
        raise ControlledConflict("upload_limit")
    try:
        prefix = _prefix(db, token, upload.offset)
        if file.media_type in VIDEO_TYPES:
            digest = sha256()
            for part in prefix:
                digest.update(part)
            digest.update(data)
            if digest.hexdigest() != file.sha256:
                raise ControlledConflict("invalid_original")

            def get_part(position):
                return data if position == upload.offset else _part(db, token, position)

            try:
                pages = validate_video(file, get_part)
            except ValueError:
                raise ControlledConflict("invalid_original") from None
        else:
            pages = validate_original(file, b"".join(prefix) + data)
        return Transfer(token, file, pages, file.byte_length)
    finally:
        _VERIFY.release()


def stage(db, sid, upload, verified):
    if not has_media(db):
        raise ControlledConflict("invalid_original")
    data = chunk_bytes(upload)
    current = _staged(db, sid, upload.upload_id)
    if current and current.file != upload.file:
        raise ControlledConflict("upload_changed")
    if current and upload.offset < current.received:
        if _part(db, current.stream_id, upload.offset) != data:
            raise ControlledConflict("upload_changed")
        return current.received
    if upload.offset != (current.received if current else 0):
        raise ControlledConflict("upload_changed")
    # An expired transfer reusing the same workstation UUID has a different
    # server identity. Its contents cannot inherit a previous verification.
    token = current.stream_id if current else None
    if verified and verified.stream_id != token:
        raise ControlledConflict("upload_changed")
    if token is None:
        token = _reserve(db, sid, upload)
    db.execute(
        "INSERT INTO companion_service.controlled_parts (stream_id,byte_length,position,content,pages) "
        "VALUES (%s,%s,%s,%s,%s)",
        (token, upload.file.byte_length, upload.offset, data, verified.pages if verified else None),
    )
    return upload.offset + len(data)


def completed(db, sid, change):
    if not has_media(db):
        return None
    current = _staged(db, sid, change.upload_id)
    if current and (
        not current.pages or current.file.sha256 != change.sha256 or current.received != current.file.byte_length
    ):
        raise ControlledConflict("upload_changed")
    return current


def retain(db, sid, change, verified):
    if completed(db, sid, change) != verified:
        raise ControlledConflict("upload_changed")
    stored = db.execute(
        "INSERT INTO companion_service.controlled_files (sha256,stream_id) VALUES (%s,%s) "
        "ON CONFLICT (sha256) DO NOTHING RETURNING sha256",
        (verified.file.sha256, verified.stream_id),
    ).fetchone()
    if not stored:
        # Identical originals share one durable copy, just like legacy files.
        db.execute("DELETE FROM companion_service.controlled_streams WHERE stream_id=%s", (verified.stream_id,))
    return verified.file, verified.pages


def read_part(db, file, offset):
    if offset is None or offset >= file.byte_length:
        raise DocumentNotFound
    source = db.execute(
        "SELECT f.stream_id,s.byte_length FROM companion_service.controlled_files f "
        "JOIN companion_service.controlled_streams s USING(stream_id) WHERE f.sha256=%s",
        (file.sha256,),
    ).fetchone()
    if not source or source["byte_length"] != file.byte_length:
        raise StoreConflict("Managed original does not match its approved revision")
    data = _part(db, source["stream_id"], offset)
    if len(data) != min(CHUNK_BYTES, file.byte_length - offset):
        raise StoreConflict("Document part has incorrect length")
    return data

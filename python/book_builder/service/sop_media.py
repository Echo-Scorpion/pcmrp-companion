"""Bounded transfers. A digest identifies bytes, but grants no permission to read them."""

import base64
from hashlib import sha256
from io import BytesIO
from typing import Annotated, Literal

from PIL import Image, ImageOps
from pydantic import Field, model_validator

from .api_contract import Revision
from .lean_values import LeanBody, LeanConflict, LeanId, LeanResponse, checked_image, stored
from .sop_access import require_visible_record
from .sop_values import SopDigest, SopMedia, SopMime, SopSize
from .sop_video import valid_clip
from .systems import employee_systems, require_system

CHUNK = 180_000
STAGING_LIMIT = 32 * 1024 * 1024


class SopUpload(LeanBody):
    purpose: Literal["instruction", "evidence"]
    sha256: SopDigest
    size: SopSize
    part: Annotated[int, Field(ge=0, le=46)]
    data: Annotated[str, Field(min_length=4, max_length=240_000)]

    @model_validator(mode="after")
    def correct_length(self):
        if self.purpose == "evidence" and self.size > 120_000:
            raise ValueError("Use a single evidence photo up to 120 KB")
        expected = min(CHUNK, self.size - self.part * CHUNK)
        if expected <= 0 or len(base64.b64decode(self.data, validate=True)) != expected:
            raise ValueError("Upload the exact file piece")
        return self


class SopMediaQuery(LeanBody):
    procedure_id: LeanId
    revision: Revision
    sha256: SopDigest
    record_id: LeanId | None = None
    approved_only: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def current_instruction_media(self):
        if self.approved_only and self.record_id:
            raise ValueError("An approved attachment cannot be an operator's evidence")
        return self


class SopMediaResponse(LeanResponse):
    sha256: SopDigest
    mime: SopMime
    data: str


def upload(connection, actor, command):
    # Stage bytes for the submitting person only. The transaction lock serializes
    # quota checks, final binding and retries, including after a dropped response.
    connection.execute("DELETE FROM companion_service.sop_staging WHERE uploaded_at < now() - interval '24 hours'")
    key = (actor.sid, command.sha256, command.purpose, command.part)
    chunk = base64.b64decode(command.data, validate=True)
    previous = connection.execute(
        "SELECT bytes FROM companion_service.sop_staging WHERE actor_sid=%s AND sha256=%s AND purpose=%s AND part=%s",
        key,
    ).fetchone()
    if previous:
        if previous["bytes"] != chunk:
            raise LeanConflict("sop_media")
    else:
        staged = connection.execute(
            "SELECT COALESCE(sum(octet_length(bytes)),0) AS size,count(*) AS pieces "
            "FROM companion_service.sop_staging WHERE actor_sid=%s",
            (actor.sid,),
        ).fetchone()
        if staged["size"] + len(chunk) > STAGING_LIMIT or staged["pieces"] >= 512:
            raise LeanConflict("sop_media_limit")
        connection.execute(
            "INSERT INTO companion_service.sop_staging(actor_sid,sha256,purpose,part,bytes) VALUES (%s,%s,%s,%s,%s)",
            (*key, chunk),
        )
    return "saved", command.part + 1, command.sha256


def validate_media(media, raw):
    if len(raw) != media.size or sha256(raw).hexdigest() != media.sha256:
        raise LeanConflict("sop_media")
    if media.mime.startswith("image/"):
        try:
            checked_image(base64.b64encode(raw).decode("ascii"), media.mime)
        except ValueError as exc:
            raise LeanConflict("sop_media") from exc
    elif not valid_clip(media.mime, raw, media.duration_ms):
        raise LeanConflict("sop_media")


def retained_bytes(connection, media):
    row = connection.execute(
        "SELECT bytes FROM companion_service.sop_media WHERE sha256=%s", (media.sha256,)
    ).fetchone()
    if not row:
        raise LeanConflict("sop_media")
    raw = row["bytes"]
    validate_media(media, raw)
    return raw


def bind_media(connection, actor, media_items, *, purpose, inherited=()):
    """Bind on the same transaction as the draft or run. Never trust a guessed digest."""
    checked = {}
    for media in media_items:
        signature = (media.mime, media.duration_ms, media.size)
        if media.sha256 in checked:
            if checked[media.sha256] != signature:
                raise LeanConflict("sop_media")
            continue
        checked[media.sha256] = signature
        key = actor.sid, media.sha256, purpose
        if media.sha256 in inherited:
            retained_bytes(connection, media)
        else:
            rows = connection.execute(
                "SELECT bytes,part FROM companion_service.sop_staging WHERE actor_sid=%s AND sha256=%s AND purpose=%s "
                "ORDER BY part",
                key,
            ).fetchall()
            if any(i != row["part"] for i, row in enumerate(rows)):
                raise LeanConflict("sop_media")
            raw = b"".join(row["bytes"] for row in rows)
            validate_media(media, raw)
            connection.execute(
                "INSERT INTO companion_service.sop_media(sha256,bytes) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                (media.sha256, raw),
            )
        connection.execute(
            "DELETE FROM companion_service.sop_staging WHERE actor_sid=%s AND sha256=%s AND purpose=%s", key
        )


def thumbnail(connection, steps, selected=None):
    """Store one small catalog preview with its revision. Never feature a rejected result."""
    for step in steps:
        item = step.thumbnail_source(selected)
        if not item:
            continue
        raw = retained_bytes(connection, item) if isinstance(item, SopMedia) else base64.b64decode(item.data)
        preview = BytesIO()
        with Image.open(BytesIO(raw)) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.thumbnail((192, 128), Image.Resampling.LANCZOS)
            image.save(preview, format="JPEG", quality=76)
        return {"mime": "image/jpeg", "alt": item.alt, "data": base64.b64encode(preview.getvalue()).decode("ascii")}
    return None


def read_media(connection, actor, query, role):
    if query.record_id:
        require_system(connection, actor, "procedures", supervise=True)
        details = require_visible_record(connection, actor, role, query)
        items = (a["evidence"] for a in details["answers"] if a.get("evidence"))
    else:
        supervisor = "procedures" in employee_systems(connection, actor, role).supervised
        row = connection.execute(
            "SELECT content FROM companion_service.lean_procedures p WHERE p.procedure_id=%s AND p.revision=%s AND "
            "(%s OR EXISTS (SELECT 1 FROM companion_service.lean_reviews r WHERE r.procedure_id=p.procedure_id "
            "AND r.revision=p.revision AND r.outcome='approved'))",
            (query.procedure_id, int(query.revision), supervisor),
        ).fetchone()
        items = (m for s in row["content"]["steps"] for m in s.get("media", [])) if row else ()
    match = next((item for item in items if item["sha256"] == query.sha256), None)
    if not match:
        raise LeanConflict("lean_missing")
    media = stored(SopMedia, match)
    raw = retained_bytes(connection, media)
    return {"sha256": media.sha256, "mime": media.mime, "data": base64.b64encode(raw).decode("ascii")}

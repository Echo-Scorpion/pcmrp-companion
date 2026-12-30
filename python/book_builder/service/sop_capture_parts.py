"""Bound one transfer, validate every referenced file, then expose a complete packet to one author."""

import base64
from collections import defaultdict

from psycopg.types.json import Jsonb

from .lean_values import LeanConflict
from .sop_media import validate_media


def validate_rows(scope, rows):
    # HTML maxLength counts UTF-16 code units. A supplementary character occupies two.
    if any(len((row.words or "").encode("utf-16-le")) > 2 * scope.word_space for row in rows):
        raise LeanConflict("sop_capture")
    if scope.step:
        if len(rows) != 1 or rows[0].title or len(rows[0].media) > scope.spaces:
            raise LeanConflict("sop_capture")
    elif len(rows) > scope.spaces or any(not row.title for row in rows):
        raise LeanConflict("sop_capture")
    media = [item for row in rows for item in row.media]
    if len(media) > 40 or sum(item.size for item in media) > scope.max_bytes:
        raise LeanConflict("sop_capture")
    files = {}
    for item in media:
        previous = files.get(item.sha256)
        if previous and (item.size, item.mime, item.duration_ms) != (
            previous.size,
            previous.mime,
            previous.duration_ms,
        ):
            raise LeanConflict("sop_capture")
        files[item.sha256] = item
    return files


def _finish(db, key, scope, items, rows):
    files = validate_rows(scope, rows)
    if files.keys() != items.keys():
        raise LeanConflict("sop_capture")
    for digest, file in files.items():
        parts = items[digest]
        if sum(p["length"] for p in parts) != file.size or file.size != parts[0]["size"]:
            raise LeanConflict("sop_capture")
        data = db.execute(
            "SELECT bytes FROM companion_service.sop_capture_parts WHERE pair_id=%s AND sha256=%s ORDER BY part",
            (key, digest),
        )
        validate_media(file, b"".join(row["bytes"] for row in data))


def receive(db, key, scope, command):
    prior = db.execute(
        "SELECT transfer_id,sequence,sha256,size,part,octet_length(bytes) AS length FROM companion_service.sop_capture_parts "
        "WHERE pair_id=%s ORDER BY sequence",
        (key,),
    ).fetchall()
    if (
        command.sequence != len(prior) + 1
        or prior
        and (prior[0]["transfer_id"] != command.transfer_id or prior[-1]["sha256"] is None)
    ):
        raise LeanConflict("sop_capture")
    items = defaultdict(list)
    for row in prior:
        items[row["sha256"]].append(row)
    piece = command.piece
    values = (key, command.transfer_id, command.sequence)
    if piece:
        parts = items.get(piece.sha256, [])
        size = sum(p[0]["size"] for p in items.values()) + (0 if parts else piece.size)
        count = len(items) + (0 if parts else 1)
        if (
            piece.part != len(parts)
            or parts
            and parts[0]["size"] != piece.size
            or size > scope.max_bytes
            or count > (scope.spaces if scope.step else min(40, 6 * scope.spaces))
        ):
            raise LeanConflict("sop_capture")
        db.execute(
            "INSERT INTO companion_service.sop_capture_parts(pair_id,transfer_id,sequence,sha256,size,part,bytes) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (*values, piece.sha256, piece.size, piece.part, base64.b64decode(piece.data, validate=True)),
        )
    else:
        _finish(db, key, scope, items, command.rows)
        db.execute(
            "INSERT INTO companion_service.sop_capture_parts(pair_id,transfer_id,sequence,manifest) VALUES (%s,%s,%s,%s)",
            (*values, Jsonb([item.model_dump(mode="json") for item in command.rows])),
        )
    if not db.execute(
        "SELECT 1 FROM companion_service.sop_capture_inbox WHERE pair_id=%s AND expires_at>clock_timestamp()",
        (key,),
    ).fetchone():
        raise LeanConflict("sop_pair")

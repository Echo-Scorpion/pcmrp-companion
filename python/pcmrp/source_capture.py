"""Check one explicit reader receipt and already-open bounded byte streams.

This is independent byte/manifest verification, not a file-opening authority,
DBF decoder, publication operation or proof of a FoxPro transaction boundary.
The caller owns file-handle acquisition, process deadlines and any protected
staging needed before a later decoder reopens files. Receipt claims alone do
not establish Windows identity; enrollment and trusted reader execution do.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import BinaryIO
from uuid import UUID

MAX_RECEIPT_BYTES = 16384
MAX_FILE_BYTES = 256 * 1024 * 1024
MAX_CAPTURE_BYTES = 1024 * 1024 * 1024
REQUIRED_FILES = {"PARTMAST.DBF", "BOM.DBF", "SALES.DBF"}
CAPTURE_SCHEMAS = {"pcmrp-source-capture-1", "pcmrp-source-capture-2"}
FIELDS = {
    "schema",
    "files",
    "capturedAtUtc",
    "sourceWriteAccessRequested",
    "twoReadPassesMatched",
    "transactionalSnapshot",
    "backendPublished",
    "limitation",
    "instanceId",
    "captureId",
    "sid",
    "logonType",
    "elevated",
    "sessionId",
}


class CaptureError(ValueError):
    """Fixed diagnostics never reflect a path or source record."""


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CaptureError("Duplicate receipt key")
        result[key] = value
    return result


def _uuid(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        return False


def review_capture(
    receipt_bytes: bytes,
    streams: Mapping[str, BinaryIO],
    *,
    expected_instance: str,
    expected_capture: str,
    expected_sid: str,
    expected_schema: str = "pcmrp-source-capture-2",
) -> dict:
    """Consume exact selected streams and return a non-publishing review.

    Streams must start at zero. No seek, path resolution, fallback selection,
    directory discovery or DBF interpretation happens here. The returned hash
    binds the exact receipt bytes (including declared source metadata).
    """
    if (
        not isinstance(expected_schema, str)
        or expected_schema not in CAPTURE_SCHEMAS
        or not _uuid(expected_instance)
        or not isinstance(expected_capture, str)
        or re.fullmatch(r"[a-f0-9]{32}", expected_capture) is None
        or not isinstance(expected_sid, str)
        or re.fullmatch(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}", expected_sid) is None
    ):
        raise CaptureError("Explicit enrollment identity is invalid")
    if type(receipt_bytes) is not bytes or not 0 < len(receipt_bytes) <= MAX_RECEIPT_BYTES:
        raise CaptureError("Receipt byte bound exceeded")
    try:
        receipt = json.loads(receipt_bytes, object_pairs_hook=_object)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise CaptureError("Receipt is not unambiguous bounded JSON") from exc
    if not isinstance(receipt, dict) or set(receipt) != FIELDS:
        raise CaptureError("Receipt fields differ from contract")
    if (
        receipt["schema"] != expected_schema
        or receipt["instanceId"] != expected_instance
        or receipt["captureId"] != expected_capture
        or receipt["sid"] != expected_sid
    ):
        raise CaptureError("Receipt differs from selected enrollment and capture")
    if (
        receipt["sourceWriteAccessRequested"] is not False
        or receipt["twoReadPassesMatched"] is not True
        or receipt["transactionalSnapshot"] is not False
        or receipt["backendPublished"] is not False
        or receipt["elevated"] is not False
        or type(receipt["logonType"]) is not int
        or receipt["logonType"] != 4
        or type(receipt["sessionId"]) is not int
        or receipt["sessionId"] != 0
        or not isinstance(receipt["limitation"], str)
        or not 1 <= len(receipt["limitation"]) <= 1024
    ):
        raise CaptureError("Receipt claims differ from acquisition contract")
    stamp = receipt["capturedAtUtc"]
    try:
        if not isinstance(stamp, str) or len(stamp) > 40 or not stamp.endswith("Z"):
            raise ValueError
        if datetime.fromisoformat(stamp.replace("Z", "+00:00")).utcoffset() != UTC.utcoffset(None):
            raise ValueError
    except ValueError as exc:
        raise CaptureError("Capture timestamp is invalid") from exc
    files = receipt["files"]
    purchase_required = expected_schema == "pcmrp-source-capture-2"
    maximum_files = 16 if purchase_required else 12
    admitted_tables = "PARTMAST|BOM|SALES|INVOICE" + ("|PURCHASE" if purchase_required else "")
    if not isinstance(files, list) or not 3 <= len(files) <= maximum_files:
        raise CaptureError("Capture file count is invalid")
    selected = {}
    total = 0
    for item in files:
        if not isinstance(item, dict) or set(item) != {
            "name",
            "bytes",
            "sha256",
            "lastWriteUtcTicks",
        }:
            raise CaptureError("File descriptor fields differ from contract")
        name, length, digest, ticks = (item[key] for key in ("name", "bytes", "sha256", "lastWriteUtcTicks"))
        if (
            not isinstance(name, str)
            or not (
                purchase_required
                and name in {"RTMPLATE.DBF", "PARTVEND.DBF", "ADDRBOOK.DBF"}
                or re.fullmatch(rf"(?:{admitted_tables})\.(?:DBF|FPT|DBT)", name)
            )
            or name in selected
            or type(length) is not int
            or not 0 < length <= MAX_FILE_BYTES
            or not isinstance(digest, str)
            or re.fullmatch(r"[A-F0-9]{64}", digest) is None
            or type(ticks) is not int
            or not 0 <= ticks <= 3155378975999999999
        ):
            raise CaptureError("File descriptor is invalid or duplicated")
        total += length
        if total > MAX_CAPTURE_BYTES:
            raise CaptureError("Capture byte bound exceeded")
        selected[name] = item
    if ("PARTVEND.DBF" in selected) != ("ADDRBOOK.DBF" in selected):
        raise CaptureError("The supplier catalog requires paired part and vendor identities")
    required = REQUIRED_FILES | ({"PURCHASE.DBF"} if purchase_required else set())
    if not required <= selected.keys() or any(name.split(".")[0] + ".DBF" not in selected for name in selected):
        raise CaptureError("Required table or companion owner is absent")
    if not isinstance(streams, Mapping) or set(streams) != set(selected):
        raise CaptureError("Selected streams differ from receipt membership")
    for name, item in selected.items():
        try:
            source = streams[name]
            if source.tell() != 0:
                raise CaptureError("Selected stream is not at its start")
            digest = hashlib.sha256()
            remaining = item["bytes"]
            while remaining:
                requested = min(remaining, 1024 * 1024)
                block = source.read(requested)
                if not isinstance(block, bytes) or not 0 < len(block) <= requested:
                    raise CaptureError("Selected byte stream is truncated or invalid")
                digest.update(block)
                remaining -= len(block)
            if source.read(1) != b"":
                raise CaptureError("Selected byte stream grew")
            if digest.hexdigest().upper() != item["sha256"]:
                raise CaptureError("Stored bytes differ from receipt")
        except OSError as exc:
            raise CaptureError("Selected byte stream could not be verified") from exc
    return {
        "schema": "pcmrp-source-review-2",
        "sourceSchema": expected_schema,
        "purchaseSourcePresent": purchase_required,
        "instanceId": expected_instance,
        "captureId": expected_capture,
        "receiptSha256": hashlib.sha256(receipt_bytes).hexdigest(),
        "files": [dict(selected[name]) for name in sorted(selected)],
        "bytes": total,
        "storedByteIdentityVerified": True,
        "transactionalSnapshot": False,
        "backendPublished": False,
        "limitation": "Byte identity only; decoding, protected staging and source-cut acceptance remain separate.",
    }

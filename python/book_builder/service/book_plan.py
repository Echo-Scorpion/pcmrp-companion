"""Bounded transfer of a computed Book between two service-owned worker processes."""

import base64
import json
import zlib
from hashlib import sha256

from book_builder.contract_json import read_object
from book_builder.document_preparation import prepared_json_value
from pcmrp.snapshot import SnapshotManager

from .report_results import MAX_PREPARATION

# Leave room for the separately admitted policy in the 20 MiB native request.
MAX_PACKED_BOOK = 2 * 1024 * 1024


def _basis(query):
    return sha256(query.model_dump_json().encode()).hexdigest()


def pack_book_plan(content, query):
    raw = json.dumps(
        {"basis": _basis(query), "content": content},
        separators=(",", ":"),
        allow_nan=False,
        default=prepared_json_value,
    ).encode()
    if len(raw) > MAX_PREPARATION:
        return None
    encoded = base64.b64encode(zlib.compress(raw, level=1))
    return encoded.decode("ascii") if len(encoded) <= MAX_PACKED_BOOK else None


def unpack_book_plan(encoded, query):
    if not 0 < len(encoded) <= MAX_PACKED_BOOK:
        raise ValueError("Invalid Book plan size")
    decompressor = zlib.decompressobj()
    raw = decompressor.decompress(base64.b64decode(encoded, validate=True), MAX_PREPARATION + 1)
    if len(raw) > MAX_PREPARATION or not decompressor.eof or decompressor.unused_data:
        raise ValueError("Invalid Book plan stream")
    envelope = read_object(raw)
    if set(envelope) != {"basis", "content"} or envelope["basis"] != _basis(query):
        raise ValueError("Book plan differs from its admitted selection")
    content = envelope["content"]
    freshness = content["planning"]["freshness"]
    freshness["is_stale"] = SnapshotManager.source_is_stale(freshness["last_load"])
    return content

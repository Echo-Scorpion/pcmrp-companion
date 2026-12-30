"""Prepare immutable drawing candidates; never publish or contact SharePoint.

The host must provide a protected, exclusively writable staging parent and an
owned bounded worker for PDF parsing. Its download context verifies the exact
selected item/eTag before entry and again on successful exit, without exposing
tokens or preauthenticated URLs here. Failed contexts leave private partial
evidence without a completion manifest. A separate publication owner must pin
the complete candidate before making it available to authorized clients.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from contextlib import AbstractContextManager
from datetime import datetime
from pathlib import Path
from typing import BinaryIO
from uuid import uuid4

from book_builder.document_artifact import describe_pdf_bytes
from book_builder.pilot.enrollment_files import ordinary, write_new
from book_builder.service.library_inventory import LibraryError, review_library_capture

from .library_diagnostics import AcquisitionError
from .library_resources import (
    MAX_FILE_BYTES,
    MAX_GENERATION_BYTES,
    MAX_MANIFEST_BYTES,
    LibraryFile,
    LibraryResource,
    PreparedLibraryGeneration,
)


def _timestamp(value: str) -> datetime:
    try:
        result = datetime.fromisoformat(value)
        if result.utcoffset() is None:
            raise ValueError
        return result
    except (TypeError, ValueError) as exc:
        raise LibraryError("Library observation time requires an explicit zone") from exc


def _read_download(source: BinaryIO, size: int) -> bytes:
    chunks, remaining = [], size
    while remaining:
        block = source.read(min(1024 * 1024, remaining))
        if not isinstance(block, bytes) or not block or len(block) > remaining:
            raise AcquisitionError("content_length")
        chunks.append(block)
        remaining -= len(block)
    if source.read(1) != b"":
        raise AcquisitionError("content_length")
    return b"".join(chunks)


def prepare_library_generation(
    destination: Path,
    capture_bytes: bytes,
    resource: LibraryResource,
    download: Callable[[LibraryFile], AbstractContextManager[BinaryIO]],
    *,
    max_bytes: int = MAX_GENERATION_BYTES,
) -> PreparedLibraryGeneration:
    """Retain one complete enumeration; exceptions never replace older work.

    Each refresh uses a complete initial delta enumeration. Incremental cursor
    merge is not implied. The protected owner may impose a smaller total budget;
    it cannot raise these resource bounds. No arbitrary source path is accepted.
    """
    reviewed = review_library_capture(capture_bytes)
    if reviewed["driveId"] != resource.drive_id or reviewed["folderId"] != resource.folder_id:
        raise LibraryError("Library capture differs from enrolled selection")
    if _timestamp(reviewed["completedAtUtc"]) < _timestamp(reviewed["observedAtUtc"]):
        raise LibraryError("Library observation times are reversed")
    if (
        type(max_bytes) is not int
        or not 1 <= max_bytes <= MAX_GENERATION_BYTES
        or reviewed["pdfBytes"] > max_bytes
        or any(entry["bytes"] > MAX_FILE_BYTES for entry in reviewed["files"])
    ):
        raise LibraryError("Library candidate exceeds its byte budget")
    try:
        ordinary(destination.parent)
        destination.mkdir()
        ordinary(destination)
        (destination / "files").mkdir()
    except (OSError, ValueError) as exc:
        raise LibraryError("Library candidate requires a new protected directory") from exc
    records = []
    for entry in reviewed["files"]:
        selected = LibraryFile(entry["itemId"], entry["relativePath"], entry["bytes"], entry["eTag"])
        failure_kind = "content_unavailable"
        try:
            with download(selected) as stream:
                data = _read_download(stream, selected.byte_length)
            # Exiting the download context must confirm source metadata before
            # bytes can enter a complete retained candidate.
            failure_kind = "pdf_invalid"
            artifact = describe_pdf_bytes(data)
            failure_kind = "candidate_write"
            storage = "files/" + uuid4().hex + ".pdf"
            write_new(destination / storage, data)
        except Exception as exc:
            raise AcquisitionError(
                exc.kind if isinstance(exc, AcquisitionError) else failure_kind,
                http_status=exc.http_status if isinstance(exc, AcquisitionError) else None,
                item_sha256=hashlib.sha256(selected.item_id.encode()).hexdigest(),
            ) from None
        records.append({**entry, "storageKey": storage, "artifact": artifact})
    manifest = {
        "schema": "companion-library-generation-1",
        "resourceId": resource.resource_id,
        "driveId": resource.drive_id,
        "folderId": resource.folder_id,
        "captureSha256": reviewed["captureSha256"],
        "selectionSha256": reviewed["selectionSha256"],
        "observedAtUtc": reviewed["observedAtUtc"],
        "completedAtUtc": reviewed["completedAtUtc"],
        "files": records,
    }
    encoded = json.dumps(manifest, sort_keys=True, ensure_ascii=True, separators=(",", ":")).encode()
    if len(encoded) > MAX_MANIFEST_BYTES:
        raise LibraryError("Library completion manifest exceeds its byte budget")
    try:
        write_new(destination / "generation.json", encoded)
    except (OSError, ValueError) as exc:
        raise LibraryError("Library completion could not be retained") from exc
    return PreparedLibraryGeneration(destination, hashlib.sha256(encoded).hexdigest(), resource)

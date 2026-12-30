"""Describe retained PDF packets and return only bytes matching that description."""

from __future__ import annotations

import math
from io import BytesIO
from pathlib import Path
from typing import Any

from book_builder.retained_bytes import describe_bytes, matches_bytes, retain_bytes, valid_byte_description


class ArtifactError(ValueError):
    """The original packet cannot be verified; generating a new document is required."""


def _read_pdf(path: str) -> bytes:
    try:
        return Path(path).read_bytes()
    except (OSError, TypeError, ValueError) as exc:
        raise ArtifactError("The retained PDF is missing or unreadable. Generate a new document.") from exc


def _page_sizes(data: bytes) -> list[list[float]]:
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted:
            raise ValueError("Encrypted PDF")
        sizes = [[float(page.mediabox.width), float(page.mediabox.height)] for page in reader.pages]
        if not sizes or any(not math.isfinite(value) or value <= 0 for size in sizes for value in size):
            raise ValueError("Empty PDF or invalid page dimensions")
        return sizes
    except (PyPdfError, ValueError, TypeError, KeyError, OverflowError) as exc:
        raise ArtifactError("The retained PDF has no readable pages. Generate a new document.") from exc


def describe_pdf_bytes(data: bytes) -> dict[str, Any]:
    """Validate and describe original bytes already bounded by their owner."""
    sizes = _page_sizes(data)
    return {
        **describe_bytes(data),
        "page_count": len(sizes),
        "page_sizes": sizes,
    }


def describe_pdf(path: str) -> dict[str, Any]:
    """Record one generated packet, validating and hashing the same in-memory bytes."""
    return describe_pdf_bytes(_read_pdf(path))


def capture_pdf(source: str, directory: Path) -> tuple[str, dict[str, Any]]:
    """Retain and describe the same validated source bytes in a new owned file."""
    data = _read_pdf(source)
    artifact = describe_pdf_bytes(data)
    return retain_bytes(data, artifact, directory, "pdf"), artifact


def valid_pdf_description(artifact) -> bool:
    if not valid_byte_description(artifact):
        return False
    pages = artifact.get("page_sizes")
    return (
        type(artifact.get("page_count")) is int
        and artifact["page_count"] > 0
        and isinstance(pages, list)
        and len(pages) == artifact["page_count"]
        and all(
            isinstance(size, list)
            and len(size) == 2
            and all(type(value) in (int, float) and math.isfinite(value) and value > 0 for value in size)
            for size in pages
        )
    )


def read_verified_pdf(path: str, artifact: Any) -> bytes:
    """Return the verified bytes for use without reopening a mutable file path.

    An absent description is legacy/unverified, not an invitation to establish
    new provenance from whatever happens to be at the historical path now.
    """
    if artifact is None:
        raise ArtifactError("This older print job has no verified original PDF. Generate a new document.")
    if not valid_pdf_description(artifact):
        raise ArtifactError("The saved PDF description is invalid or unsupported. Generate a new document.")
    data = _read_pdf(path)
    if not matches_bytes(data, artifact):
        raise ArtifactError("The retained PDF changed after generation. Generate a new document.")
    if _page_sizes(data) != artifact["page_sizes"]:
        raise ArtifactError("The saved PDF page description does not match. Generate a new document.")
    return data


def pdf_resource_artifacts(manifest: dict) -> dict:
    """Index captured PDFs, leaving DOCX resources to their own adapter."""
    return {item["path"]: item["artifact"] for item in manifest["files"] if item.get("format", "pdf") == "pdf"}


def pdf_resource_source(path: str, artifacts: dict):
    """Feed PDF composition verified resource bytes or a generated section path."""
    artifact = artifacts.get(path)
    return BytesIO(read_verified_pdf(path, artifact)) if artifact is not None else path

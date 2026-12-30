"""Retain and verify checklist DOCX bytes without treating them as rendered PDFs."""

from io import BytesIO
from pathlib import Path
from zipfile import BadZipFile

from book_builder.document_artifact import ArtifactError
from book_builder.retained_bytes import describe_bytes, matches_bytes, retain_bytes, valid_byte_description


def _read_docx(path: str) -> bytes:
    try:
        return Path(path).read_bytes()
    except (OSError, TypeError, ValueError) as exc:
        raise ArtifactError("The retained DOCX template is missing or unreadable. Generate a new document.") from exc


def _validate_docx(data: bytes) -> None:
    from docx import Document
    from lxml.etree import XMLSyntaxError

    try:
        Document(BytesIO(data))
    except (OSError, ValueError, KeyError, BadZipFile, XMLSyntaxError) as exc:
        raise ArtifactError("The retained DOCX template is unreadable. Generate a new document.") from exc


def capture_docx(source: str, directory: Path) -> tuple[str, dict]:
    return capture_docx_bytes(_read_docx(source), directory)


def capture_docx_bytes(data: bytes, directory: Path) -> tuple[str, dict]:
    """Validate and keep the same bytes, including when an approved manifest delivered them."""
    _validate_docx(data)
    artifact = {**describe_bytes(data), "format": "docx"}
    return retain_bytes(data, artifact, directory, "docx"), artifact


def read_verified_docx(path: str, artifact: dict) -> bytes:
    if not valid_byte_description(artifact) or artifact.get("format") != "docx":
        raise ArtifactError("The saved DOCX template description is invalid. Generate a new document.")
    data = _read_docx(path)
    if not matches_bytes(data, artifact):
        raise ArtifactError("The retained DOCX template changed after capture. Generate a new document.")
    _validate_docx(data)
    return data

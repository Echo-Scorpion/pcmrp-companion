"""Bounded original-byte delivery, without PDF parsing or publication authority."""

import os
import stat
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from typing import Annotated

from pydantic import Field

from book_builder.pilot.enrollment_files import ordinary

from .policy_values import Model
from .report_results import GenerationResult, ResultIdentity
from .report_work import MAX_PDF_BYTES, Digest

REPORT_CHUNK_BYTES = 2 * 1024 * 1024


class ReportOriginalUnavailable(ValueError):
    """The requested original cannot be proven; never replace it on a read."""


class ReportContentQuery(Model):
    job_id: ResultIdentity
    artifact_id: ResultIdentity
    sha256: Digest
    offset: Annotated[int, Field(ge=0, lt=MAX_PDF_BYTES, multiple_of=REPORT_CHUNK_BYTES)] = 0


@dataclass(frozen=True)
class ReportChunk:
    offset: int
    next_offset: int | None
    data: bytes = field(repr=False)


def read_report_chunk(directory: Path, original: GenerationResult, offset: int) -> ReportChunk:
    """Hash one bounded stream and keep only the requested original-byte chunk."""
    try:
        if (
            type(offset) is not int
            or offset < 0
            or offset >= original.artifact.byte_length
            or offset % REPORT_CHUNK_BYTES
        ):
            raise ValueError("Invalid original offset")
        ordinary(directory)
        target = directory / original.relative_path
        ordinary(target)
        digest, total, selected = sha256(), 0, bytearray()
        length = original.artifact.byte_length
        with target.open("rb") as source:
            attributes = os.fstat(source.fileno())
            if not stat.S_ISREG(attributes.st_mode) or attributes.st_nlink != 1 or attributes.st_size != length:
                raise ValueError("Original file description differs")
            while total <= length:
                block = source.read(min(128 * 1024, length + 1 - total))
                if not block:
                    break
                start, end = max(0, offset - total), min(len(block), offset + REPORT_CHUNK_BYTES - total)
                if start < end:
                    selected.extend(block[start:end])
                digest.update(block)
                total += len(block)
        if total != length or digest.hexdigest() != original.artifact.sha256:
            raise ValueError("Original bytes differ")
        expected = min(REPORT_CHUNK_BYTES, length - offset)
        if len(selected) != expected:
            raise ValueError("Original chunk differs")
        return ReportChunk(offset, offset + expected if offset + expected < length else None, bytes(selected))
    except (OSError, ValueError, TypeError) as error:
        raise ReportOriginalUnavailable("Report original unavailable") from error

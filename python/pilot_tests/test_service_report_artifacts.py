"""Bounded original-byte reads never parse, replace or recalculate a Report."""

import json
import os
from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.service.report_artifacts import REPORT_CHUNK_BYTES, ReportOriginalUnavailable, read_report_chunk
from book_builder.service.report_results import GenerationResult


@pytest.fixture
def original(tmp_path):
    # The byte reader trusts only a caller's already-published typed receipt.
    # Native tests separately prove PDF semantics before that publication.
    data = b"retained original\n" + bytes(range(256)) * (REPORT_CHUNK_BYTES // 128 + 1)
    identity = uuid4().hex
    target = tmp_path / "originals" / (identity + ".pdf")
    target.parent.mkdir()
    target.write_bytes(data)
    receipt = GenerationResult.model_validate_json(
        json.dumps(
            {
                "schema": "managed-report-pdf-1",
                "preparation_id": uuid4().hex,
                "source": {"last_load": None, "is_stale": True, "offline": False},
                "artifact": {
                    "version": 1,
                    "artifact_id": identity,
                    "sha256": sha256(data).hexdigest(),
                    "byte_length": len(data),
                    "page_count": 1,
                    "page_sizes": [[612, 792]],
                },
                "relative_path": "originals/" + identity + ".pdf",
            }
        )
    )
    return tmp_path, target, receipt, data


def test_original_chunks_reconstruct_exact_bytes_without_pdf_parsing(original, monkeypatch):
    root, _, receipt, data = original

    def forbidden(*args, **kwargs):
        pytest.fail("Original delivery attempted PDF parsing")

    monkeypatch.setattr("book_builder.document_artifact._page_sizes", forbidden)
    chunks = [read_report_chunk(root, receipt, offset) for offset in range(0, len(data), REPORT_CHUNK_BYTES)]
    assert b"".join(chunk.data for chunk in chunks) == data
    assert all(len(chunk.data) <= REPORT_CHUNK_BYTES for chunk in chunks)
    assert [chunk.next_offset for chunk in chunks] == [REPORT_CHUNK_BYTES, REPORT_CHUNK_BYTES * 2, None]


def test_tampering_outside_the_requested_chunk_cannot_release_bytes(original):
    root, target, receipt, data = original
    preserved = root / "preserved-original.pdf"
    preserved.write_bytes(data)
    target.write_bytes(bytes([data[0] ^ 1]) + data[1:])
    with pytest.raises(ReportOriginalUnavailable):
        read_report_chunk(root, receipt, REPORT_CHUNK_BYTES * 2)
    assert preserved.read_bytes() == data


@pytest.mark.parametrize("offset", [-1, 1, REPORT_CHUNK_BYTES * 3, True])
def test_invalid_offsets_never_read_a_different_range(original, offset):
    root, _, receipt, _ = original
    with pytest.raises(ReportOriginalUnavailable):
        read_report_chunk(root, receipt, offset)


def test_hard_linked_original_is_not_adopted(original):
    root, target, receipt, _ = original
    os.link(target, root / "second-link.pdf")
    with pytest.raises(ReportOriginalUnavailable):
        read_report_chunk(root, receipt, 0)


def test_missing_original_is_not_recreated(original):
    root, target, receipt, data = original
    preserved = target.with_suffix(".preserved")
    target.rename(preserved)
    with pytest.raises(ReportOriginalUnavailable):
        read_report_chunk(root, receipt, 0)
    assert not target.exists() and preserved.read_bytes() == data

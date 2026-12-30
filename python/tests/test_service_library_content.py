"""Chunk transfer never exposes bytes from an unverified retained original."""

import base64
import hashlib
import json

import pytest

from book_builder.service.library_resources import CONTENT_CHUNK_BYTES, LibraryError
from tests.test_service_library_generation import pdf_bytes, prepare


def test_complete_chunk_transfer_preserves_original_bytes_and_response_bound(tmp_path):
    # Trailing PDF whitespace is retained exactly, not normalized by admission.
    original = pdf_bytes() + b" " * CONTENT_CHUNK_BYTES
    generation = prepare(tmp_path, original)
    digest = hashlib.sha256(original).hexdigest()
    first = generation.read_chunk("drawing-a", sha256=digest)
    assert first.offset == 0 and first.next_offset == CONTENT_CHUNK_BYTES
    assert len(first.data) == CONTENT_CHUNK_BYTES
    assert first.generation_id == generation.generation_id and first.item_id == "drawing-a"
    assert first.sha256 == digest and first.byte_length == len(original)
    second = generation.read_chunk("drawing-a", sha256=digest, offset=first.next_offset)
    assert second.offset == CONTENT_CHUNK_BYTES and second.next_offset is None
    assert first.data + second.data == original
    assert len(json.dumps({"data": base64.b64encode(first.data).decode()}).encode()) < 17 * 1024 * 1024


@pytest.mark.parametrize("offset", [-1, True, 1.0, "0", 1, CONTENT_CHUNK_BYTES, 64 * 1024 * 1024])
def test_content_refuses_invalid_unaligned_or_past_end_offsets(tmp_path, offset):
    generation = prepare(tmp_path)
    with pytest.raises(LibraryError):
        generation.read_chunk("drawing-a", sha256=hashlib.sha256(pdf_bytes()).hexdigest(), offset=offset)


@pytest.mark.parametrize("digest", ["0" * 64, "../drawing.pdf", None])
def test_content_requires_exact_selected_digest(tmp_path, digest):
    generation = prepare(tmp_path)
    with pytest.raises(LibraryError):
        generation.read_chunk("drawing-a", sha256=digest)


def test_content_refuses_unknown_item_and_changed_or_missing_original(tmp_path):
    original = pdf_bytes()
    generation = prepare(tmp_path, original)
    digest = hashlib.sha256(original).hexdigest()
    with pytest.raises(LibraryError):
        generation.read_chunk("../drawing-a", sha256=digest)
    path = generation.directory / generation.metadata()["files"][0]["storageKey"]
    path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    with pytest.raises(LibraryError):
        generation.read_chunk("drawing-a", sha256=digest)
    path.unlink()
    with pytest.raises(LibraryError):
        generation.read_chunk("drawing-a", sha256=digest)


def test_later_chunk_checks_bytes_outside_requested_range(tmp_path):
    original = pdf_bytes() + b" " * CONTENT_CHUNK_BYTES
    generation = prepare(tmp_path, original)
    digest = hashlib.sha256(original).hexdigest()
    first = generation.read_chunk("drawing-a", sha256=digest)
    path = generation.directory / generation.metadata()["files"][0]["storageKey"]
    path.write_bytes(b"!" + original[1:])
    with pytest.raises(LibraryError):
        generation.read_chunk("drawing-a", sha256=digest, offset=first.next_offset)

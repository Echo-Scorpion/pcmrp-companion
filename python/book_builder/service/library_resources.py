"""Read verified retained drawing resources without importing PDF or cloud clients.

The acquisition worker owns parsing. These protected immutable descriptors only
verify manifest identity, membership and original content bytes.
"""

import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import batched
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object, write_new

from .library_inventory import MAX_ITEMS, LibraryError

MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_GENERATION_BYTES = 1024 * 1024 * 1024
MAX_MANIFEST_BYTES = 64 * 1024 * 1024
CONTENT_CHUNK_BYTES = 8 * 1024 * 1024


@dataclass(frozen=True)
class LibraryResource:
    """A protected host enrollment, not a caller-selected cloud location."""

    resource_id: str
    drive_id: str
    folder_id: str

    def __post_init__(self):
        try:
            parsed = UUID(self.resource_id)
            if not parsed.int or str(parsed) != self.resource_id:
                raise ValueError
            if not isinstance(self.drive_id, str) or not re.fullmatch(r"[A-Za-z0-9_!-]{1,512}", self.drive_id):
                raise ValueError
            if (
                not isinstance(self.folder_id, str)
                or not 1 <= len(self.folder_id) <= 512
                or any(ord(char) < 32 for char in self.folder_id)
            ):
                raise ValueError
        except (ValueError, TypeError, AttributeError) as exc:
            raise LibraryError("Invalid library resource enrollment") from exc


@dataclass(frozen=True)
class LibraryFile:
    item_id: str
    relative_path: str
    byte_length: int
    e_tag: str


@dataclass(frozen=True)
class LibraryContentChunk:
    """Verified original bytes for a bounded transfer, not a local file path."""

    generation_id: str
    item_id: str
    sha256: str
    byte_length: int
    offset: int
    data: bytes
    next_offset: int | None


@dataclass(frozen=True)
class PreparedLibraryGeneration:
    """Host-private identity for a complete candidate, not publication authority."""

    directory: Path
    generation_id: str
    resource: LibraryResource

    def verified_manifest_bytes(self) -> bytes:
        try:
            raw = read_bytes(self.directory / "generation.json", MAX_MANIFEST_BYTES)
        except OSError as exc:
            raise LibraryError("Library generation cannot be verified") from exc
        if hashlib.sha256(raw).hexdigest() != self.generation_id:
            raise LibraryError("Library generation manifest changed")
        return raw

    def metadata(self) -> dict:
        try:
            raw = self.verified_manifest_bytes()
            value = json.loads(raw, object_pairs_hook=unique_object)
            if (
                value["schema"] != "companion-library-generation-1"
                or value["resourceId"] != self.resource.resource_id
                or value["driveId"] != self.resource.drive_id
                or value["folderId"] != self.resource.folder_id
            ):
                raise LibraryError("Library generation differs from enrollment")
            return value
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise LibraryError("Library generation cannot be verified") from exc

    def read_pdf(self, item_id: str) -> bytes:
        """Verify exact retained bytes; missing current content never falls back."""
        return self._read_record(self._record(item_id))

    def _read_selected_pdfs(self, item_ids, manifest_files):
        """Stream only the selected originals, with one pinned manifest for this batch."""
        wanted = dict.fromkeys(item_ids)
        records = {}
        for entry in manifest_files:
            key = entry["itemId"]
            if key in wanted:
                if key in records:
                    raise LibraryError("Drawing identity is ambiguous in the selected generation")
                records[key] = entry
        if records.keys() != wanted.keys():
            raise LibraryError("Drawing is absent from the selected library generation")
        ordered = [records[key] for key in wanted]
        if len(ordered) < 4:
            for record in ordered:
                yield record, self._read_record(record)
            return
        # Keep at most four bounded originals in flight. Retain the exact
        # selection order even when independent disk reads finish out of order.
        with ThreadPoolExecutor(max_workers=4) as reads:
            for group in batched(ordered, 4, strict=False):
                yield from zip(group, reads.map(self._read_record, group), strict=True)

    def _record(self, item_id):
        manifest = self.metadata()
        records = [entry for entry in manifest["files"] if entry["itemId"] == item_id]
        if len(records) != 1:
            raise LibraryError("Drawing is absent from the selected library generation")
        return records[0]

    def read_chunk(self, item_id: str, *, sha256: str, offset: int = 0) -> LibraryContentChunk:
        """Return at most 8 MiB after verifying the entire selected original.

        Fixed aligned chunks fit the existing 17 MiB response ceiling even as
        base64 JSON. No session, mutable cursor or unverified byte cache exists.
        A 64 MiB original needs at most eight full hash checks for one complete
        transfer; future indexing may optimize that without weakening admission.
        The native receiver must verify the final assembled length and digest.
        """
        if type(offset) is not int or not 0 <= offset < MAX_FILE_BYTES or offset % CONTENT_CHUNK_BYTES:
            raise LibraryError("Invalid drawing content offset")
        record = self._record(item_id)
        artifact = record["artifact"]
        if (
            not isinstance(sha256, str)
            or re.fullmatch(r"[a-f0-9]{64}", sha256) is None
            or sha256 != artifact["sha256"]
            or type(artifact["byte_length"]) is not int
            or not offset < artifact["byte_length"] <= MAX_FILE_BYTES
        ):
            raise LibraryError("Drawing content selection differs")
        original = self._read_record(record)
        data = original[offset : offset + CONTENT_CHUNK_BYTES]
        end = offset + len(data)
        return LibraryContentChunk(
            self.generation_id, item_id, sha256, len(original), offset, data, end if end < len(original) else None
        )

    def _read_record(self, record):
        key = record["storageKey"]
        if not isinstance(key, str) or re.fullmatch(r"files/[a-f0-9]{32}\.pdf", key) is None:
            raise LibraryError("Invalid retained drawing identity")
        artifact = record["artifact"]
        try:
            data = read_bytes(self.directory / key, min(MAX_FILE_BYTES, artifact["byte_length"]))
            if len(data) != artifact["byte_length"] or hashlib.sha256(data).hexdigest() != artifact["sha256"]:
                raise LibraryError("Retained drawing bytes changed")
            return data
        except (OSError, ValueError, TypeError, KeyError) as exc:
            raise LibraryError("Retained drawing cannot be verified") from exc

    def verify_content(self) -> tuple[int, int]:
        """Verify one quiescent protected candidate with a single manifest read.

        Every PDF still receives its own bounded byte/hash check. No parsed PDF
        or manifest cache survives this call, and no publication is performed.
        """
        try:
            files = self.metadata()["files"]
            if (
                not isinstance(files, list)
                or len(files) > MAX_ITEMS
                or any(
                    type(entry["artifact"]["byte_length"]) is not int
                    or not 1 <= entry["artifact"]["byte_length"] <= MAX_FILE_BYTES
                    for entry in files
                )
                or sum(entry["artifact"]["byte_length"] for entry in files) > MAX_GENERATION_BYTES
                or len({entry["itemId"] for entry in files}) != len(files)
                or len({entry["storageKey"] for entry in files}) != len(files)
            ):
                raise LibraryError("Library content bounds or identities differ")
            ordinary(self.directory / "files")
            if {path.name for path in self.directory.iterdir()} != {"files", "generation.json"} or {
                "files/" + path.name for path in (self.directory / "files").iterdir()
            } != {entry["storageKey"] for entry in files}:
                raise LibraryError("Library candidate membership differs")
            return len(files), sum(len(self._read_record(entry)) for entry in files)
        except (OSError, ValueError, TypeError, KeyError):
            raise LibraryError("Library retained content cannot be verified") from None

    def copy_to(self, destination: Path) -> "PreparedLibraryGeneration":
        """Create a separate verified copy under a protected exclusive parent.

        Existing or failed destinations are never adopted. This stages original
        bytes only; a publication owner must separately make them selectable.
        """
        ordinary(destination.parent)
        if (
            not destination.is_absolute()
            or destination.is_relative_to(self.directory)
            or self.directory.is_relative_to(destination)
        ):
            raise LibraryError("Library staging paths overlap")
        self.verify_content()
        manifest = self.metadata()
        destination.mkdir()
        (destination / "files").mkdir()
        for record in manifest["files"]:
            write_new(destination / record["storageKey"], self._read_record(record))
        raw = read_bytes(self.directory / "generation.json", MAX_MANIFEST_BYTES)
        if hashlib.sha256(raw).hexdigest() != self.generation_id:
            raise LibraryError("Library staging manifest changed")
        write_new(destination / "generation.json", raw)
        copied = PreparedLibraryGeneration(destination, self.generation_id, self.resource)
        copied.verify_content()
        return copied

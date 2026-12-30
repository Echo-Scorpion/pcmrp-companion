"""Append-only operator observations for one employee's retained document.

The reviewed directory comes from ReportService, never a client path. The
Windows print journal, admission claim, original and generation stay unchanged.
"""

import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field

from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new

from .api_contract import Digest, ServiceContext
from .policy_values import Model
from .report_results import ResultIdentity
from .store import StoreConflict

MAX_GROUPS = 64
MAX_NOTES = 1024
HISTORY_PAGE = 20
PAGE_RANGE = re.compile(r"([1-9][0-9]{0,3})(?:-([1-9][0-9]{0,3}))?")
Index = Annotated[int, Field(ge=1, le=MAX_NOTES)]
Count = Annotated[int, Field(ge=0, le=MAX_NOTES)]


class BinderTarget(Model):
    expected_context: ServiceContext
    kind: Literal["book", "individual", "report"]
    job_id: ResultIdentity
    artifact_id: ResultIdentity
    sha256: Digest
    device_id: UUID
    group_id: UUID


class BinderFinding(Model):
    packet: Annotated[int, Field(ge=1, le=500)]
    checker: Annotated[str, Field(pattern=r"^[A-Z]{1,6}$")]
    finding: Literal["present", "missing", "partial", "unknown"]
    missing_pages: Annotated[str, Field(max_length=160)]
    reprint_reason: Literal["jam", "damage", "missing", "illegible", "additional_copy"] | None

    def verify(self, counts):
        if self.packet > len(counts):
            raise ValueError("No such packet")
        if self.finding != "partial":
            if self.missing_pages:
                raise ValueError("Page ranges apply to partial packets only")
            return
        previous = missing = 0
        total = counts[self.packet - 1]
        for span in self.missing_pages.split(","):
            match = PAGE_RANGE.fullmatch(span)
            if not match:
                raise ValueError("Invalid page range")
            start = int(match[1])
            end = int(match[2] or start)
            if not previous < start <= end <= total:
                raise ValueError("Missing pages must be ordered, distinct and in the original packet")
            previous = end
            missing += end - start + 1
        if missing == total:
            raise ValueError("Record the entire packet as missing")


class BinderEntry(Model):
    revision: Index
    command_id: UUID
    recorded_at: AwareDatetime
    check: BinderFinding


class _SavedCheck(Model):
    version: Literal[1]
    target: BinderTarget
    entry: BinderEntry


class BinderHistory(Model):
    target: BinderTarget
    revision: Count
    checks: Annotated[tuple[BinderEntry, ...], Field(max_length=HISTORY_PAGE)]
    before: Index | None


class BinderLedger:
    def __init__(self, directory: Path, target: BinderTarget, page_counts: tuple[int, ...]):
        if not target.group_id.int or not target.device_id.int or not 1 <= len(page_counts) <= 500:
            raise ValueError("Invalid print group")
        self.root = directory / "binder"
        self.folder = self.root / target.group_id.hex
        self.target = target
        self.counts = page_counts

    def _size(self):
        try:
            ordinary(self.root)
            ordinary(self.folder)
        except FileNotFoundError:
            return 0
        indexes = set()
        for item in self.folder.iterdir():
            if not re.fullmatch(r"[0-9]{4}\.json", item.name) or len(indexes) >= MAX_NOTES:
                raise StoreConflict("Unexpected binder history")
            indexes.add(int(item.stem))
        if indexes != set(range(1, len(indexes) + 1)):
            raise StoreConflict("Incomplete binder history")
        return len(indexes)

    def _entry(self, revision):
        try:
            record = _SavedCheck.model_validate_json(read_bytes(self.folder / f"{revision:04d}.json", 4096))
            record.entry.check.verify(self.counts)
        except (OSError, ValueError) as error:
            raise StoreConflict("Cannot verify saved binder check") from error
        if record.target != self.target or record.entry.revision != revision:
            raise StoreConflict("Binder check belongs to another print group")
        return record.entry

    def read(self, before=None):
        size = self._size()
        if before is not None and not 1 < before <= size:
            raise StoreConflict("Binder history changed")
        end = before - 1 if before else size
        first = max(1, end - HISTORY_PAGE + 1)
        rows = tuple(self._entry(index) for index in range(end, first - 1, -1))
        return BinderHistory(target=self.target, revision=size, checks=rows, before=first if first > 1 else None)

    def _publish(self, revision: int, payload: bytes):
        # Keep interrupted writes outside both the sequence and the group
        # allowance. A crash may leave a private stage, never a partial note.
        work = self.root.parent / f"binder-{uuid4().hex}.pending"
        work.mkdir()
        stage = work / "check.json"
        destination = self.folder / f"{revision:04d}.json"
        try:
            write_new(stage, payload)
            if read_bytes(stage, 4096) != payload:
                raise StoreConflict("Cannot verify staged binder check")
            ordinary(self.folder)
            # Another client can have committed the same next revision during
            # staging. Windows rename is exclusive. POSIX rename can overwrite.
            if os.name == "nt":
                stage.rename(destination)
            else:
                os.link(stage, destination)
        finally:
            stage.unlink(missing_ok=True)
            work.rmdir()

    def record(self, command_id: UUID, expected: int, check: BinderFinding):
        check.verify(self.counts)
        if not command_id.int:
            raise ValueError("A unique operation is required")
        size = self._size()
        # No replay can append another observation. Check the original command
        # and the complete group binding before allocating a new sequence.
        for index in range(size, 0, -1):
            previous = self._entry(index)
            if previous.command_id == command_id:
                if previous.check == check and expected == index - 1:
                    return self.read()
                raise StoreConflict("Binder command changed")
        if expected != size or size >= MAX_NOTES:
            raise StoreConflict("Review the latest binder checks")
        self.root.mkdir(exist_ok=True)
        ordinary(self.root)
        if not size and not self.folder.exists():
            for count, _ in enumerate(self.root.iterdir(), 1):
                if count >= MAX_GROUPS:
                    raise StoreConflict("Binder group limit reached")
            self.folder.mkdir(exist_ok=True)
        entry = BinderEntry(revision=size + 1, command_id=command_id, recorded_at=datetime.now(UTC), check=check)
        saved = _SavedCheck(version=1, target=self.target, entry=entry)
        try:
            self._publish(size + 1, saved.model_dump_json().encode())
        except (OSError, ValueError) as error:
            raise StoreConflict("Binder check could not be confirmed") from error
        if self._entry(size + 1) != entry:
            raise StoreConflict("Binder check could not be confirmed")
        return self.read()

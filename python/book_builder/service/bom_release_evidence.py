"""Host-only seam for authoritative Job releases. The desktop cannot submit release evidence."""

from dataclasses import dataclass
from datetime import date
from typing import Protocol
from uuid import UUID


@dataclass(frozen=True, slots=True)
class ReleasedJob:
    preparation_id: UUID
    result_sha256: str
    job_id: str
    parent_part_number: str
    revision: str
    packet: int
    positions: tuple[int, ...]
    released_on: date
    closed_on: date | None
    reference: str

    def matches(self, prepared, assembly, packet, positions, revision):
        return (
            self.preparation_id == prepared["job_id"]
            and self.result_sha256 == bytes(prepared["result_sha256"]).hex()
            and bool(self.job_id.strip() and self.reference.strip() and revision)
            and self.parent_part_number == assembly
            and self.revision == revision
            and self.packet == packet
            and self.positions == positions
            and (self.closed_on is None or self.closed_on >= self.released_on)
        )


class ReleaseEvidence(Protocol):
    """Return only releases independently verified and visible to this authenticated actor."""

    def __call__(self, db, actor, preparation_id: UUID) -> list[ReleasedJob]: ...

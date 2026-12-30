"""A durable rendering attempt, shared by persistence and process ownership."""

import json
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Protocol
from uuid import UUID


class CleanupEvidence(Protocol):
    def cleanup_verified(self, attempt: "ReportAttempt") -> bool: ...


@dataclass(frozen=True)
class ReportAttempt:
    instance_id: UUID
    report_id: UUID
    attempt_id: UUID
    boot_id: UUID
    capture: dict = field(repr=False)

    def __post_init__(self):
        if not all(
            isinstance(value, UUID) and value.int
            for value in (self.instance_id, self.report_id, self.attempt_id, self.boot_id)
        ) or not isinstance(self.capture, dict):
            raise ValueError("Invalid Report attempt")

    def payload(self) -> bytes:
        return json.dumps(self.capture, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()

    def identity(self) -> dict:
        return {
            "version": 1,
            "instanceId": str(self.instance_id),
            "reportId": str(self.report_id),
            "attemptId": str(self.attempt_id),
            "bootId": str(self.boot_id),
            "captureSha256": sha256(self.payload()).hexdigest(),
        }

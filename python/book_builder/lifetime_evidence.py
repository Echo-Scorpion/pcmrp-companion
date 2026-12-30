"""Exact terminal Job receipts, shared by distinct enrolled host profiles."""

import json
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from .pilot.enrollment_files import read_bytes, read_text, unique_object


@dataclass(frozen=True)
class TerminalCleanup:
    instance_id: UUID
    boot_id: UUID
    receipt_sha256: str


def read_cleanup(runtime: Path, instance: UUID, *, schema: str, exit_field: str, expected: dict) -> TerminalCleanup:
    """Caller first binds the profile and administrator-owned enrollment paths."""
    if not isinstance(instance, UUID) or not instance.int:
        raise ValueError("Invalid service instance")
    boot = read_text(runtime / "boot.id", 32)
    boot_id = UUID(hex=boot)
    if not boot_id.int or boot_id.hex != boot:
        raise ValueError("Invalid recovery boot")
    if read_text(runtime / "supervisor.launch", 32) != boot:
        raise ValueError("Recovery launch claim differs from this boot")
    raw = read_bytes(runtime / "supervisor.json", 4096)
    value = json.loads(raw, object_pairs_hook=unique_object)
    fields = {
        "schema",
        "phase",
        "jobEmpty",
        "forcedStop",
        "bootToken",
        "instanceId",
        exit_field,
        "observedAtUtc",
    }
    fields |= set(expected)
    if (
        not isinstance(value, dict)
        or set(value) != fields
        or value["schema"] != schema
        or any(type(value[key]) is not type(want) or value[key] != want for key, want in expected.items())
        or value["instanceId"] != str(instance)
        or value["bootToken"] != boot
        or value["phase"] not in ("stopped", "startup_failed")
        or value["jobEmpty"] is not True
        or type(value["forcedStop"]) is not bool
        or (
            value[exit_field] is not None
            and (type(value[exit_field]) is not int or not 0 <= value[exit_field] <= 0xFFFFFFFF)
        )
        or not isinstance(value["observedAtUtc"], str)
        or not 1 <= len(value["observedAtUtc"]) <= 64
    ):
        raise ValueError("This service boot has no verified terminal cleanup")
    return TerminalCleanup(instance, boot_id, sha256(raw).hexdigest().upper())

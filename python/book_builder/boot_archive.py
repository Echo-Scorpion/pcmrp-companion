"""Create-once archive transition after profile-specific stopped-boot admission.

This module does not establish SCM state, ACL ownership or process cleanup.
The administrator caller must establish those before invoking either profile.
"""

import json
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

from .pilot.enrollment_files import ordinary, read_bytes
from .pilot.enrollment_files import write_new as _write_new


def runtime_snapshot(runtime: Path, files: set[str], directories: set[str]) -> dict[str, bytes]:
    ordinary(runtime)
    snapshot = {}
    for path in runtime.iterdir():
        ordinary(path)
        if path.name in directories and path.is_dir():
            if path.name == "temp" and any(path.iterdir()):
                raise ValueError("Inspect retained temporary work before a new boot")
        elif path.name in files and path.is_file():
            snapshot[path.name] = read_bytes(path, 16384)
        else:
            raise ValueError("Unexpected service runtime contents")
    return snapshot


def _prior_archives(history: Path, previous: str | None):
    count = 0
    for archive in history.iterdir():
        count += 1
        if count > 10000:
            raise ValueError("Retained boot history requires administrator maintenance")
        ordinary(archive)
        if not archive.is_dir():
            raise ValueError("Unexpected boot history entry")
        if archive.name != "initial":
            identity = UUID(hex=archive.name)
            if not identity.int or identity.hex != archive.name:
                raise ValueError("Unexpected boot history identity")
        complete = archive / "complete.json"
        if not complete.is_file():
            raise FileExistsError("Prior boot preparation is incomplete; inspect retained evidence")
        if read_bytes(complete, 16384) != read_bytes(archive / "preparation.json", 16384):
            raise ValueError("Prior boot completion differs from its preparation")
    if count and previous is None:
        raise ValueError("Existing boot history cannot become an initial enrollment")


def archive_boot(root: Path, runtime: Path, profile: str, snapshot: dict[str, bytes], evidence, metadata: dict) -> dict:
    previous = None
    if snapshot:
        if not {"boot.id", "supervisor.launch", "supervisor.json"}.issubset(snapshot):
            raise ValueError("A prior boot requires its exact terminal cleanup")
        receipt = evidence()
        if sha256(snapshot["supervisor.json"]).hexdigest().upper() != receipt.receipt_sha256:
            raise ValueError("Stopped cleanup evidence changed during preparation")
        previous = receipt.boot_id.hex
    history = root / "admin/boots"
    if not history.exists():
        history.mkdir()
    ordinary(history)
    history = history / profile
    if not history.exists():
        history.mkdir()
    ordinary(history)
    # A crash after removing old runtime records must not bypass the old
    # archive's claim by choosing the separate "initial" path on a retry.
    # Checking all retained transitions also covers older installer attempts.
    _prior_archives(history, previous)
    archive = history / (previous or "initial")
    archive.mkdir()  # Create-new claim; a partial attempt cannot be retried.
    result = {
        **metadata,
        "profile": profile,
        "previousBoot": previous,
        "bootToken": uuid4().hex,
        "files": [
            {"path": name, "bytes": len(value), "sha256": sha256(value).hexdigest().upper()}
            for name, value in sorted(snapshot.items())
        ],
    }
    encoded = json.dumps(result, indent=2).encode("utf-8")
    _write_new(archive / "preparation.json", encoded)
    for name, value in snapshot.items():
        _write_new(archive / name, value)
        if read_bytes(archive / name, 16384) != value:
            raise ValueError("Archived boot evidence differs from its source")
    # Validate every captured file again before removing any source. No tree
    # move: copied archive files inherit administrator-only archive permissions.
    for name, value in snapshot.items():
        if read_bytes(runtime / name, 16384) != value:
            raise ValueError("Stopped runtime changed during boot preparation")
    for name in snapshot:
        (runtime / name).unlink()
    _write_new(runtime / "boot.id", result["bootToken"].encode("ascii"))
    _write_new(archive / "complete.json", encoded)
    return result

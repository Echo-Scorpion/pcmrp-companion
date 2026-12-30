"""Explicit stopped pilot boot rotation; Reports remain retained and unreplayed."""

import os
from pathlib import Path
from uuid import UUID

from book_builder.boot_archive import archive_boot, runtime_snapshot

from .enrollment_files import read_text
from .service_evidence import read_terminal_cleanup

_APP_FILES = {
    "boot.id",
    "supervisor.launch",
    "supervisor.json",
    "supervisor.json.next",
    "ready.json",
    "ready.json.next",
    "audience.txt",
    "audience.txt.next",
    "stop.request",
    "deadline.txt",
}


def prepare_boot(root: Path, profile: str) -> dict:
    if profile not in ("app", "database"):
        raise ValueError("Unknown pilot service profile")
    identity = read_text(root / "admin/cluster.id", 36)
    instance = UUID(identity)
    if not instance.int or str(instance) != identity:
        raise ValueError("Invalid enrolled instance")
    directory = "backend" if profile == "app" else "database"
    if read_text(root / directory / "instance.id", 36) != identity:
        raise ValueError("Service instance differs from enrollment")
    runtime = root / ("runtime" if profile == "app" else "database-runtime")
    if profile == "database" and os.path.lexists(root / "database/data/postmaster.pid"):
        raise ValueError("Retained database PID evidence requires explicit recovery")
    permitted_files = (
        _APP_FILES if profile == "app" else _APP_FILES - {"audience.txt", "audience.txt.next", "deadline.txt"}
    )
    permitted_directories = {"reports", "temp"} if profile == "app" else {"temp"}
    snapshot = runtime_snapshot(runtime, permitted_files, permitted_directories)
    return archive_boot(
        root,
        runtime,
        profile,
        snapshot,
        lambda: read_terminal_cleanup(root, instance, profile),
        {"schema": "pilot-boot-prepared-1", "synthetic": True, "instanceId": str(instance)},
    )

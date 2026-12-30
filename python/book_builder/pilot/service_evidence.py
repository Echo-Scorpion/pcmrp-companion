"""Pilot authority wrapper for exact shared native lifetime evidence."""

from pathlib import Path
from uuid import UUID

from book_builder.lifetime_evidence import TerminalCleanup, read_cleanup

from .enrollment_files import read_text


def read_terminal_cleanup(root: Path, instance: UUID, profile: str) -> TerminalCleanup:
    if not isinstance(instance, UUID) or not instance.int:
        raise ValueError("Invalid service instance")
    if profile not in ("app", "database"):
        raise ValueError("Unknown stopped service profile")
    directory = "backend" if profile == "app" else "database"
    runtime = root / ("runtime" if profile == "app" else "database-runtime")
    schema = "pilot-supervisor-1" if profile == "app" else "pilot-database-supervisor-1"
    exit_field = "workerExitCode" if profile == "app" else "startExitCode"
    for name in ("admin/cluster.id", directory + "/instance.id"):
        if read_text(root / name, 36) != str(instance):
            raise ValueError("Recovery instance differs from enrollment")
    return read_cleanup(runtime, instance, schema=schema, exit_field=exit_field, expected={"synthetic": True})

"""Companion stopped-boot authority and retained history, never SCM control."""

import os
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.boot_archive import archive_boot, runtime_snapshot
from book_builder.lifetime_evidence import read_cleanup
from book_builder.pilot.enrollment_files import read_bytes, read_text

from .host_configuration import read_library_configuration
from .host_library import read_library_worker_configuration
from .runtime_documents import read_report_configuration

_FILES = {
    "boot.id",
    "supervisor.launch",
    "supervisor.json",
    "supervisor.json.next",
    "ready.json",
    "ready.json.next",
    "stop.request",
}


def _uuid(path):
    text = read_text(path, 36)
    identity = UUID(text)
    if not identity.int or str(identity) != text:
        raise ValueError("Invalid Companion enrollment identity")
    return identity


def _identities(root, profile):
    if profile not in ("app", "database"):
        raise ValueError("Unknown Companion service profile")
    admin = "service.id" if profile == "app" else "cluster.id"
    directory = "backend" if profile == "app" else "database"
    instance = _uuid(root / "admin" / admin)
    if _uuid(root / directory / "instance.id") != instance:
        raise ValueError("Companion service differs from administrator enrollment")
    source = None
    if profile == "app":
        source = _uuid(root / "admin/source-instance.id")
        if _uuid(root / "backend/source-instance.id") != source:
            raise ValueError("Companion source differs from administrator enrollment")
    return instance, source


def read_terminal_cleanup(root: Path, profile: str):
    """Validate exact receipts only; the host must separately verify stopped SCM state."""
    instance, source = _identities(root, profile)
    return read_cleanup(
        root / ("runtime" if profile == "app" else "database-runtime"),
        instance,
        schema="companion-supervisor-1" if profile == "app" else "companion-database-supervisor-1",
        exit_field="workerExitCode" if profile == "app" else "startExitCode",
        expected={"sourceInstanceId": str(source)} if profile == "app" else {},
    )


def prepare_boot(root: Path, profile: str) -> dict:
    """Archive a verified stopped lifetime before claiming a fresh boot.

    An administrator must first verify fixed service identity, stopped/disabled
    SCM state and protected paths. Partial attempts remain blocked for explicit
    inspection. This function does not start, initialize, repair or migrate.
    """
    instance, source = _identities(root, profile)
    runtime = root / ("runtime" if profile == "app" else "database-runtime")
    if profile == "database" and os.path.lexists(root / "database/data/postmaster.pid"):
        raise ValueError("Retained database PID evidence requires explicit recovery")
    files = (
        _FILES
        | {
            "audience.txt",
            "audience.txt.next",
            "source-refresh.json",
            "source-refresh.json.next",
            "source-refresh-halted.json",
        }
        if profile == "app"
        else _FILES
    )
    directories = {"temp", "views"} if profile == "app" else {"temp"}
    library = None
    reports = None
    if profile == "app":
        library = read_library_worker_configuration(root, read_library_configuration(root, instance))
        if library is not None:
            directories.add("library")
        elif os.path.lexists(runtime / "library"):
            raise ValueError("Unenrolled library workspace requires inspection")
        reports = read_report_configuration(root, instance)
        if reports is not None:
            directories.add("documents")
            if reports.checklist is not None:
                directories.add("book-render")
        elif os.path.lexists(runtime / "documents"):
            raise ValueError("Unenrolled Report workspace requires inspection")
        if (reports is None or reports.checklist is None) and os.path.lexists(runtime / "book-render"):
            raise ValueError("Unenrolled Book checklist workspace requires inspection")
    snapshot = runtime_snapshot(runtime, files, directories)
    if profile == "app" and not snapshot and (runtime / "views").exists() and any((runtime / "views").iterdir()):
        raise ValueError("Retained views require prior lifetime evidence")
    metadata = {"schema": "companion-boot-prepared-1", "instanceId": str(instance)}
    if source:
        metadata["sourceInstanceId"] = str(source)
    if reports is not None:
        if not snapshot and any(reports.workspace.iterdir()):
            raise ValueError("Retained Report work requires prior lifetime evidence")
        metadata["documentConfigurationSha256"] = sha256(
            read_bytes(root / "backend/document-worker.json", 4096)
        ).hexdigest()
        if reports.checklist is not None:
            if not snapshot and any(Path(reports.checklist.workspace).iterdir()):
                raise ValueError("Retained Book render work requires prior lifetime evidence")
            metadata["bookChecklistConfigurationSha256"] = sha256(
                read_bytes(root / "backend/book-checklist.json", 4096)
            ).hexdigest()
    if library is not None:
        if not snapshot and (
            any((runtime / "library/attempts").iterdir())
            or any((runtime / "library/commands").iterdir())
            or any((runtime / "library" / name).exists() for name in ("pending.json", "halted.json"))
        ):
            raise ValueError("Retained library work requires prior lifetime evidence")
        metadata["libraryConfigurationSha256"] = library.configuration_sha256
    return archive_boot(
        root,
        runtime,
        profile,
        snapshot,
        lambda: read_terminal_cleanup(root, profile),
        metadata,
    )

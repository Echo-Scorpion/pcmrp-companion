"""Explicit Report runtime enrollment and one non-restarting coordinator thread."""

import os
import threading
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import ordinary, read_bytes

from .book_templates import approved_manifest
from .document_execution import CLEANUP_SECONDS
from .document_protocol import BookChecklistInputs
from .report_service import ReportService

START_SECONDS = 15
STOP_SECONDS = CLEANUP_SECONDS + 5


@dataclass(frozen=True)
class ReportRuntimeConfig:
    instance_id: UUID
    host: Path
    executable: Path
    workspace: Path
    checklist: BookChecklistInputs | None = None

    def __post_init__(self):
        if not isinstance(self.instance_id, UUID) or not self.instance_id.int:
            raise ValueError("Explicit Report runtime enrollment required")
        for path in (self.host, self.executable, self.workspace):
            if not isinstance(path, Path) or not path.is_absolute():
                raise ValueError("Absolute protected Report payload required")
            ordinary(path)
        if not self.workspace.is_dir() or any(
            not path.is_file() or path.stat().st_nlink != 1 for path in (self.host, self.executable)
        ):
            raise ValueError("Invalid Report runtime payload")


def read_report_configuration(root, instance_id):
    """Absent enrollment disables Reports; present invalid enrollment fails closed.

    Fixed payload/workspace paths and the versioned native profile are host
    decisions. This protected file cannot introduce executable arguments,
    alternate databases, source directories, actor authority or worker budgets.
    """
    path = root / "backend/document-worker.json"
    if not os.path.lexists(path):
        return None
    value = read_object(read_bytes(path, 4096))
    if (
        set(value) != {"schema", "instance_id"}
        or value["schema"] != "companion-document-worker-1"
        or value["instance_id"] != str(instance_id)
    ):
        raise ValueError("Report runtime enrollment differs from this service")
    return ReportRuntimeConfig(
        instance_id,
        root / "document-host/Pcmrp.DocumentWorkerHost.exe",
        root / "document-worker/DocumentWorker.exe",
        root / "runtime/documents",
        read_book_checklist_configuration(root, instance_id),
    )


def read_book_checklist_configuration(root: Path, instance_id: UUID):
    path = root / "backend/book-checklist.json"
    if not os.path.lexists(path):
        return None
    value = read_object(read_bytes(path, 4096))
    if (
        set(value) != {"schema", "instance_id", "renderer_sha256"}
        or value["schema"] != "companion-book-checklist-1"
        or value["instance_id"] != str(instance_id)
    ):
        raise ValueError("Book checklist enrollment differs from this service")
    resources = root / "book-checklists"
    workspace = root / "runtime/book-render"
    for directory in (resources / "templates", workspace):
        ordinary(directory)
        if not directory.is_dir():
            raise ValueError("Book checklist enrollment directory is unavailable")
    if len(str(workspace / ("x" * 32) / "profile").encode("utf-16-le")) // 2 > 120:
        raise ValueError("Book checklist workspace cannot meet the renderer profile path limit")
    approved_manifest(resources / "manifest.json")
    admission = resources / "renderer-admission.json"
    if sha256(read_bytes(admission, 2 * 1024 * 1024)).hexdigest() != value["renderer_sha256"]:
        raise ValueError("Book checklist renderer enrollment changed")
    return BookChecklistInputs(
        templates=str(resources / "templates"),
        template_manifest=str(resources / "manifest.json"),
        admission=str(admission),
        admission_sha256=value["renderer_sha256"],
        workspace=str(workspace),
    )


class HostReports:
    def __init__(self, service: ReportService, stop_request: Path):
        if (
            not isinstance(service, ReportService)
            or not isinstance(stop_request, Path)
            or not stop_request.is_absolute()
        ):
            raise ValueError("Explicit enrolled Report service required")
        self.service = service
        self._stop_request = stop_request
        self._stop = threading.Event()
        self._ready = threading.Event()
        self._done = threading.Event()
        self._thread = threading.Thread(target=self._run, name="report-coordinator", daemon=True)
        self._started = False
        self._prewarm = None
        self._failed = False

    def _run(self):
        try:
            with self.service.worker():
                self._ready.set()  # Exclusive SQL ownership precedes readiness.
                while not self._stop.is_set() and not self._stop_request.exists():
                    if not self.service.step():
                        # Optional native startup belongs on this coordinator, never
                        # on the listener. Give already-queued work the first turn.
                        if self._prewarm is not None and not self._stop.is_set() and not self._stop_request.exists():
                            prewarm, self._prewarm = self._prewarm, None
                            prewarm()
                        self.service.wait_for_admission()
        except BaseException:
            # The runtime withdraws readiness; no automatic restart, native
            # relaunch, exception text or credential-bearing diagnostic.
            self._failed = True
        finally:
            self._done.set()
            self._ready.set()

    def start(self, *, prewarm: Callable[[], None] | None = None):
        if self._started or self._stop.is_set():
            raise RuntimeError("Report runtime already started or closed")
        self._prewarm = prewarm
        self._thread.start()
        self._started = True
        if not self._ready.wait(START_SECONDS):
            raise RuntimeError("Report coordinator startup incomplete")
        if not self._stop_request.exists():
            self.check_running()

    def check_running(self):
        if not self._started or self._done.is_set():
            raise RuntimeError("Report coordinator unavailable")

    def close(self):
        self._stop.set()
        try:
            # Signals native pipe loss before joining a potentially busy step.
            self.service.close()
        finally:
            if self._started:
                self._thread.join(STOP_SECONDS)
                if self._thread.is_alive():
                    raise RuntimeError("Report coordinator cleanup incomplete")
        if self._failed:
            raise RuntimeError("Report coordinator failed")

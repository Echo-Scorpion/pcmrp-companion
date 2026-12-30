"""Protected operator requests for the service-owned drawing acquisition child.

Requests never arrive through HTTP. Publication and credential permissions remain
with the maintained host owner. Uncertain intent/results halt this acquisition
loop without withdrawing the last-good Inventory or drawing reads.
"""

import asyncio
import hashlib
import json
import logging
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object, write_new

from .library_acquisition import LibraryAcquisition
from .library_request import FIELDS, read_library_request
from .library_resources import LibraryError, LibraryResource


def _encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


@dataclass(frozen=True)
class LibraryAcquisitionConfig:
    root: Path
    instance_id: UUID
    resource: LibraryResource
    configuration_sha256: str
    template: bytes = field(repr=False)

    def request(self, attempt_id):
        value = json.loads(self.template, object_pairs_hook=unique_object)
        value.update(schema="companion-library-request-1", attempt_id=attempt_id)
        raw = _encoded(value)
        request, resource = read_library_request(raw)
        if request["instance_id"] != str(self.instance_id) or resource != self.resource:
            raise LibraryError("Library worker configuration differs from enrollment")
        return raw


def read_library_worker_configuration(root, publications):
    path = root / "backend/library-worker.json"
    if not os.path.lexists(path):
        return None
    if publications is None or publications.root != root / "library":
        raise LibraryError("Library acquisition requires the same enrolled read resource")
    raw = read_bytes(path, 8192)
    value = json.loads(raw, object_pairs_hook=unique_object)
    if (
        not isinstance(value, dict)
        or set(value) != FIELDS - {"attempt_id"}
        or value["schema"] != "companion-library-worker-1"
    ):
        raise LibraryError("Invalid library worker enrollment")
    config = LibraryAcquisitionConfig(
        root, publications.instance_id, publications.resource, hashlib.sha256(raw).hexdigest(), _encoded(value)
    )
    # Validate the complete immutable template without accessing a key or cloud.
    config.request("1" * 32)
    for directory in (root / "runtime/library", root / "runtime/library/attempts", root / "runtime/library/commands"):
        ordinary(directory)
        if not directory.is_dir():
            raise LibraryError("Missing protected library acquisition directory")
    # These are persistent acquisition evidence, not files belonging to one
    # application boot. Preserve opaque halt/pending fences without adopting
    # them as completed work; the acquisition loop refuses their presence.
    for path in (root / "runtime/library").iterdir():
        ordinary(path)
        if path.name in {"attempts", "commands"} and path.is_dir():
            continue
        if path.name not in {"pending.json", "halted.json"} or not path.is_file():
            raise LibraryError("Unexpected library acquisition workspace member")
        if path.stat().st_nlink != 1 or path.stat().st_size > 8192:
            raise LibraryError("Invalid retained library acquisition fence")
    for executable in (root / "library-host/Pcmrp.LibraryWorkerHost.exe", root / "library-worker/LibraryWorker.exe"):
        ordinary(executable)
        if not executable.is_file() or executable.stat().st_nlink != 1:
            raise LibraryError("Invalid library acquisition executable")
    return config


class HostLibraryAcquisition:
    def __init__(self, config: LibraryAcquisitionConfig, boot_id: UUID):
        if not isinstance(config, LibraryAcquisitionConfig) or not isinstance(boot_id, UUID) or not boot_id.int:
            raise LibraryError("Explicit library host ownership required")
        self._config = config
        self._identity = {
            "instance_id": str(config.instance_id),
            "resource_id": config.resource.resource_id,
            "boot_id": str(boot_id),
            "worker_configuration_sha256": config.configuration_sha256,
        }
        self._work = config.root / "runtime/library"
        self._request = config.root / "backend/library-acquisition.json"
        self._pending = self._work / "pending.json"
        self._halted = self._work / "halted.json"
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._handled = None
        self._owner = LibraryAcquisition(
            config.root / "library-host/Pcmrp.LibraryWorkerHost.exe",
            config.root / "library-worker/LibraryWorker.exe",
            self._work / "attempts",
            instance_id=config.instance_id,
            resource=config.resource,
        )

    def stop(self):
        self._stop.set()

    def verify_stopped(self):
        self._owner.verify_stopped()

    def poll(self):
        if not self._lock.acquire(blocking=False):
            raise LibraryError("Library host request is already active")
        try:
            if self._stop.is_set():
                return
            if os.path.lexists(self._pending) or os.path.lexists(self._halted):
                raise LibraryError("Unresolved library host evidence requires inspection")
            if not os.path.lexists(self._request):
                return
            raw = read_bytes(self._request, 8192)
            digest = hashlib.sha256(raw).hexdigest()
            if digest == self._handled:
                return
            command = json.loads(raw, object_pairs_hook=unique_object)
            if (
                not isinstance(command, dict)
                or set(command) != {"schema", "attempt_id", *self._identity}
                or command["schema"] != "companion-library-command-1"
                or any(command[key] != expected for key, expected in self._identity.items())
            ):
                raise LibraryError("Library command differs from this boot and enrollment")
            request = self._config.request(command["attempt_id"])
            identity = {**self._identity, "attempt_id": command["attempt_id"], "request_sha256": digest}
            result_path = self._work / "commands" / (command["attempt_id"] + ".json")
            if os.path.lexists(result_path):
                raise LibraryError("Library command result already exists; do not replay")
            write_new(self._pending, _encoded({"schema": "companion-library-command-pending-1", **identity}))
            receipt = self._owner.execute(request, self._stop)
            normal = (
                receipt["worker_started"]
                and receipt["exit_code"] == 0
                and not any(receipt[key] for key in ("forced_stop", "deadline_expired", "cancelled"))
            )
            write_new(
                result_path,
                _encoded(
                    {
                        "schema": "companion-library-command-result-1",
                        **identity,
                        "job_empty": True,
                        "normal_exit": normal,
                        "exit_code": receipt["exit_code"],
                        "published": False,
                    }
                ),
            )
            # A failed unlink remains a visible fence; never automatically repair
            # a crash between successful cleanup/result and intent retirement.
            self._pending.unlink()
            self._handled = digest
        finally:
            self._lock.release()

    async def run(self, stop: asyncio.Event):
        try:
            while not stop.is_set() and not self._stop.is_set():
                await asyncio.to_thread(self.poll)
                try:
                    await asyncio.wait_for(stop.wait(), 1)
                except TimeoutError:
                    pass
        except Exception:
            logging.getLogger("sidecar").error("Library acquisition halted; retained evidence requires inspection")
            try:
                write_new(self._halted, _encoded({"schema": "companion-library-halted-1", **self._identity}))
            except (OSError, ValueError):
                logging.getLogger("sidecar").error("Library acquisition halt marker could not be saved")

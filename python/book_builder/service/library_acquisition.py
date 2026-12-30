"""One host-owned acquisition child, preserving every attempt and its evidence.

The caller supplies protected package/workspace paths, owns the application
lifetime and operation admission, and runs execute off its request loop. This
owner inherits that process identity; it never impersonates or publishes files.
"""

import hashlib
import json
import subprocess
import threading
import time
from itertools import islice
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, unique_object, write_new

from .library_request import read_library_request
from .library_resources import LibraryError, LibraryResource

CLEANUP_SECONDS = 8
MAX_ATTEMPTS = 8


class LibraryAcquisition:
    def __init__(self, host: Path, executable: Path, workspace: Path, *, instance_id: UUID, resource: LibraryResource):
        if not isinstance(instance_id, UUID) or not instance_id.int or not isinstance(resource, LibraryResource):
            raise LibraryError("Explicit library acquisition enrollment required")
        for path in (host, executable):
            ordinary(path)
            if not path.is_file() or path.stat().st_nlink != 1:
                raise LibraryError("Invalid library acquisition payload")
        ordinary(workspace)
        if not workspace.is_dir():
            raise LibraryError("Missing protected library workspace")
        self._host, self._executable, self._workspace = host, executable, workspace
        self._instance, self._resource = instance_id, resource
        self._lock = threading.Lock()
        self._unverified = False

    def verify_stopped(self):
        """After joining the borrower, refuse to claim uncertain cleanup."""
        if not self._lock.acquire(blocking=False):
            raise LibraryError("Library acquisition cleanup is still active")
        try:
            if self._unverified:
                raise LibraryError("Library acquisition cleanup remains unconfirmed")
        finally:
            self._lock.release()

    def execute(self, raw: bytes, stop: threading.Event):
        """Start a new attempt once; return only a verified terminal Job receipt.

        A normal native exit is not candidate admission. The publisher must
        independently verify all completion evidence and original content.
        Unknown cleanup latches this owner's capacity until host inspection.
        """
        value, resource = read_library_request(raw)
        if value["instance_id"] != str(self._instance) or resource != self._resource:
            raise LibraryError("Library acquisition differs from enrollment")
        if not self._lock.acquire(blocking=False):
            raise LibraryError("Library acquisition capacity occupied")
        try:
            if self._unverified:
                raise LibraryError("Library acquisition cleanup requires inspection")
            if stop.is_set():
                raise LibraryError("Library acquisition was stopped before launch")
            if sum(1 for _ in islice(self._workspace.iterdir(), MAX_ATTEMPTS)) >= MAX_ATTEMPTS:
                raise LibraryError("Library attempt history is full; retained evidence is preserved")
            self._history()
            root = self._workspace / value["attempt_id"]
            try:
                root.mkdir()  # Create-only: no resume, adoption, retry or cleanup.
            except OSError:
                raise LibraryError("Library attempt already exists or cannot be created") from None
            ordinary(root)
            digest = hashlib.sha256(raw).hexdigest()
            write_new(root / "request.json", raw)
            write_new(
                root / "owner-started.json",
                json.dumps({"schema": "companion-library-owner-1", "configuration_sha256": digest}).encode(),
            )
            return self._execute(root, digest, value["deadline_seconds"], stop)
        finally:
            self._lock.release()

    def _history(self):
        """A new owner cannot forget an unresolved launch from an earlier boot."""
        try:
            for root in self._workspace.iterdir():
                raw = read_bytes(root / "request.json", 8192)
                request, resource = read_library_request(raw)
                if (
                    request["attempt_id"] != root.name
                    or request["instance_id"] != str(self._instance)
                    or resource != self._resource
                ):
                    raise ValueError
                process = read_bytes(root / "process.json", 8192)
                completed = json.loads(read_bytes(root / "owner-finished.json", 8192), object_pairs_hook=unique_object)
                if completed != {
                    "schema": "companion-library-owner-finished-1",
                    "configuration_sha256": hashlib.sha256(raw).hexdigest(),
                    "process_sha256": hashlib.sha256(process).hexdigest(),
                }:
                    raise ValueError
        except (ValueError, OSError, KeyError, TypeError):
            raise LibraryError("Prior library acquisition requires inspection before another launch") from None

    def _execute(self, root, digest, seconds, stop):
        # Latch before CreateProcess: a failed/blocked launch is never evidence
        # that a native Job was empty. Even caller cancellation keeps this lease.
        self._unverified = True
        process = None
        try:
            arguments = subprocess.list2cmdline(["--root", str(root), "--configuration-sha256", digest])
            process = subprocess.Popen(
                [str(self._host), str(self._executable), arguments, str(root), digest],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            deadline = time.monotonic() + seconds + CLEANUP_SECONDS
            while process.poll() is None and not stop.wait(0.01) and time.monotonic() < deadline:
                pass
            self._stop(process)
            process_record = read_bytes(root / "process.json", 8192)
            receipt = json.loads(process_record, object_pairs_hook=unique_object)
            expected = {
                "schema": "companion-library-process-1",
                "attempt_id": root.name,
                "configuration_sha256": digest,
                "deadline_seconds": seconds,
                "maximum_memory_bytes": 2147483648,
            }
            if (
                not isinstance(receipt, dict)
                or set(receipt)
                != set(expected)
                | {"worker_started", "job_empty", "forced_stop", "exit_code", "deadline_expired", "cancelled"}
                or any(type(receipt[key]) is not type(item) or receipt[key] != item for key, item in expected.items())
                or receipt["job_empty"] is not True
                or any(
                    type(receipt[key]) is not bool
                    for key in ("worker_started", "forced_stop", "deadline_expired", "cancelled")
                )
                or (
                    type(receipt["exit_code"]) is not int
                    if receipt["worker_started"]
                    else receipt["exit_code"] is not None
                )
                or process.returncode not in (0, 75)
            ):
                raise LibraryError("Library acquisition terminal evidence differs")
            normal = (
                receipt["worker_started"]
                and receipt["exit_code"] == 0
                and not any(receipt[key] for key in ("forced_stop", "deadline_expired", "cancelled"))
            )
            if (process.returncode == 0) != normal:
                raise LibraryError("Library acquisition exit differs from its receipt")
            write_new(
                root / "owner-finished.json",
                json.dumps(
                    {
                        "schema": "companion-library-owner-finished-1",
                        "configuration_sha256": digest,
                        "process_sha256": hashlib.sha256(process_record).hexdigest(),
                    }
                ).encode(),
            )
            self._unverified = False
            return receipt
        except Exception:
            raise LibraryError("Library acquisition did not confirm cleanup; inspect retained evidence") from None
        finally:
            if process is not None:
                try:
                    self._stop(process)
                except Exception:
                    self._unverified = True
                    raise LibraryError("Library acquisition cleanup remains unconfirmed") from None

    @staticmethod
    def _stop(process):
        if process.stdin and not process.stdin.closed:
            process.stdin.close()  # Loss of the parent pipe cancels the native Job owner.
        try:
            process.wait(timeout=CLEANUP_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()  # Exact created helper handle; kill-on-close owns descendants.
            process.wait(timeout=2)

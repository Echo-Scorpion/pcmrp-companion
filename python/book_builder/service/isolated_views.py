"""Owned Windows calculation processes; the request process retains authority.

One private directory and Job per immutable view. Cache eviction requests
asynchronous cleanup; the host drains Inventory and then closes this owner to
verify every Job. No PID search, shell command or generic worker dispatch.
"""

import hashlib
import json
import os
import subprocess
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from uuid import uuid4

from book_builder.document_preparation import REPORT_SELECTION_ERRORS, ReportSelectionError
from book_builder.pilot.enrollment_files import ordinary, read_bytes
from book_builder.production_catalog import PartNotFound
from pcmrp.snapshot import SnapshotManager

from .directory_changes import directory_changes
from .inventory_view import ViewUnavailable
from .view_protocol import MAX_CONFIGURATION, MAX_REQUEST, MAX_RESPONSE, ViewMessages, write_message

START_SECONDS = 25
REQUEST_SECONDS = 5
CLEANUP_SECONDS = 8

# Only actor-independent projections from the admitted, immutable view.
# Documents, report preparation, policy and employee state are never shared.
PAGE_OPERATIONS = frozenset(
    {
        "query",
        "detail",
        "assemblies",
        "sales_orders",
        "report_components",
        "work_order_components",
        "filter_values",
        "where_used",
        "buyer_report",
    }
)
PAGE_BYTES = 4 * 1024 * 1024
PAGE_COUNT = 128


class _Process:
    def __init__(self, factory, directory, identity, policy_sha256):
        self.directory = directory
        self.identity = identity
        self.policy_sha256 = policy_sha256
        self._pages = OrderedDict()
        self._pages_lock = threading.Lock()
        self._page_bytes = 0
        self.messages = ViewMessages(directory)
        self.stop = threading.Event()
        self.done = threading.Event()
        self.verified = False
        self.started = False
        self._factory = factory
        self._thread = threading.Thread(target=self._own, name="inventory-view-owner", daemon=True)

    def start(self):
        self._thread.start()
        self.started = True

    def _own(self):
        process = None
        try:
            # A stalled CreateProcess stays on this bounded-capacity owner
            # thread. If it returns after cancellation, its pipe is closed
            # immediately; the child has no database/publication authority.
            process = subprocess.Popen(
                [
                    str(self._factory.host),
                    str(self._factory.executable),
                    self._factory.arguments,
                    str(self.directory),
                    self.identity["configuration_sha256"],
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            while process.poll() is None and not self.stop.wait(0.05):
                pass
            if process.poll() is None:
                self.messages.write("stop.request", self.identity, 4096)
            process.stdin.close()
            try:
                process.wait(timeout=CLEANUP_SECONDS)
            except subprocess.TimeoutExpired:
                # Exact created helper handle. Its Job is kill-on-close; absent
                # terminal evidence still retains capacity as unverified.
                process.kill()
                process.wait(timeout=2)
            receipt = self.messages.read("process.json", 4096)
            self.verified = (
                set(receipt)
                == {"attempt", "configuration_sha256", "workerStarted", "jobEmpty", "forcedStop", "exitCode"}
                and all(receipt[key] == value for key, value in self.identity.items())
                and receipt["jobEmpty"] is True
                and type(receipt["forcedStop"]) is bool
                and type(receipt["workerStarted"]) is bool
                and (type(receipt["exitCode"]) is int if receipt["workerStarted"] else receipt["exitCode"] is None)
                and process.returncode == 0
            )
        except Exception:
            # Keep the lease occupied without a valid cleanup receipt. Never
            # log native exception strings, data paths or captured policy.
            if process is not None:
                if process.stdin and not process.stdin.closed:
                    process.stdin.close()
                if process.poll() is None:
                    try:
                        process.wait(timeout=CLEANUP_SECONDS)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=2)
        finally:
            self.done.set()
            if self.verified:
                self._factory.released(self)

    def wait_message(self, name, limit, deadline):
        path = self.directory / name
        while time.monotonic() < deadline:
            if self.stop.is_set() or self.done.is_set():
                raise ViewUnavailable("Inventory view stopped")
            if path.exists():
                value = self.messages.read(name, limit)
                if any(value.get(key) != expected for key, expected in self.identity.items()):
                    raise ViewUnavailable("Inventory view identity differs")
                return value
            # A dead worker or drain still interrupts a missing publication.
            self._changed(max(1, min(50, int(1000 * (deadline - time.monotonic())))))
        raise ViewUnavailable("Inventory view deadline exceeded")

    def reconfigure(self, values):
        """The startup receipt stays pinned. Verify each exclusive policy handoff separately."""
        digest = values.digest
        self._request("reconfigure", {"previous": self.policy_sha256, "next": digest}, policy=values)
        self.policy_sha256 = digest
        with self._pages_lock:
            self._pages.clear()
            self._page_bytes = 0

    @staticmethod
    def _page_key(operation, params):
        return json.dumps([operation, params], separators=(",", ":"), sort_keys=True).encode()

    def cached_page(self, operation, params):
        """The caller holds a lease on this selection, but need not own the IPC lane."""
        if operation not in PAGE_OPERATIONS or self.stop.is_set() or self.done.is_set():
            return None
        return self._copy_page(operation, self._page_key(operation, params))

    def _copy_page(self, operation, key):
        with self._pages_lock:
            cached = self._pages.get(key)
            if cached is None:
                return None
            self._pages.move_to_end(key)
        page = json.loads(cached)
        freshness = page["freshness"]
        freshness["is_stale"] = SnapshotManager.source_is_stale(freshness["last_load"])
        if operation == "detail":
            page["result"]["freshness"] = freshness.copy()
        return page

    def read(self, operation, params):
        if self.stop.is_set() or self.done.is_set():
            raise ViewUnavailable("Inventory view stopped")
        if operation not in PAGE_OPERATIONS:
            return self._request(operation, params)
        key = self._page_key(operation, params)
        page = self._copy_page(operation, key)
        if page is not None:
            return page

        page = self._request(operation, params)
        encoded = json.dumps(page, separators=(",", ":"), allow_nan=False).encode()
        size = len(key) + len(encoded)
        if size <= PAGE_BYTES // 4:
            with self._pages_lock:
                while len(self._pages) >= PAGE_COUNT or self._page_bytes + size > PAGE_BYTES:
                    old_key, old = self._pages.popitem(last=False)
                    self._page_bytes -= len(old_key) + len(old)
                self._pages[key] = encoded
                self._page_bytes += size
        return page

    def _request(self, operation, params, *, policy=None):
        request_id = uuid4().hex
        budget = REQUEST_SECONDS if policy is None else START_SECONDS
        deadline = time.monotonic() + budget
        watchdog = threading.Timer(budget, self.stop.set)
        watchdog.daemon = True
        watchdog.start()
        try:
            if self.stop.is_set() or self.done.is_set():
                raise ViewUnavailable("Inventory view stopped")
            if policy is not None:
                self.messages.write_policy(policy)
            self.messages.write(
                "request.json",
                {"id": request_id, "operation": operation, "params": params},
                MAX_REQUEST,
            )
            response = self.wait_message("response.json", MAX_RESPONSE, deadline)
            if (
                set(response) != {"attempt", "configuration_sha256", "policy_sha256", "id", "value", "error"}
                or response["id"] != request_id
                or response["policy_sha256"] != (self.policy_sha256 if policy is None else params["next"])
            ):
                raise ViewUnavailable("Inventory view response differs")
            (self.directory / "response.json").unlink()
            if policy is not None:
                if response["error"] is not None or response["value"] is not True:
                    raise ViewUnavailable("Inventory policy handoff failed")
                return None
            if response["error"] == "not_found" and response["value"] is None:
                raise PartNotFound("Part not found in the selected source")
            if (
                operation == "prepare_report"
                and response["value"] is None
                and response["error"] in {"report_selection:" + code for code in REPORT_SELECTION_ERRORS}
            ):
                raise ReportSelectionError(response["error"].split(":", 1)[1])
            if (
                response["error"] is not None
                or not isinstance(response["value"], dict)
                or set(response["value"]) != {"freshness", "result"}
            ):
                raise ViewUnavailable("Inventory view response is invalid")
            return response["value"]
        except (PartNotFound, ReportSelectionError):
            raise
        except Exception as error:
            self.stop.set()
            raise ViewUnavailable("Inventory view request failed") from error
        finally:
            watchdog.cancel()


class IsolatedInventoryViews:
    """Host-owned factory: two cached views, one preparation and bounded retirees."""

    def __init__(self, host: Path, executable: Path, workspace: Path, *, source_entry: Path | None = None):
        if os.name != "nt":
            raise ValueError("Windows Inventory process ownership required")
        for path in (host, executable, workspace, *((source_entry,) if source_entry else ())):
            ordinary(path)
        if not host.is_file() or not executable.is_file() or not workspace.is_dir():
            raise ValueError("Missing Inventory process enrollment")
        self.host, self.executable, self.workspace = host, executable, workspace
        self.arguments = subprocess.list2cmdline(["-I", str(source_entry)]) if source_entry else ""
        self._slots = threading.BoundedSemaphore(7)  # Four borrowed retirees + two current + one preparing.
        self._lock = threading.Lock()
        self._owners = set()
        self._closed = False

    def released(self, owner):
        with self._lock:
            self._owners.discard(owner)
        self._slots.release()

    @contextmanager
    def open(self, generation, values, business_date):
        with self._lock:
            if self._closed or not self._slots.acquire(blocking=False):
                raise ViewUnavailable("Inventory worker capacity unavailable")
        owner = None
        try:
            directory = self.workspace / uuid4().hex
            ordinary(self.workspace)
            directory.mkdir()
            configuration = {
                "schema": "inventory-view-2",
                "attempt": directory.name,
                "generation": asdict(generation) | {"directory": str(generation.directory)},
                "policy": values.model_dump(mode="json"),
                "policy_sha256": values.digest,
                "business_date": business_date.isoformat(),
            }
            write_message(directory / "view.json", configuration, MAX_CONFIGURATION)
            identity = {
                "attempt": directory.name,
                "configuration_sha256": hashlib.sha256(
                    read_bytes(directory / "view.json", MAX_CONFIGURATION)
                ).hexdigest(),
            }
            owner = _Process(self, directory, identity, configuration["policy_sha256"])
            with owner.messages.exchange("request.json"), directory_changes(directory) as owner._changed:
                with self._lock:
                    if self._closed:
                        raise ViewUnavailable("Inventory workers are draining")
                    self._owners.add(owner)
                    owner.start()
                ready = owner.wait_message("ready.json", 4096, time.monotonic() + START_SECONDS)
                if set(ready) != {"attempt", "configuration_sha256", "ready"} or ready["ready"] is not True:
                    raise ViewUnavailable("Inventory worker did not become ready")
                yield owner
        except (OSError, ValueError) as error:
            raise ViewUnavailable("Inventory worker could not be opened") from error
        finally:
            if owner is not None and owner.started:
                owner.stop.set()
            else:
                with self._lock:
                    self._owners.discard(owner)
                self._slots.release()

    def close(self):
        """Call after draining Inventory; verify every pending/current owned Job."""
        with self._lock:
            self._closed = True
            owners = tuple(self._owners)
        for owner in owners:
            owner.stop.set()
        deadline = time.monotonic() + CLEANUP_SECONDS + 2
        for owner in owners:
            owner.done.wait(max(0, deadline - time.monotonic()))
        if any(not owner.done.is_set() or not owner.verified for owner in owners):
            raise ViewUnavailable("Inventory worker cleanup is unverified")

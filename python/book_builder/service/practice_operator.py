"""Private stdio authority for the signed interactive Windows practice workstation."""

import base64
import csv
import hashlib
import json
import os
import secrets
import subprocess
import sys
import threading
import time
from contextlib import ExitStack, closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from book_builder.bridge_assertions import valid_sid
from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import read_text, unique_object
from pcmrp.supplier_terms import read_supplier_parts

from .admission import CONTRACT, ISSUER, ServiceRequest
from .api import InventoryOperations
from .bom_direct_transport import PracticeWriter, local_path
from .host_configuration import read_database_configuration, read_library_configuration
from .http import InventoryBackend
from .library_resources import MAX_FILE_BYTES
from .practice_documents import document_owner, enrolled_execution, stop_requested
from .practice_lots import PracticeLotReader
from .practice_source import ensure_practice_database, practice_port, refresh_practice, retry_after_failure
from .purchase_delivery import needs_purchase_refresh

LIMIT = 2 * 1024 * 1024


def current_sid():
    # whoami is the Windows token-information tool. Its child inherits this
    # process's primary token, and neither a username nor a SID is a request input.
    exe = local_path(Path(os.environ["SystemRoot"]) / "System32/whoami.exe")
    output = subprocess.run(
        [str(exe), "/user", "/fo", "csv", "/nh"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=True,
        timeout=5,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ).stdout
    rows = list(csv.reader(output.decode("oem", "replace").splitlines()))
    if len(rows) != 1 or len(rows[0]) != 2:
        raise ValueError("Missing Windows token identity")
    sid = rows[0][1]
    if not valid_sid(sid):
        raise ValueError("No interactive Windows identity")
    return sid


def service_request(params):
    fields = {"method", "path", "body", "contentType", "contract", "cursor", "commandId"}
    if not isinstance(params, dict) or params.keys() != fields or any(type(p) is not str for p in params.values()):
        raise ValueError("Invalid practice request")
    request = ServiceRequest(
        params["method"],
        params["path"],
        params["body"].encode("utf8"),
        params["contentType"],
        params["contract"],
        params["cursor"],
        params["commandId"],
    )
    request.validate()
    return request


class SourceRefresh:
    """Coalesce overlapping releases and always take another look after the last one."""

    def __init__(self, database, sid, root):
        self._run = lambda: refresh_practice(database, sid, root)
        self._pending = threading.Event()
        self._closed = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True, name="PracticeSource")
        self._thread.start()

    def request(self):
        self._pending.set()

    def close(self):
        self._closed.set()
        self._pending.set()
        self._thread.join(timeout=3)

    def _loop(self):
        failures = 0
        while not self._closed.is_set():
            self._pending.wait(retry_after_failure(failures))
            self._pending.clear()
            if self._closed.is_set():
                return
            try:
                self._run()
                failures = 0
            except Exception:
                # Keep the last good generation. A verified write wakes us immediately.
                failures += 1


class _DocumentStopped(RuntimeError):
    """A terminal loss of the enrolled coordinator, never a retryable RPC error."""


class PracticeSession:
    documents = None

    def __init__(self):
        root = local_path(
            Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough"
        )
        backend = local_path(root / "backend")
        sid = current_sid()
        if sid != read_text(local_path(backend / "operator.sid", file=True), 200):
            raise ValueError("Windows identity is not enrolled for this practice company")
        local_path(backend / "backend.json", file=True)
        database, enrolled_port = read_database_configuration(backend)
        with ExitStack() as resources:
            execution = enrolled_execution(root, database, enrolled_port, resources, sid)
            # Confirm the exact identity and database again after the signed
            # preview has acquired its read-only enrollment handles.
            if execution is not None and (
                sid != read_text(backend / "operator.sid", 200)
                or read_database_configuration(backend) != (database, enrolled_port)
            ):
                raise ValueError("Practice enrollment changed during document verification")
            if execution is None:
                ensure_practice_database(root, database)
            else:
                ensure_practice_database(root, database, allow_start=False)
            self.database = resources.enter_context(database.pooled())
            self.sid = sid
            self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            libraries = read_library_configuration(root, database.instance_id)
            # The document coordinator borrows Inventory's Book planner. Drain it
            # before closing Inventory, even when startup only partially succeeds.
            inventory = resources.enter_context(ExitStack())
            if execution is not None:
                self._document_root = root
                self.documents = document_owner(
                    root,
                    database,
                    execution,
                    libraries,
                    lambda query: self.operations.inventory.book_plan(query),
                    resources,
                )
                resources.callback(self.documents.close)
            self.operations = InventoryOperations(
                self.key.public_key(),
                self.database,
                generations=local_path(root / "generations"),
                source_instance=database.source_instance,
                source_check_file=backend / "last-source-check.json",
                bom_writer=PracticeWriter(backend, database.instance_id, database.source_instance),
                library_publications=libraries,
                **(
                    {
                        "reports": self.documents.service,
                        "practice_lots": PracticeLotReader(
                            root.parents[3], database.instance_id, database.source_instance, sid
                        ),
                    }
                    if self.documents is not None
                    else {}
                ),
            )
            inventory.callback(self.operations.close)
            if self.documents is not None:
                self.documents.start()
                self.check_running()
            port = practice_port(Path(os.environ["LOCALAPPDATA"]))
            self.backend = InventoryBackend(self.operations, f"127.0.0.1:{port}")
            resources.callback(self.backend.close)
            self.refresh = SourceRefresh(database, sid, root)
            resources.callback(self.refresh.close)
            self.company = local_path(root.parent / "UTEM-Practice")
            self.supplier_files = ()
            self.supplier_parts = {}
            self.supplier_capture = None
            self.streams = {}
            self.refresh.request()
            self.resources = resources.pop_all()

    def close(self):
        self.resources.close()

    def check_running(self):
        if self.documents is not None:
            try:
                self.documents.check_running()
                if stop_requested(self._document_root):
                    raise RuntimeError("Stop requested")
            except (RuntimeError, OSError) as error:
                raise _DocumentStopped("Practice document coordinator offline") from error

    def _assertion(self, request):
        now = int(time.time())
        return jwt.encode(
            {
                "iss": ISSUER,
                "aud": self.operations.admission.audience,
                "sub": self.sid,
                "jti": secrets.token_hex(16),
                "iat": now,
                "nbf": now,
                "exp": now + 10,
                **request.bindings(),
            },
            self.key,
            algorithm="RS256",
            headers={"kid": "service-rsa-1", "typ": "pcmrp-service+jwt"},
        )

    def http(self, request):
        if self.documents is not None and (
            request.path == "/books/print-claim"
            or (request.path == "/books/generate" and read_object(request.body).get("delivery_mode") != "pdf")
        ):
            raise ValueError("Printing is unavailable in the detached practice rehearsal")
        if request.path == "/events":
            raise ValueError("Events require a practice stream")
        try:
            status, answer = self.operations.execute(self._assertion(request), request)
        except Exception as exc:
            status, error = self.backend.failure(exc) or (503, "unavailable")
            answer = {"error": error}
        if (
            status == 200
            and request.path == "/engineering/bom/command"
            and answer.get("result", {}).get("status") == "verified"
        ) or (request.path == "/purchase-orders/command" and needs_purchase_refresh(status, answer)):
            self.refresh.request()
        encoded, _ = self.backend.encode(answer)
        return {
            "status": status,
            "headers": {"Content-Type": "application/json"},
            "bodyBase64": base64.b64encode(encoded).decode("ascii"),
        }

    def stream(self, method, params):
        if method == "service.stream.open":
            req = service_request(params)
            if req.path != "/events" or req.method != "GET":
                raise ValueError("Invalid practice stream")
            now = time.monotonic()
            self.streams = {k: v for k, v in self.streams.items() if v["deadline"] > now}
            if len(self.streams) >= 8:
                raise ValueError("Practice stream capacity reached")
            actor = self.operations.admission.admit(self._assertion(req), req)
            self.operations.events.authorize(actor)
            key = str(uuid4())
            self.streams[key] = {
                "actor": actor,
                "cursor": int(req.cursor) if req.cursor else None,
                "deadline": now + 50,
                "remaining": b"",
            }
            return {"streamId": key}
        if not isinstance(params, dict) or params.keys() != {"streamId"} or not isinstance(params["streamId"], str):
            raise ValueError("Invalid practice stream")
        key = params["streamId"]
        if method == "service.stream.close":
            self.streams.pop(key, None)
            return None
        if method != "service.stream.read":
            raise ValueError("Unknown practice operation")
        state = self.streams.get(key)
        if not state or state["deadline"] <= time.monotonic():
            self.streams.pop(key, None)
            return {"bodyBase64": "", "done": True}
        self.operations.events.authorize(state["actor"])
        if not state["remaining"]:
            batch = self.operations.event_batch(state["actor"], after=state["cursor"])
            data = "".join(
                f"id: {cursor}\nevent: {kind}\ndata: {model.model_dump_json()}\n\n"
                for kind, model, cursor in self.backend.event_frames(batch)
            )
            state["remaining"] = (data or ": heartbeat\n\n").encode()
            state["cursor"] = int(batch.next_cursor)
        chunk, state["remaining"] = state["remaining"][:8192], state["remaining"][8192:]
        return {"done": False, "bodyBase64": base64.b64encode(chunk).decode("ascii")}

    def drawing(self, params):
        """Read the exact retained PDF through authorized and generation-bound service chunks."""
        fields = {"context", "resource_id", "generation_id", "item_id", "sha256", "byte_length"}
        if (
            not isinstance(params, dict)
            or set(params) != fields
            or params["context"] != {"instance_id": str(self.database.instance_id), "actor_sid": self.sid}
        ):
            raise ValueError("The drawing belongs to another practice session")
        expected = params["byte_length"]
        if type(expected) is not int or not 1 <= expected <= MAX_FILE_BYTES:
            raise ValueError("Unsupported drawing size")
        keys = ("resource_id", "generation_id", "item_id", "sha256")
        data = bytearray()
        while len(data) < expected:
            body = json.dumps({**{k: params[k] for k in keys}, "offset": len(data)}).encode()
            req = ServiceRequest("POST", "/library/content", body, "application/json", CONTRACT, "", "")
            status, result = self.operations.execute(self._assertion(req), req)
            if (
                status != 200
                or result.get("context") != params["context"]
                or result["byte_length"] != expected
                or result["offset"] != len(data)
                or any(result[k] != params[k] for k in keys)
            ):
                raise ValueError("The original drawing changed")
            chunk = base64.b64decode(result["data_base64"], validate=True)
            if not chunk or len(data) + len(chunk) > expected:
                raise ValueError("Invalid practice drawing chunk")
            data.extend(chunk)
            if result["next_offset"] != (len(data) if len(data) < expected else None):
                raise ValueError("Incomplete practice drawing")
        if hashlib.sha256(data).hexdigest() != params["sha256"] or not data.startswith(b"%PDF-"):
            raise ValueError("Practice drawing verification failed")
        return {"data": base64.b64encode(data).decode("ascii"), "saved": False}

    def suppliers(self, params):
        if not isinstance(params, dict) or params.keys() != {"partno", "context", "role"}:
            raise ValueError("Invalid practice supplier request")
        number = params["partno"]
        if not isinstance(number, str) or not 0 < len(number) <= 256 or number != number.strip().upper():
            raise ValueError("Invalid practice part number")
        query = {"column_filters": {"partno": {"type": "set", "values": [number]}}, "limit": 1}
        req = ServiceRequest(
            "POST", "/inventory/query", json.dumps(query).encode(), "application/json", CONTRACT, "", ""
        )
        status, answer = self.operations.execute(self._assertion(req), req)
        if status != 200 or answer["context"] != params["context"] or answer["role"] != params["role"]:
            raise ValueError("Supplier lookup access changed")
        if not any(row["partno"] == number for row in answer["result"]["items"]):
            return None
        files = []
        for table in ("PARTMAST", "PARTVEND", "ADDRBOOK"):
            for suffix in (".DBF", ".FPT"):
                path = self.company / (table + suffix)
                if suffix == ".FPT" and not path.exists():
                    continue
                stat = local_path(path, file=True).stat()
                files.append((stat.st_ino, stat.st_size, stat.st_mtime_ns))
        if tuple(files) != self.supplier_files:
            self.supplier_parts = read_supplier_parts(self.company)
            self.supplier_files = tuple(files)
            self.supplier_capture = datetime.now(UTC).isoformat(timespec="seconds")
        terms = self.supplier_parts.get(
            number,
            dict(
                status="no_match",
                stock_unit=None,
                purchase_unit=None,
                stock_per_purchase_unit=None,
                pack_size_stock=None,
                options=[],
            ),
        )
        return {**terms, "partno": number, "captured_at": self.supplier_capture, "stale": False}

    def call(self, method, params):
        self.check_running()
        if method == "runtime.context" and params == {}:
            return {"mode": "practice", "enrolled": True, "instanceId": str(self.database.instance_id)}
        if method == "service.http":
            return self.http(service_request(params))
        if method == "service.purchasing.suppliers":
            return self.suppliers(params)
        if method == "service.drawing.preview":
            return self.drawing(params)
        if method == "service.drawing.status":
            return {"available": False}
        return self.stream(method, params)


def _requests(session):
    stream = sys.stdin.buffer
    if session.documents is None:
        while line := stream.readline(LIMIT + 1):
            yield line
        return

    # The signed launcher supplies a private Windows pipe. Do not block in
    # readline while the coordinator exits, even with an unfinished message.
    import _winapi
    import msvcrt

    descriptor = stream.fileno()
    handle = msvcrt.get_osfhandle(descriptor)
    pending = bytearray()
    while True:
        session.check_running()
        try:
            available = _winapi.PeekNamedPipe(handle)[0]
            if not available:
                time.sleep(0.02)
                continue
            chunk = os.read(descriptor, min(available, 65536, LIMIT + 1 - len(pending)))
        except BrokenPipeError:
            chunk = b""
        if not chunk:
            if pending:
                yield bytes(pending)
            return
        start = len(pending)
        pending.extend(chunk)
        while (end := pending.find(b"\n", start)) >= 0:
            yield bytes(pending[: end + 1])
            del pending[: end + 1]
            start = 0
        if len(pending) >= LIMIT:
            yield bytes(pending)
            return


def _reply(session, line):
    try:
        msg = json.loads(line, object_pairs_hook=unique_object)
        if not isinstance(msg, dict) or msg.keys() != {"method", "params"} or type(msg["method"]) is not str:
            raise ValueError("Invalid practice message")
        return {"result": session.call(msg["method"], msg["params"])}
    except _DocumentStopped:
        raise
    except Exception:
        return {"error": "Practice operation unavailable. Check the local practice company and reopen Companion."}


def main():
    if os.name != "nt" or len(sys.argv) != 1:
        return 2
    try:
        with closing(PracticeSession()) as session:
            for line in _requests(session):
                if len(line) > LIMIT or not line.endswith(b"\n"):
                    return 2
                reply = _reply(session, line)
                session.check_running()
                sys.stdout.buffer.write(json.dumps(reply, separators=(",", ":"), allow_nan=False).encode() + b"\n")
                sys.stdout.buffer.flush()
    except Exception:
        # Startup, pipe and shutdown failures are terminal. Never write
        # diagnostics or a retryable response after losing the coordinator.
        return 1
    return 0

"""Bounded coordinator ownership of one typed native Report attempt."""

import os
import subprocess
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path

from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new

from .document_protocol import (
    MAX_COMPLETION,
    MAX_CONFIGURATION,
    BookChecklistInputs,
    DocumentWork,
    IndividualOrigin,
    encode_work,
)
from .document_standby import DocumentStandby
from .report_results import confirmed_book_preparation, validate_result
from .report_work import (
    CAPTURED_ORIGIN_COMMANDS,
    ERRORS,
    MAX_PDF_BYTES,
    OPERATION_ERRORS,
    CalculateReportTable,
    GenerateBook,
    GenerateIndividual,
    GenerateReport,
    PrepareBook,
    PrepareIndividual,
    PrepareReport,
    ReportAttempt,
)

CLEANUP_SECONDS = 10
REPORT_COMMANDS = (CalculateReportTable, PrepareReport, GenerateReport)


class DocumentExecutionError(RuntimeError):
    def __init__(self, reason, *, no_launch=False):
        if reason not in ERRORS or type(no_launch) is not bool or (no_launch and reason != "worker_lost"):
            raise ValueError("Invalid document failure")
        self.reason = reason
        self.no_launch = no_launch
        super().__init__(reason)


def _identity(attempt, digest):
    return {
        "instance_id": attempt.instance_id.hex,
        "job_id": attempt.job_id.hex,
        "operation": attempt.operation,
        "attempt_id": attempt.attempt_id.hex,
        "boot_id": attempt.boot_id.hex,
        "configuration_sha256": digest,
    }


def _receipt(root, attempt, digest):
    value = read_object(read_bytes(root / "process.json", 8192))
    expected = _identity(attempt, digest) | {
        "schema": "companion-document-process-2",
        "deadline_seconds": 120,
        "deadline_utc": attempt.deadline.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        "maximum_memory_bytes": 2147483648,
    }
    flags = {
        "worker_started",
        "worker_resumed",
        "job_empty",
        "forced_stop",
        "exit_code",
        "deadline_expired",
        "cancelled",
    }
    if (
        set(value) != set(expected) | flags
        or any(value[key] != expected[key] for key in expected)
        or any(type(value[key]) is not bool for key in flags - {"exit_code"})
        or value["job_empty"] is not True
        or type(value["deadline_seconds"]) is not int
        or type(value["maximum_memory_bytes"]) is not int
        or (type(value["exit_code"]) is not int if value["worker_started"] else value["exit_code"] is not None)
        or (value["worker_resumed"] and not value["worker_started"])
        or (value["forced_stop"] and not value["worker_started"])
    ):
        raise ValueError("Document cleanup receipt differs")
    return value


def _completion_payload(raw, attempt, digest):
    import json

    value = read_object(raw)
    expected = _identity(attempt, digest) | {"schema": "companion-report-completed-2"}
    if set(value) != set(expected) | {"result"} or any(value[key] != expected[key] for key in expected):
        raise ValueError("Document completion identity differs")
    return json.dumps(value["result"], separators=(",", ":"), allow_nan=False).encode()


@dataclass(frozen=True, eq=False, repr=False)
class _DecodedBook:
    raw: bytes
    attempt: ReportAttempt
    configuration_digest: str
    result: dict
    capture: dict

    @classmethod
    def decode(cls, raw, attempt, digest):
        payload = _completion_payload(raw, attempt, digest)
        result, _, capture = confirmed_book_preparation(payload, attempt.job_id, attempt.command)
        return cls(raw, attempt, digest, result, capture)


def _completed(root, attempt, digest, *, retained_preparation=None, decoded_book=None):
    from book_builder.retained_bytes import matches_bytes

    raw = read_bytes(root / "completed.json", MAX_COMPLETION)
    if isinstance(attempt.command, PrepareBook):
        from .book_documents import verify_book_resources

        if (
            decoded_book is None
            or decoded_book.attempt != attempt
            or decoded_book.configuration_digest != digest
            or decoded_book.raw != raw
        ):
            decoded_book = _DecodedBook.decode(raw, attempt, digest)
        verify_book_resources(decoded_book.capture, root, allow_checklists=True)
        return decoded_book.result
    payload = _completion_payload(raw, attempt, digest)
    result = validate_result(payload, attempt.job_id, attempt.command, retained_preparation=retained_preparation)
    if isinstance(attempt.command, PrepareIndividual):
        from .individual_results import verify_individual_resources

        verify_individual_resources(result, root)
    if attempt.operation == "generate":
        if isinstance(attempt.command, GenerateBook):
            originals = result["originals"]
        elif isinstance(attempt.command, GenerateIndividual):
            originals = (result, *result["packets"])
        else:
            originals = (result,)
        for original in originals:
            target = root / original["relative_path"]
            ordinary(target.parent)
            ordinary(target)
            if not target.is_relative_to(root) or not 1 <= target.stat().st_size <= MAX_PDF_BYTES:
                raise ValueError("Document original exceeds its bound")
            # PDF/page parsing stays inside the bounded native Job. The host
            # verifies only the bounded original bytes against its receipt.
            if not matches_bytes(read_bytes(target, MAX_PDF_BYTES), original["artifact"]):
                raise ValueError("Document original differs from its receipt")
    return result


class _Process:
    def __init__(self, factory, attempt, generation, policy, revision, retained, library, origin, book_plan=None):
        self.factory, self.attempt = factory, attempt
        self.generation, self.policy, self.revision = generation, policy, revision
        self.retained = retained
        self.library = library
        self.book_plan = book_plan
        self.origin = origin
        self.stop, self.done = threading.Event(), threading.Event()
        self.verified = False
        self.prepared = None
        self.error = "cleanup_unverified"
        self.thread = threading.Thread(target=self._own, name="document-attempt-owner", daemon=True)

    def _own(self):
        process = None
        standby = None
        try:
            root = self.factory.directory(self.attempt, create=True)
            configuration = encode_work(
                self.attempt,
                self.generation,
                self.policy,
                policy_revision=self.revision,
                retained_preparation=self.retained,
                library=self.library,
                book_plan=self.book_plan,
                origin=self.origin,
                checklist=self.factory.checklist
                if isinstance(self.attempt.command, (PrepareBook, GenerateBook))
                else None,
            )
            digest = sha256(configuration).hexdigest()
            write_new(root / "request.json", configuration)
            standby = self.factory.take_standby()
            if standby and (
                (isinstance(self.attempt.command, PrepareBook) and standby.ready())
                or (
                    isinstance(self.attempt.command, REPORT_COMMANDS)
                    and standby.ready_for_report(self.attempt.deadline, self.stop)
                )
            ):
                process = standby.process
                standby.dispatch(self.attempt, digest)
            else:
                if standby:
                    standby.close()
                    standby = None
                process = self.factory.launch_cold(root, digest)
            # Decode this attempt's bounded JSON while Windows is closing the worker.
            # Finalization still requires its exit proof, exact file bytes, and all originals.
            completed_path = root / "completed.json"
            can_decode = isinstance(self.attempt.command, PrepareBook)
            decoded_book = None
            while process.poll() is None and not self.stop.wait(0.01):
                if can_decode and completed_path.is_file():
                    can_decode = False
                    try:
                        raw = read_bytes(completed_path, MAX_COMPLETION)
                        decoded_book = _DecodedBook.decode(raw, self.attempt, digest)
                    except Exception:
                        pass  # A partial or invalid write is checked afresh after verified exit.
            process.stdin.close()
            try:
                process.wait(timeout=CLEANUP_SECONDS)
            except subprocess.TimeoutExpired:
                process.kill()  # Exact helper handle; never discovery by PID or name.
                process.wait(timeout=5)
            proof = _receipt(root, self.attempt, digest)
            if process.returncode not in (0, 75):
                raise ValueError("Document helper did not terminate normally")
            self.verified = True
            if proof["deadline_expired"]:
                self.error = "deadline_exceeded"
            elif proof["cancelled"]:
                self.error = "worker_lost"
            elif (
                process.returncode == 0
                and proof["worker_started"]
                and proof["worker_resumed"]
                and not proof["forced_stop"]
                and proof["exit_code"] == 0
            ):
                try:
                    inputs = (
                        {"retained_preparation": self.retained}
                        if isinstance(self.attempt.command, CAPTURED_ORIGIN_COMMANDS)
                        else {}
                    )
                    self.prepared = _completed(root, self.attempt, digest, decoded_book=decoded_book, **inputs)
                    self.error = None
                except Exception:
                    self.error = "invalid_result"
            else:
                self.error = {
                    "table": "table_failed",
                    "prepare": "preparation_failed",
                    "generate": "generation_failed",
                }[self.attempt.operation]
                try:
                    failure = read_object(read_bytes(root / "failed.json", 8192))
                    expected = _identity(self.attempt, digest) | {"schema": "companion-report-failed-2"}
                    if (
                        set(failure) == set(expected) | {"error"}
                        and all(failure[key] == expected[key] for key in expected)
                        and failure["error"] in OPERATION_ERRORS[self.attempt.operation] - {"cleanup_unverified"}
                    ):
                        self.error = failure["error"]
                except Exception:
                    pass
        except Exception:
            self.error = "cleanup_unverified"
        finally:
            try:
                if process is not None:
                    if process.stdin and not process.stdin.closed:
                        process.stdin.close()
                    if process.poll() is None:
                        try:
                            process.wait(timeout=CLEANUP_SECONDS)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait(timeout=5)
            except Exception:
                self.verified = False
                self.error = "cleanup_unverified"
            finally:
                try:
                    if standby is not None:
                        standby.close()
                finally:
                    try:
                        self.factory.finished(self)
                    finally:
                        self.done.set()


class DocumentExecution:
    def __init__(
        self,
        host: Path,
        executable: Path,
        workspace: Path,
        *,
        source_entry: Path | None = None,
        checklist: BookChecklistInputs | None = None,
    ):
        if os.name != "nt":
            raise ValueError("Windows document ownership required")
        for path in (host, executable, workspace, *((source_entry,) if source_entry else ())):
            ordinary(path)
        if not host.is_file() or not executable.is_file() or not workspace.is_dir():
            raise ValueError("Missing document process enrollment")
        self.host, self.executable, self.workspace, self.source_entry = host, executable, workspace, source_entry
        self.checklist = checklist
        self._lock = threading.Lock()
        # Startup and taking the single idle slot must serialize with each
        # other, but never hold the receipt/active-attempt lock during Popen.
        self._standby_lock = threading.Lock()
        self._owner = None
        self._closed = False
        self._prewarm_documents = False
        self._standby = None

    def enable_document_standby(self):
        with self._lock:
            self._prewarm_documents = True
        self._start_standby()

    def _start_standby(self):
        with self._standby_lock:
            with self._lock:
                if not self._prewarm_documents or self._closed or self._owner is not None or self._standby is not None:
                    return
            try:
                self._standby = DocumentStandby(self.host, self.executable, self.workspace, self.source_entry)
            except (OSError, ValueError):
                pass  # The normal on-demand worker can still run every operation.

    def take_standby(self):
        with self._standby_lock:
            standby, self._standby = self._standby, None
            return standby

    def launch_cold(self, root, digest):
        args = [str(self.source_entry)] if self.source_entry else []
        args.extend(("--root", str(root), "--configuration-sha256", digest))
        return subprocess.Popen(
            [str(self.host), str(self.executable), subprocess.list2cmdline(args), str(root), digest],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    def directory(self, attempt, *, create=False):
        if not isinstance(attempt, ReportAttempt):
            raise ValueError("A durable document attempt is required")
        parent = self.workspace / attempt.instance_id.hex
        if create:
            ordinary(self.workspace)
            parent.mkdir(exist_ok=True)
        ordinary(parent)
        root = parent / attempt.attempt_id.hex
        if create:
            root.mkdir()  # Never reuse an existing attempt directory.
        ordinary(root)
        return root

    def execute(
        self,
        attempt,
        generation,
        policy,
        *,
        policy_revision,
        retained_preparation=None,
        library=None,
        preparation_attempt=None,
        book_plan=None,
    ):
        with self._lock:
            if self._closed:
                raise DocumentExecutionError("worker_lost", no_launch=True)
            if self._owner is not None:
                raise DocumentExecutionError("cleanup_unverified")
            try:
                origin = None
                if isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
                    expected = PrepareBook if isinstance(attempt.command, GenerateBook) else PrepareIndividual
                    if (
                        not isinstance(preparation_attempt, ReportAttempt)
                        or not isinstance(preparation_attempt.command, expected)
                        or preparation_attempt.instance_id != attempt.instance_id
                        or preparation_attempt.job_id != attempt.command.preparation_id
                    ):
                        raise ValueError("Individual generation requires its completed preparation attempt")
                    origin = IndividualOrigin(
                        directory=str(self.directory(preparation_attempt)),
                        instance_id=preparation_attempt.instance_id.hex,
                        job_id=preparation_attempt.job_id.hex,
                        attempt_id=preparation_attempt.attempt_id.hex,
                    )
                elif preparation_attempt is not None:
                    raise ValueError("Unexpected Individual preparation attempt")
            except (OSError, ValueError) as error:
                raise DocumentExecutionError("worker_lost", no_launch=True) from error
            owner = _Process(
                self, attempt, generation, policy, policy_revision, retained_preparation, library, origin, book_plan
            )
            self._owner = owner
            try:
                owner.thread.start()
            except BaseException:
                self._owner = None
                raise
        remaining = max(0, (attempt.deadline - datetime.now(UTC)).total_seconds())
        try:
            if not owner.done.wait(remaining + CLEANUP_SECONDS):
                raise DocumentExecutionError("cleanup_unverified")
            if not owner.verified:
                raise DocumentExecutionError("cleanup_unverified")
            if owner.error is not None:
                raise DocumentExecutionError(owner.error)
            return owner.prepared
        finally:
            owner.stop.set()

    def finished(self, owner):
        with self._lock:
            # Failed receipt verification retains capacity even after the
            # Python thread stops. Elapsed time cannot make cleanup certain.
            if self._owner is not owner or not owner.verified:
                return
            self._owner = None
            owner.done.set()
        self._start_standby()

    def cleanup_verified(self, attempt):
        with self._lock:
            if self._owner is not None:
                return False
        try:
            root = self.directory(attempt)
            payload = read_bytes(root / "request.json", MAX_CONFIGURATION)
            digest = sha256(payload).hexdigest()
            work = DocumentWork.model_validate_json(payload)
            if work.attempt() != attempt:
                return False
            _receipt(root, attempt, digest)
            return True
        except Exception:
            return False

    def close(self):
        with self._lock:
            self._closed = True
            owner = self._owner
            if owner is not None:
                owner.stop.set()
        # A spawn already in progress must finish and surrender its handle.
        # Never wait for it under the active-attempt lock.
        standby = self.take_standby()
        if standby:
            standby.close()
        if owner is not None:
            if not owner.done.wait(CLEANUP_SECONDS + 5) or not owner.verified:
                raise DocumentExecutionError("cleanup_unverified")

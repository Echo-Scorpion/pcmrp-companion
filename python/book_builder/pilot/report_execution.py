"""Bounded Windows child rendering; publication stays with the database owner."""

import json
import os
import subprocess
import threading
import time
from hashlib import sha256
from pathlib import Path

from .report import RenderedReport
from .report_attempt import ReportAttempt

SUPERVISION_SECONDS = 28


class ReportExecutionError(RuntimeError):
    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


def _read(path: Path, limit: int) -> bytes:
    if path.is_symlink() or not path.is_file() or not 1 <= path.stat().st_size <= limit:
        raise ValueError("Invalid owned Report output")
    with path.open("rb") as stream:
        value = stream.read(limit + 1)
    if len(value) > limit:
        raise ValueError("Report output exceeds bound")
    return value


class ReportExecution:
    def __init__(self, host: Path, executable: Path, workspace: Path, *, source: bool = False):
        if os.name != "nt":
            raise ValueError("Windows Report process ownership required")
        self._host = host.resolve(strict=True)
        self._executable = executable.resolve(strict=True)
        self._workspace = workspace.resolve(strict=True)
        self._arguments = "-m book_builder.pilot.report_worker" if source else ""
        self._slot = threading.Lock()

    def render(self, attempt: ReportAttempt) -> RenderedReport:
        if not isinstance(attempt, ReportAttempt):
            raise ValueError("A durable Report attempt is required")
        # Windows CreateProcess can itself stall. The coordinator must remain
        # bounded before Popen returns a handle. A late launch receives EOF and
        # cannot publish; its slot remains occupied until owned cleanup ends.
        if not self._slot.acquire(blocking=False):
            raise ReportExecutionError("cleanup_unverified")
        done, abandoned = threading.Event(), threading.Event()
        result = []

        def execute():
            try:
                result.append(self._render_owned(attempt, abandoned))
            except BaseException as error:
                result.append(error)
            finally:
                self._slot.release()
                done.set()

        thread = threading.Thread(target=execute, name="pilot-report-owner", daemon=True)
        try:
            thread.start()
        except BaseException:
            self._slot.release()
            raise
        try:
            if not done.wait(SUPERVISION_SECONDS):
                raise ReportExecutionError("cleanup_unverified")
            outcome = result[0]
            if isinstance(outcome, BaseException):
                if isinstance(outcome, ReportExecutionError):
                    raise outcome
                raise ReportExecutionError("cleanup_unverified") from outcome
            return outcome
        finally:
            abandoned.set()

    def _directory(self, attempt: ReportAttempt, *, create: bool = False) -> Path:
        parent = self._workspace / str(attempt.instance_id)
        directory = parent / str(attempt.attempt_id)
        if create:
            parent.mkdir(exist_ok=True)
        if parent.is_symlink() or parent.is_junction() or parent.resolve(strict=True) != parent:
            raise ValueError("Report workspace changed")
        if create:
            directory.mkdir()  # Never reuse an attempt, including a partial launch.
        if directory.is_symlink() or directory.is_junction() or directory.resolve(strict=True) != directory:
            raise ValueError("Report attempt workspace changed")
        return directory

    def _receipt(self, attempt: ReportAttempt) -> dict:
        receipt = json.loads(_read(self._directory(attempt) / "process.json", 4096))
        if (
            not isinstance(receipt, dict)
            or set(receipt) != {"identity", "outcome", "jobEmpty", "forcedStop", "exitCode"}
            or receipt["identity"] != attempt.identity()
            or receipt["jobEmpty"] is not True
            or type(receipt["forcedStop"]) is not bool
            or receipt["outcome"] not in ("exited", "deadline_exceeded", "coordinator_lost")
            or (receipt["exitCode"] is not None and type(receipt["exitCode"]) is not int)
        ):
            raise ValueError("Report process receipt does not match the durable attempt")
        return receipt

    def cleanup_verified(self, attempt: ReportAttempt) -> bool:
        """Read the exact helper's terminal Job-empty evidence, never infer it
        from a lost DB lease, a missing PID, elapsed time or an artifact file.
        """
        # The helper can publish before Python's background owner returns.
        # Keep durable capacity occupied until both sides of cleanup finish.
        if not self._slot.acquire(blocking=False):
            return False
        try:
            self._receipt(attempt)
            return True
        except (OSError, ValueError, TypeError):
            return False
        finally:
            self._slot.release()

    def _render_owned(self, attempt: ReportAttempt, abandoned: threading.Event) -> RenderedReport:
        started = time.monotonic()
        payload = attempt.payload()
        if len(payload) > 262144:
            raise ReportExecutionError("invalid_artifact")
        # Retained for diagnosis. Cleanup is a separate operation after owned
        # process completion; a failed cleanup never deletes evidence blindly.
        directory = self._directory(attempt, create=True)
        (directory / "capture.json").write_bytes(payload)
        windows = os.environ["SystemRoot"]
        environment = {
            "SystemRoot": windows,
            "windir": windows,
            "PATH": str(Path(windows) / "System32"),
            "TEMP": str(directory),
            "TMP": str(directory),
        }
        # A minimal launcher can omit ProgramData. OwnedWorker resolves the
        # common application data folder itself before it starts the renderer.
        if program_data := os.environ.get("ProgramData"):
            environment["ProgramData"] = program_data
        process = subprocess.Popen(
            [
                str(self._host),
                str(self._executable),
                self._arguments,
                str(directory),
                "20000",
                str(attempt.instance_id),
                str(attempt.report_id),
                str(attempt.attempt_id),
                str(attempt.boot_id),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=environment,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            if abandoned.is_set():
                process.stdin.close()
            try:
                code = process.wait(
                    timeout=6 if abandoned.is_set() else max(0.1, SUPERVISION_SECONDS - (time.monotonic() - started))
                )
            except subprocess.TimeoutExpired as error:
                # Exact creation handle. Closing the helper's last Job handle
                # contains its children, but absence of a receipt is uncertain.
                process.kill()
                process.wait(timeout=5)
                raise ReportExecutionError("cleanup_unverified") from error
        finally:
            process.stdin.close()
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
        if abandoned.is_set():
            raise ReportExecutionError("cleanup_unverified")
        try:
            receipt = self._receipt(attempt)
            if code != 0:
                raise ReportExecutionError("cleanup_unverified")
        except (OSError, ValueError) as error:
            raise ReportExecutionError("cleanup_unverified") from error
        if receipt.get("outcome") == "deadline_exceeded":
            raise ReportExecutionError("deadline_exceeded")
        if receipt.get("outcome") != "exited" or receipt.get("exitCode") != 0 or receipt.get("forcedStop") is not False:
            raise ReportExecutionError("render_failed")
        try:
            result = json.loads(_read(directory / "artifact.json", 4096))
            content = _read(directory / "report.pdf", 1048576)
            if (
                set(result) != {"sha256", "size", "pages", "capture_sha256"}
                or result["capture_sha256"] != sha256(payload).hexdigest()
                or result["sha256"] != sha256(content).hexdigest()
                or type(result["size"]) is not int
                or result["size"] != len(content)
                or type(result["pages"]) is not int
                or not 1 <= result["pages"] <= 4
            ):
                raise ValueError("Report artifact differs from owned manifest")
            return RenderedReport(content, result["sha256"], result["size"], result["pages"])
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise ReportExecutionError("invalid_artifact") from error

"""One prestarted, one-use document worker. The native host owns its Windows Job."""

import errno
import json
import re
import subprocess
from datetime import UTC, datetime
from importlib import import_module
from pathlib import Path
from time import monotonic
from uuid import uuid4

from book_builder.contract_json import read_object
from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new

from .directory_changes import directory_changes

# On rapid table / preparation / PDF transitions, restarting a child that
# is still loading its imports costs more than letting it finish.
REPORT_START_GRACE_SECONDS = 2.0


def await_dispatch(slot: Path):
    ordinary(slot)
    if slot.parent.name != ".standby" or not re.fullmatch("[0-9a-f]{32}", slot.name):
        raise ValueError("Invalid document standby slot")
    # Resolve these once, before assigning this child any user, source or paths.
    for name in ("pypdf", "docx", "book_builder.service.book_documents", "book_builder.service.book_results"):
        import_module(name)
    pending = slot / "ready.pending"
    dispatch = slot / "dispatch.json"
    with directory_changes(slot) as next_change:
        write_new(pending, json.dumps({"slot": slot.name}, separators=(",", ":")).encode("ascii"))
        pending.rename(slot / "ready.json")
        while not dispatch.exists():
            next_change()
    command = read_object(read_bytes(dispatch, 512))
    if set(command) != {"instance_id", "attempt_id", "configuration_sha256"}:
        raise ValueError("Invalid document standby dispatch")
    for key, length in (("instance_id", 32), ("attempt_id", 32), ("configuration_sha256", 64)):
        if not isinstance(command[key], str) or not re.fullmatch(f"[0-9a-f]{{{length}}}", command[key]):
            raise ValueError("Invalid document standby identity")
    root = slot.parent.parent / command["instance_id"] / command["attempt_id"]
    ordinary(root)
    return root, command["configuration_sha256"]


class DocumentStandby:
    """Hold the native supervisor handle until one dispatch or an idle shutdown."""

    def __init__(self, host, executable, workspace, source_entry):
        parent = workspace / ".standby"
        parent.mkdir(exist_ok=True)
        ordinary(parent)
        self.slot = parent / uuid4().hex
        self.slot.mkdir()
        args = [str(source_entry)] if source_entry else []
        args.extend(("--document-standby", str(self.slot)))
        try:
            self.process = subprocess.Popen(
                [
                    str(host),
                    "--document-standby",
                    str(executable),
                    subprocess.list2cmdline(args),
                    str(workspace),
                    self.slot.name,
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except BaseException:
            self.slot.rmdir()
            raise

    def ready(self):
        if self.process.poll() is not None:
            return False
        try:
            return read_object(read_bytes(self.slot / "ready.json", 128)) == {"slot": self.slot.name}
        except (OSError, ValueError):
            return False

    def ready_for_report(self, deadline, stop):
        if self.ready():
            return True
        budget = min(REPORT_START_GRACE_SECONDS, (deadline - datetime.now(UTC)).total_seconds())
        if budget <= 0 or stop.is_set() or self.process.poll() is not None:
            return False
        until = monotonic() + budget
        try:
            with directory_changes(self.slot) as next_change:
                # Arm first to cover a worker that became ready before entry.
                while not (self.slot / "ready.json").exists():
                    remaining_ms = int((until - monotonic()) * 1000)
                    if remaining_ms <= 0 or stop.is_set() or self.process.poll() is not None:
                        return False
                    if not next_change(remaining_ms):
                        break
        except OSError:
            pass  # The exact receipt is authoritative even on a missed signal.
        return self.ready()

    def dispatch(self, attempt, digest):
        # Once this write starts, an uncertain dispatch must not launch a second copy.
        self.process.stdin.write(f"{attempt.instance_id.hex} {attempt.attempt_id.hex} {digest}\n".encode("ascii"))
        self.process.stdin.flush()

    def close(self):
        try:
            self.process.stdin.close()
        except OSError:
            pass
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()  # The owned host's final handle closes its Job.
            self.process.wait(timeout=5)
        self.discard_slot()

    def discard_slot(self):
        ordinary(self.slot)
        for name in ("ready.pending", "ready.json", "dispatch.pending.json", "dispatch.json"):
            (self.slot / name).unlink(missing_ok=True)
        for directory in (self.slot, self.slot.parent):
            try:
                directory.rmdir()
            except OSError as error:
                if error.errno not in {errno.ENOTEMPTY, errno.EEXIST, errno.ENOENT}:
                    raise
                break  # Keep other slots and any unexpected diagnostic files.

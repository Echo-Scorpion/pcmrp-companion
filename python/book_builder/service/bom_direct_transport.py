"""Bounded native BOM writer IPC and the independent practice enrollment."""

import ctypes
import hashlib
import json
import ntpath
import os
import stat
import subprocess
from pathlib import Path, PureWindowsPath
from uuid import UUID

from book_builder.pilot.enrollment_files import read_bytes, unique_object

PROVIDER_SHA256 = "6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5"
PRACTICE_LABEL = "pc/MRP practice copy"
LIMIT = 4 * 1024 * 1024


def require_system_drive(path, system_drive):
    parts = PureWindowsPath(path)
    # Screen the spelling before opening or stat'ing anything on a possibly mapped drive.
    if (
        not parts.is_absolute()
        or len(parts.drive) != 2
        or parts.drive.casefold() != system_drive.casefold()
        or any(
            p in (".", "..") or p.rstrip(" .") != p or ":" in p or "~" in p or ntpath.isreserved(p)
            for p in parts.parts[1:]
        )
    ):
        raise ValueError("Expected an ordinary local system volume path")


def local_path(path, *, file=False):
    if os.name != "nt":
        raise ValueError("Expected Windows")
    system_dir = ctypes.create_unicode_buffer(32768)
    if not ctypes.windll.kernel32.GetSystemDirectoryW(system_dir, len(system_dir)):
        raise ValueError("Unavailable system volume")
    require_system_drive(path, PureWindowsPath(system_dir.value).drive)
    if ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) != 3:
        raise ValueError("Expected a fixed local volume")
    for p in (*reversed(path.parents), path):
        if p.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Practice release paths must not be redirected")
    if file and (not path.is_file() or path.stat().st_nlink != 1):
        raise ValueError("Expected a single ordinary local practice file")
    if path.resolve(strict=True) != path:
        raise ValueError("Unexpected local path alias")
    return path


class PracticeWriter:
    label = PRACTICE_LABEL

    def __init__(self, enrollment, service_id, source_id):
        self.enrollment = enrollment
        self.file = enrollment / "bom-release-practice.json"
        self.service_id = str(service_id)
        self.source_id = str(source_id)
        local_data = os.environ.get("LOCALAPPDATA")
        self.data = (
            Path(local_data) / "PCMRPCompanion/Rehearsals/engineering-bom-970p/UTEM-Practice" if local_data else None
        )
        self.journal = enrollment / "bom-writer-journal"
        self.exe = enrollment / "bom-writer/Pcmrp.BomWriter.exe"
        self.provider = self.exe.with_name("vfpoledb.dll")
        self.target_id = None

    def admitted(self):
        try:
            local_path(self.file, file=True)
            config = json.loads(read_bytes(self.file, 4096), object_pairs_hook=unique_object)
            if (
                set(config) != {"schema", "instance_id", "source_instance_id", "writer_sha256", "target_id"}
                or config["schema"] != "companion-bom-release-practice-1"
                or config["instance_id"] != self.service_id
                or config["source_instance_id"] != self.source_id
                or str(UUID(config["target_id"])) != config["target_id"]
                or not UUID(config["target_id"]).int
            ):
                return False
            if not self.data or not local_path(self.data).is_dir() or not local_path(self.journal).is_dir():
                return False
            for path, expected in ((self.exe, config["writer_sha256"]), (self.provider, PROVIDER_SHA256)):
                with local_path(path, file=True).open("rb") as fp:
                    if hashlib.file_digest(fp, "sha256").hexdigest().upper() != expected:
                        return False
            if self.target_id and self.target_id != config["target_id"]:
                return False
            self.target_id = config["target_id"]
            return True
        except (OSError, ValueError, TypeError, KeyError):
            return False

    def for_master(self, parent, *, creating, identity_change=False):
        from .bom_production_transport import ReleaseUnavailable

        if not self.admitted():
            raise ReleaseUnavailable("The practice part release destination is unavailable.")
        return self

    def copy_target(self):
        """An older single-parent helper may be perfectly valid for other operations."""
        if not self.admitted():
            return None
        result = invoke_native(
            self.exe,
            ["--data", str(self.data), "--journal", str(self.journal)],
            dict(operation="probe_design_set", operation_id=self.target_id, parent="COPY", target_id=self.target_id),
        )
        return self.target_id if result.get("status") == "available" else None

    def run_copy(self, action, operation, parent, payload):
        if (
            action not in ("create_design_set", "recover_design_set")
            or not self.admitted()
            or payload.get("target_id") != self.target_id
        ):
            raise ValueError("Practice copy writer is unavailable")
        # A recovered payload has passed through PostgreSQL jsonb. Preserve a
        # deterministic property order for the native journal on both paths.
        ordered = json.loads(json.dumps(payload, allow_nan=False, sort_keys=True))
        return invoke_native(
            self.exe,
            ["--data", str(self.data), "--journal", str(self.journal)],
            ordered | dict(operation=action, operation_id=str(operation), parent=parent),
        )

    def run(
        self, operation, operation_id, parent, *, expected=None, desired=None, new_master=None, convert_master=None
    ):
        if not self.admitted():
            raise ValueError("Practice writer is unavailable")
        envelope = {"operation": operation, "operation_id": str(operation_id), "parent": parent}
        if convert_master is not None:
            envelope["convert_master"] = convert_master
        if new_master is not None:
            envelope["new_master"] = new_master
            envelope["operation"] = {"apply": "create_design", "recover": "recover_design"}[operation]
        if expected is not None or operation in {"apply_master", "recover_master"}:
            envelope["expected"] = expected
            envelope["desired"] = desired
        return invoke_native(self.exe, ["--data", str(self.data), "--journal", str(self.journal)], envelope)


def invoke_native(exe, arguments, envelope):
    """Exchange one bounded JSON operation with an admitted local executable."""
    encoded = json.dumps(envelope, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode()
    if len(encoded) > LIMIT:
        raise ValueError("BOM operation exceeds the native payload limit")
    result = subprocess.run(
        [str(exe), *arguments],
        cwd=exe.parent,
        input=encoded,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=90,
        check=False,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if len(result.stdout) > LIMIT:
        raise ValueError("Invalid native writer reply")
    reply = json.loads(result.stdout, object_pairs_hook=unique_object)
    if not isinstance(reply, dict) or reply.get("operation_id") != envelope["operation_id"]:
        raise ValueError("Unmatched native writer operation")
    return reply

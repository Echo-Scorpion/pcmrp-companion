"""Server-owned production enrollment for routine BOMs and scoped maintenance operations."""

import hashlib
import json
import re
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .bom_direct_transport import PROVIDER_SHA256, invoke_native, local_path

MANIFEST = "bom-release-production.json"
ROUTINE_SCHEMA = "companion-bom-routine-production-1"
_KEYS = {
    "schema",
    "instance_id",
    "source_instance_id",
    "target_id",
    "writer_sha256",
    "data_path",
    "data_identity",
    "service_sid",
    "window_start_utc",
    "window_end_utc",
    "allowed_parent",
    "company_label",
}
ECN_SCOPES = {"new_bom", "first_bom", "convert_first_bom", "create_part", "edit_part", "edit_part_identity"}
OFF = "Production Release is closed. An administrator can open a maintenance window for this Engineering change."
INVALID = "Production Release is unavailable. Check the company and writer enrollment on the server."


class ReleaseUnavailable(ValueError):
    def __init__(self, message, label=None):
        super().__init__(message)
        self.label = label


@dataclass(frozen=True)
class NativeReleaseSession:
    exe: Path
    target_id: str
    label: str
    parent: str
    enrollment_sha256: str
    scope: str = "existing_bom"

    def run(
        self, operation, operation_id, parent, *, expected=None, desired=None, new_master=None, convert_master=None
    ):
        request = production_request(
            self.parent,
            self.enrollment_sha256,
            operation,
            operation_id,
            parent,
            expected=expected,
            desired=desired,
            new_master=new_master,
            convert_master=convert_master,
            scope=self.scope,
        )
        return invoke_native(self.exe, ["--production-existing"], request)


def production_request(
    parent,
    digest,
    operation,
    operation_id,
    received_parent,
    *,
    expected=None,
    desired=None,
    new_master=None,
    convert_master=None,
    scope="existing_bom",
):
    error = ReleaseUnavailable("The maintenance window does not cover this part and ECN action.")
    if parent != received_parent or scope not in ECN_SCOPES | {"existing_bom"}:
        raise error
    request = dict(operation=operation, operation_id=str(operation_id), parent=parent, enrollment_sha256=digest)
    if convert_master is not None and scope != "convert_first_bom":
        raise error
    if operation == "probe" and new_master is None:
        return request
    if scope == "convert_first_bom":
        if new_master is not None:
            raise error
        if operation in {"inspect_master", "inspect"} and convert_master is None:
            return request
        if (
            operation not in {"apply", "recover"}
            or not convert_master
            or convert_master.get("kind") != "P"
            or not expected
            or expected.get("kind") != "P"
            or expected.get("rows") != []
            or not (desired and desired.get("rows"))
        ):
            raise error
        request["convert_master"] = convert_master
    elif scope in {"create_part", "edit_part", "edit_part_identity"}:
        if new_master is not None:
            raise error
        if operation == "inspect_master":
            return request
        if (
            operation not in {"apply_master", "recover_master"}
            or (expected is None) != (scope == "create_part")
            or not desired
        ):
            raise error
        identity_change = expected is not None and any(
            expected.get(name) != desired.get(name) for name in ("unit", "kind")
        )
        if (scope == "edit_part_identity") != identity_change:
            raise error
    elif scope == "new_bom":
        if operation == "inspect_design" and new_master is None:
            return request
        if (
            operation not in {"apply", "recover"}
            or not new_master
            or not expected
            or expected.get("rows") != []
            or not (desired and desired.get("rows"))
        ):
            raise error
        request.update(
            operation={"apply": "create_design", "recover": "recover_design"}[operation], new_master=new_master
        )
    else:
        if new_master is not None:
            raise error
        if operation == "inspect":
            return request
        if operation not in {"apply", "recover"} or not (expected and desired and desired.get("rows")):
            raise error
        if scope == "existing_bom" and not expected.get("rows"):
            raise error
        if scope == "first_bom" and (expected.get("rows") != [] or expected.get("kind") != "A"):
            raise error
    request.update(expected=expected, desired=desired)
    return request


def _utc(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", value):
        raise ValueError("Expected a UTC timestamp with second precision")
    return datetime.fromisoformat(value)


def parse_window(raw, service_id, source_id, parent, now, *, routine=False):
    """Keep the human-facing reason separate from internal paths or service identity."""
    row = json.loads(raw, object_pairs_hook=unique_object)
    if not isinstance(row, dict) or not all(isinstance(v, str) for v in row.values()):
        raise ValueError("Invalid enrollment schema")
    if routine:
        fields = (_KEYS - {"window_start_utc", "window_end_utc", "allowed_parent"}) | {"release_scope"}
        if row.get("schema") != ROUTINE_SCHEMA or set(row) != fields or row["release_scope"] != "existing_bom":
            raise ValueError("Invalid routine existing-BOM enrollment")
    elif row.get("schema") == "companion-ecn-release-production-1":
        if set(row) != _KEYS | {"release_scope"} or row["release_scope"] not in ECN_SCOPES:
            raise ValueError("Invalid ECN release scope")
    elif row.get("schema") != "companion-bom-release-production-1" or set(row) != _KEYS:
        raise ValueError("Invalid enrollment schema")
    company = row["company_label"]
    target = UUID(row["target_id"])
    if (
        row["instance_id"] != service_id
        or row["source_instance_id"] != source_id
        or not target.int
        or str(target) != row["target_id"]
        or not re.fullmatch(r"[A-F0-9]{64}", row["writer_sha256"])
        or not re.fullmatch(r"[A-F0-9]{8}:[A-F0-9]{16}", row["data_identity"])
        or not company
        or len(company) > 100
        or company.strip() != company
        or not company.isprintable()
    ):
        raise ValueError("Invalid company or service binding")
    label = "pc/MRP · " + company
    if routine:
        if parent is not None and (
            not parent or len(parent) > 31 or not parent.isprintable() or parent != parent.strip().upper()
        ):
            raise ValueError("Invalid existing BOM number")
        return row, label
    start, end = _utc(row["window_start_utc"]), _utc(row["window_end_utc"])
    if not timedelta(0) < end - start <= timedelta(hours=4):
        raise ValueError("Invalid release window")
    if not start <= now < end:
        raise ReleaseUnavailable(OFF, label)
    if row["allowed_parent"] != parent:
        subject = "part" if row.get("release_scope") in {"create_part", "edit_part", "edit_part_identity"} else "BOM"
        raise ReleaseUnavailable(f"The open maintenance window is for a different {subject}.", label)
    return row, label


class ProductionWriter:
    """An administrator enrolls an on-host native executable and company separately from ordinary source reads."""

    def __init__(self, enrollment, service_id, source_id):
        self.enrollment = enrollment
        self.service_id = str(service_id)
        self.source_id = str(source_id)

    def for_parent(self, parent):
        try:
            raw = read_bytes(local_path(self.enrollment / MANIFEST, file=True), 8192)
            row, label = parse_window(raw, self.service_id, self.source_id, parent, datetime.now(UTC))
            exe = self.enrollment / "bom-writer/Pcmrp.BomWriter.exe"
            for file, expected in ((exe, row["writer_sha256"]), (exe.with_name("vfpoledb.dll"), PROVIDER_SHA256)):
                with local_path(file, file=True).open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest().upper() != expected:
                        raise ValueError("Invalid native package")
            session = NativeReleaseSession(
                exe,
                row["target_id"],
                label,
                parent,
                hashlib.sha256(raw).hexdigest().upper(),
                row.get("release_scope", "existing_bom"),
            )
            if session.run("probe", uuid4(), parent).get("status") != "available":
                raise ValueError("Native company admission failed")
            return session
        except ReleaseUnavailable:
            raise
        except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as exc:
            raise ReleaseUnavailable(INVALID) from exc


class SharedReleaseWriter:
    """The shared runtime never uses the laptop's practice enrollment."""

    def __init__(self, enrollment, service_id, source_id):
        self.enrollment = enrollment
        self.service_id = str(service_id)
        self.source_id = str(source_id)

    def for_master(self, parent, *, creating, identity_change=False):
        session = self.for_parent(parent)
        scope = "edit_part_identity" if identity_change else "edit_part"
        if session.scope != ("create_part" if creating else scope):
            raise ReleaseUnavailable("Open a maintenance window for this part ECN action.", session.label)
        return session

    def for_parent(self, parent):
        return self._configured().for_parent(parent)

    def routine_company(self, parent=None):
        try:
            configured = self._configured()
        except ReleaseUnavailable:
            return None
        return configured.routine_company(parent) if hasattr(configured, "routine_company") else None

    def _configured(self):
        # lstat rather than exists: an inaccessible or broken link may never turn into an alternate route.
        configured = []
        for name in (MANIFEST, "bom-release-remote.json", "bom-release-practice.json"):
            try:
                (self.enrollment / name).lstat()
            except FileNotFoundError:
                continue
            except OSError as exc:
                raise ReleaseUnavailable(INVALID) from exc
            configured.append(name)
        if not configured:
            raise ReleaseUnavailable(OFF)
        if configured == [MANIFEST]:
            writer = ProductionWriter
        elif configured == ["bom-release-remote.json"]:
            from .bom_remote_transport import RemoteProductionWriter

            writer = RemoteProductionWriter
        else:
            raise ReleaseUnavailable(INVALID)
        return writer(self.enrollment, self.service_id, self.source_id)

"""Fixed protected Report maintenance; never called by runtime startup.

The host caller owns package/ACL admission, its lifecycle lock, withdrawn IIS,
stopped application cleanup and the existing ready database. Upgrade claims once
before DDL. Explicit reconciliation can only read a matching committed SQL
transition; it cannot retry an incomplete migration or reopen a closed gate.
"""

import json
import os
from datetime import UTC
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import ordinary, read_bytes, read_text, unique_object, write_new

from .database import schema_digest
from .host_configuration import read_database_configuration
from .host_enrollment import _bootstrap, _digest, _uuid, selected_inputs
from .runtime_documents import ReportRuntimeConfig, read_report_configuration
from .schema_upgrade import upgrade_service_database

_DOCUMENT_FILES = (
    "document-host/Pcmrp.DocumentWorkerHost.exe",
    "document-host/Pcmrp.DocumentWorkerHost.exe.config",
    "document-worker/DocumentWorker.exe",
)


def _package(root, expected):
    raw = read_bytes(root / "payload-manifest.json", 8 * 1024 * 1024)
    if sha256(raw).hexdigest() != expected:
        raise ValueError("Report maintenance package identity differs")
    manifest = json.loads(raw, object_pairs_hook=unique_object)
    if (
        not isinstance(manifest, dict)
        or manifest.get("schema") != "companion-payload-1"
        or manifest.get("stage") != "inputs-only"
        or not isinstance(manifest.get("files"), list)
        or not 1 <= len(manifest["files"]) <= 10000
    ):
        raise ValueError("Report maintenance requires an admitted Companion package")
    # Full closure/ACL validation belongs to the stopped host owner. Recheck
    # the fixed native entry points before maintenance and before activation.
    for name in _DOCUMENT_FILES:
        rows = [row for row in manifest["files"] if isinstance(row, dict) and row.get("path") == name]
        if len(rows) != 1:
            raise ValueError("Report maintenance package entries are incomplete")
        row = rows[0]
        if (
            type(row.get("bytes")) is not int
            or not 1 <= row["bytes"] <= 256 * 1024 * 1024
            or not isinstance(row.get("sha256"), str)
            or not _digest(row["sha256"].lower())
        ):
            raise ValueError("Invalid Report maintenance package entry")
        path = root / name
        ordinary(path)
        if not path.is_file() or path.stat().st_nlink != 1 or path.stat().st_size != row["bytes"]:
            raise ValueError("Report maintenance entry differs from the package")
        digest = sha256()
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != row["sha256"].lower():
            raise ValueError("Report maintenance entry differs from the package")


def upgrade_reports(root: Path, request_id: str, *, reconcile_only=False) -> dict:
    request = UUID(hex=request_id)
    if not request.int or request.hex != request_id or type(reconcile_only) is not bool:
        raise ValueError("Invalid Report maintenance invocation")
    operation = root / "admin/operations" / request_id
    if read_bytes(operation / "setup.launch", 64) != b"companion-setup-1":
        raise ValueError("Missing native Report maintenance ownership")
    raw = read_bytes(root / "admin/report-upgrade.json", 4096)
    selection_digest = sha256(raw).hexdigest()
    if read_bytes(operation / "selection.sha256", 64) != selection_digest.encode("ascii"):
        raise ValueError("Report maintenance selection changed")
    value = json.loads(raw, object_pairs_hook=unique_object)
    fields = {
        "schema",
        "instance_id",
        "source_instance_id",
        "cluster_id",
        "command_id",
        "previous_sha256",
        "next_sha256",
        "manifest_sha256",
    }
    if (
        not isinstance(value, dict)
        or set(value) != fields
        or value["schema"] != "companion-report-upgrade-1"
        or any(not _digest(value[key]) for key in ("previous_sha256", "next_sha256", "manifest_sha256"))
        or value["previous_sha256"] != schema_digest(4)
        or value["next_sha256"] != schema_digest(5)
    ):
        raise ValueError("Invalid exact Report maintenance selection")
    command = _uuid(value["command_id"])
    selected = selected_inputs(root)
    bootstrap = _bootstrap(root, selected)
    runtime, _ = read_database_configuration(root / "backend")
    for actual, expected in (
        (value["instance_id"], bootstrap.service),
        (value["source_instance_id"], selected.source_instance),
        (value["cluster_id"], bootstrap.cluster),
        (str(runtime.instance_id), bootstrap.service),
        (str(runtime.source_instance), selected.source_instance),
        (read_text(root / "backend/instance.id", 36), bootstrap.service),
        (read_text(root / "backend/source-instance.id", 36), selected.source_instance),
    ):
        if actual != str(expected):
            raise ValueError("Report maintenance enrollment differs")
    _package(root, value["manifest_sha256"])
    workspace = root / "runtime/documents"
    ReportRuntimeConfig(
        runtime.instance_id,
        root / "document-host/Pcmrp.DocumentWorkerHost.exe",
        root / "document-worker/DocumentWorker.exe",
        workspace,
    )
    claim = root / "admin/report-upgrade.launch"
    configuration = root / "backend/document-worker.json"
    if reconcile_only:
        if read_bytes(claim, 64) != selection_digest.encode("ascii"):
            raise ValueError("Report maintenance reconciliation differs from its claim")
    else:
        if os.path.lexists(claim) or os.path.lexists(configuration) or any(workspace.iterdir()):
            raise ValueError("Report maintenance retains work; inspect or explicitly reconcile")
        write_new(claim, selection_digest.encode("ascii"))
    change = upgrade_service_database(
        bootstrap.owner_conninfo,
        bootstrap_token=bootstrap.token,
        runtime=runtime,
        command_id=command,
        previous_sha256=value["previous_sha256"],
        next_sha256=value["next_sha256"],
        reconcile_only=reconcile_only,
    )
    # A lost acknowledgement leaves the claim. Reconciliation never executes
    # DDL and can activate only after the matching SQL receipt was proved.
    _package(root, value["manifest_sha256"])
    if read_bytes(root / "admin/report-upgrade.json", 4096) != raw:
        raise ValueError("Report maintenance selection changed before activation")
    if not os.path.lexists(configuration):
        write_new(
            configuration,
            json.dumps(
                {"schema": "companion-document-worker-1", "instance_id": str(runtime.instance_id)}, indent=2
            ).encode("utf-8"),
        )
    if read_report_configuration(root, runtime.instance_id) is None:
        raise ValueError("Report activation is incomplete")
    return {
        "schema": "companion-report-upgraded-1",
        "requestId": request_id,
        "commandId": str(change.command_id),
        "instanceId": str(change.instance_id),
        "sourceInstanceId": str(runtime.source_instance),
        "clusterId": str(bootstrap.cluster),
        "selectionSha256": selection_digest,
        "manifestSha256": value["manifest_sha256"],
        "previousSha256": change.previous_sha256,
        "nextSha256": change.next_sha256,
        "appliedAtUtc": change.applied_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
        "documentConfigurationSha256": sha256(read_bytes(configuration, 4096)).hexdigest(),
    }

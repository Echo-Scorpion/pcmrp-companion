"""Fixed installed export; the host owns SCM, ACL admission and database lifetime."""

import json
import os
import re
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from .backup_archive import BackupToolError, BackupTools, export_archive
from .bootstrap_enrollment import BOOTSTRAP_ROLE, DATABASE_PORT
from .enrollment_files import ordinary, read_bytes, read_text, unique_object
from .maintenance_enrollment import read_maintenance
from .service_evidence import read_terminal_cleanup


def _object(path, limit):
    result = json.loads(read_bytes(path, limit), object_pairs_hook=unique_object)
    if not isinstance(result, dict):
        raise ValueError("Invalid backup enrollment record")
    return result


def _tools(root, instance):
    """The host already verifies the entire protected payload before dispatch."""
    owner = _object(root / "ownership.json", 65536)
    identity = owner.get("packageIdentity")
    if (
        owner.get("schema") != "pilot-host-owner-1"
        or owner.get("synthetic") is not True
        or owner.get("phase") != "disabled"
        or owner.get("instanceId") != str(instance)
        or owner.get("root") != str(root)
        or not isinstance(identity, str)
        or not re.fullmatch(r"[A-F0-9]{64}", identity)
    ):
        raise ValueError("Backup differs from disabled host enrollment")
    content = read_bytes(root / "payload-manifest.json", 2 * 1024 * 1024)
    if sha256(content).hexdigest().upper() != identity:
        raise ValueError("Backup package manifest differs from enrollment")
    manifest = json.loads(content, object_pairs_hook=unique_object)
    if (
        not isinstance(manifest, dict)
        or manifest.get("schema") != "pilot-payload-1"
        or manifest.get("synthetic") is not True
        or manifest.get("stage") != "inputs-only"
        or not isinstance(manifest.get("files"), list)
        or not 2 <= len(manifest["files"]) <= 10000
    ):
        raise ValueError("Invalid backup payload manifest")
    selected, seen = {}, set()
    for entry in manifest["files"]:
        if (
            not isinstance(entry, dict)
            or set(entry) != {"path", "bytes", "sha256"}
            or not isinstance(entry["path"], str)
            or entry["path"] in seen
        ):
            raise ValueError("Invalid or duplicate backup payload member")
        seen.add(entry["path"])
        for tool in ("pg_dump", "pg_restore"):
            if entry["path"] == "postgres/bin/" + tool + ".exe":
                if (
                    not isinstance(entry["sha256"], str)
                    or not re.fullmatch(r"[A-F0-9]{64}", entry["sha256"])
                    or type(entry["bytes"]) is not int
                    or not 1 <= entry["bytes"] <= 64 * 1024 * 1024
                ):
                    raise ValueError("Invalid backup tool metadata")
                content = read_bytes(root / entry["path"], 64 * 1024 * 1024)
                if len(content) != entry["bytes"] or sha256(content).hexdigest().upper() != entry["sha256"]:
                    raise ValueError("Backup tool differs from enrolled payload")
                selected[tool] = entry["sha256"].lower()
    if set(selected) != {"pg_dump", "pg_restore"}:
        raise ValueError("Backup tools are missing from the enrolled package")
    return BackupTools(root / "postgres/bin", selected), identity


def export_request(root: Path, directory: Path) -> dict:
    """No supplied connection, output destination, SQL or caller-selected instance."""
    ordinary(directory)
    request = UUID(directory.name)
    if not request.int or directory.name != request.hex or directory.parent != root / "admin/operations":
        raise ValueError("Backup request is outside its owned operation")
    bootstrap, database = read_maintenance(root, port=DATABASE_PORT, role=BOOTSTRAP_ROLE)
    if read_text(directory / "setup.launch", 36) != str(bootstrap.instance_id):
        raise ValueError("Backup request differs from its native invocation")
    stopped = read_terminal_cleanup(root, database.instance_id, "app")
    tools, package = _tools(root, database.instance_id)
    try:
        exported = export_archive(database, tools, directory / "archive")
    except (BackupToolError, BaseExceptionGroup) as error:
        # Hash/category facts are safe; raw child output and connections stay out.
        diagnostics, pending = [], [error]
        while pending:
            item = pending.pop()
            if isinstance(item, BackupToolError):
                diagnostics.append(item.diagnostic)
            elif isinstance(item, BaseExceptionGroup):
                pending.extend(reversed(item.exceptions))
        if not diagnostics:
            raise
        failure = {
            "schema": "pilot-backup-failure-1",
            "synthetic": True,
            "instanceId": str(database.instance_id),
            "requestId": request.hex,
            "diagnostics": diagnostics,
        }
        with (directory / "backup.failure.json").open("xb") as output:
            output.write(json.dumps(failure, sort_keys=True).encode("ascii"))
            output.flush()
            os.fsync(output.fileno())
        raise
    manifest = _object(directory / "archive/manifest.json", 65536)
    return {
        "schema": "pilot-backup-export-1",
        "synthetic": True,
        "instanceId": str(database.instance_id),
        "requestId": request.hex,
        "appBootToken": stopped.boot_id.hex,
        "appCleanupSha256": stopped.receipt_sha256,
        "packageIdentity": package,
        "manifestSha256": exported["manifestSha256"].upper(),
        "archiveSha256": manifest["archiveSha256"].upper(),
        "archiveBytes": manifest["archiveBytes"],
    }

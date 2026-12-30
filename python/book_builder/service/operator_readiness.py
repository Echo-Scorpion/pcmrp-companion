"""Read a service-owned, hash-bound selection of reviewed evidence only.

The enrollment ACL is the authority for the index. A matching digest detects
mixed snapshots. Neither a receipt nor an alert establishes recoverability.
"""

import json
import re
import stat
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field

from book_builder.contract_json import unique_object
from book_builder.pilot.enrollment_files import read_bytes

from .admission import CONTRACT
from .api_contract import Digest, ServiceContext
from .policy_values import Model
from .source_check import UtcTimestamp

Cluster = Annotated[str, Field(pattern=r"^[0-9]{10,20}$")]
Coverage = Literal["database", "documents", "publications", "purchasing", "inventory", "independent_source"]
Scope = Literal["isolated", "operational"]
_UNAVAILABLE = (OSError, TypeError, ValueError, KeyError, RecursionError, OverflowError)


class _Binding(Model):
    instanceId: str
    sourceInstanceId: str


class _Index(_Binding):
    schema_name: Literal["companion-recovery-index-1"] = Field(alias="schema")
    recordedUtc: UtcTimestamp
    systemIdentifier: Cluster
    backup: Digest | None
    restore: Digest | None
    sourceBackup: Digest | None
    sourceRestore: Digest | None


class _Verification(_Binding):
    outcome: Literal["verified"]
    completedUtc: UtcTimestamp


class _Exercise(_Verification):
    schema_name: Literal["companion-restore-exercise-1"] = Field(alias="schema")
    scope: Scope
    coverage: Annotated[tuple[Coverage, ...], Field(min_length=1, max_length=5)]
    systemIdentifier: Cluster | None


class _SourceBackup(_Verification):
    schema_name: Literal["companion-source-backup-1"] = Field(alias="schema")


class OperatorBackup(Model):
    kind: Literal["base", "application", "wal"]
    captured_at: UtcTimestamp
    uploaded_at: UtcTimestamp


class OperatorExercise(Model):
    scope: Scope
    completed_at: UtcTimestamp
    coverage: tuple[Coverage, ...]


class OperatorReadinessResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    recorded_at: UtcTimestamp | None
    backup: OperatorBackup | None
    restore: OperatorExercise | None
    source_backup_at: UtcTimestamp | None
    source_restore: OperatorExercise | None


def _read(path, limit, digest=None):
    # Check from the root first, including reparse points other than junctions.
    if not path.is_absolute() or path.drive.startswith("\\") or ".." in path.parts:
        raise ValueError
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError
    content = read_bytes(path, limit)
    if digest is not None and sha256(content).hexdigest() != digest:
        raise ValueError
    raw = content.decode("utf-8-sig")
    result = json.loads(raw, object_pairs_hook=unique_object)
    if not isinstance(result, dict):
        raise ValueError
    return raw, result


def _timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|\+00:00)", value):
        raise ValueError
    return datetime.fromisoformat(value)


def _utc(instant):
    return instant.isoformat().replace("+00:00", "Z")


def _upload(directory, index):
    if index.backup is None:
        return None
    # Match the .cloud.json object binding in scripts/service/management_recovery.py.
    # This is one uploaded package, never a claim about the full chain.
    _, receipt = _read(directory / "management.cloud.json", 65536, index.backup)
    source, target = receipt["source"], receipt["destination"]
    captured = _timestamp(source["createdUtc"])
    uploaded = _timestamp(receipt["uploadedUtc"])
    if (
        not re.fullmatch(r"companion-production-[A-Za-z0-9_.-]+\.pmb", source["file"])
        or source["file"] != target["name"]
        or source["systemIdentifier"] != index.systemIdentifier
        or type(source["bytes"]) is not int
        or type(target["bytes"]) is not int
        or source["bytes"] != target["bytes"]
        or source["bytes"] < 1
        or not re.fullmatch(r"[a-f0-9]{64}", source["sha256"])
        or not isinstance(target["sha256"], str)
        or source["sha256"] != target["sha256"].lower()
        or not re.fullmatch(r"[A-Za-z0-9]+", target["itemId"])
        or target["scopeCheckDenied"] is not True
        or type(target["session"]) is not int
        or target["session"] != 0
        or not captured <= uploaded <= _timestamp(index.recordedUtc)
    ):
        raise ValueError
    return OperatorBackup(kind=source["kind"], captured_at=_utc(captured), uploaded_at=_utc(uploaded))


def _verification(directory, index, name, digest, *, source=False, backup=False):
    if digest is None:
        return None
    raw, _ = _read(directory / name, 4096, digest)
    record = (_SourceBackup if backup else _Exercise).model_validate_json(raw)
    if (
        record.instanceId != index.instanceId
        or record.sourceInstanceId != index.sourceInstanceId
        or _timestamp(record.completedUtc) > _timestamp(index.recordedUtc)
    ):
        raise ValueError
    if isinstance(record, _SourceBackup):
        return record.completedUtc
    if (
        record.systemIdentifier != (None if source else index.systemIdentifier)
        or len(set(record.coverage)) != len(record.coverage)
        or any((layer == "independent_source") != source for layer in record.coverage)
    ):
        raise ValueError
    return OperatorExercise(scope=record.scope, completed_at=record.completedUtc, coverage=record.coverage)


def _optional(read, *args, **kwargs):
    try:
        return read(*args, **kwargs)
    except _UNAVAILABLE:
        return None


def read_readiness(directory: Path | None, context, source, *, now=None):
    empty = OperatorReadinessResponse(
        contract=CONTRACT, context=context, recorded_at=None, backup=None,
        restore=None, source_backup_at=None, source_restore=None,
    )
    if directory is None:
        return empty
    try:
        raw, _ = _read(directory / "index.json", 4096)
        index = _Index.model_validate_json(raw)
        if (
            index.instanceId != context.instance_id
            or index.sourceInstanceId != str(source)
            or _timestamp(index.recordedUtc) > (now or datetime.now(UTC))
        ):
            return empty
    except _UNAVAILABLE:
        return empty
    return OperatorReadinessResponse(
        contract=CONTRACT,
        context=context,
        recorded_at=index.recordedUtc,
        backup=_optional(_upload, directory, index),
        restore=_optional(_verification, directory, index, "management-restore.json", index.restore),
        source_backup_at=_optional(_verification, directory, index, "source-backup.json", index.sourceBackup, backup=True),
        source_restore=_optional(_verification, directory, index, "source-restore.json", index.sourceRestore, source=True),
    )

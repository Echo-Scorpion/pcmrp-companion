"""Synthetic enrollment files only. No profile, alert, backup worker or remote is opened."""

import json
from contextlib import nullcontext
from datetime import UTC, datetime
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api_contract import ContextChanged, ServiceContext
from book_builder.service.operator_readiness import read_readiness
from book_builder.service.operator_review import execute_operator
from book_builder.service.store import Forbidden

CONTEXT = ServiceContext(instance_id=str(uuid4()), actor_sid="S-1-5-21-1-2-3-1000")
SOURCE = uuid4()
NOW = datetime(2026, 12, 24, 10, tzinfo=UTC)
BINDING = {"instanceId": CONTEXT.instance_id, "sourceInstanceId": str(SOURCE)}
CLUSTER = "123456789012"
FILES = {
    "backup": "management.cloud.json",
    "restore": "management-restore.json",
    "sourceBackup": "source-backup.json",
    "sourceRestore": "source-restore.json",
}


def receipt():
    return {
        "uploadedUtc": "2026-12-24T08:02:00.0000000+00:00",
        "source": {
            "kind": "base",
            "file": "companion-production-fixture.pmb",
            "bytes": 45,
            "sha256": "a" * 64,
            "systemIdentifier": CLUSTER,
            "createdUtc": "2026-12-24T08:00:00+00:00",
        },
        "destination": {
            "name": "companion-production-fixture.pmb",
            "bytes": 45,
            "sha256": "A" * 64,
            "scopeCheckDenied": True,
            "session": 0,
            "itemId": "PrivateCloud1",
        },
    }


def exercise(**extra):
    return BINDING | {
        "schema": "companion-restore-exercise-1",
        "completedUtc": "2026-12-07T09:00:00Z",
        "outcome": "verified",
        "scope": "isolated",
        "coverage": ["database", "documents"],
        "systemIdentifier": CLUSTER,
    } | extra


def stage(root, *, records=None, **extra):
    index = BINDING | {
        "schema": "companion-recovery-index-1",
        "recordedUtc": "2026-12-24T09:30:00Z",
        "systemIdentifier": CLUSTER,
        **dict.fromkeys(FILES),
    }
    for key, row in (records if records is not None else {"backup": receipt(), "restore": exercise()}).items():
        data = json.dumps(row).encode("utf-8-sig")
        (root / FILES[key]).write_bytes(data)
        index[key] = sha256(data).hexdigest()
    (root / "index.json").write_text(json.dumps(index | extra), encoding="utf-8")


def read(root):
    return read_readiness(root, CONTEXT, SOURCE, now=NOW)


def test_today_backup_prior_isolated_restore_and_unknown_source_do_not_imply_one_another(tmp_path):
    stage(tmp_path)
    result = read(tmp_path)
    assert result.backup.kind == "base"
    assert result.backup.captured_at == "2026-12-24T08:00:00Z"
    assert result.backup.uploaded_at == "2026-12-24T08:02:00Z"
    assert result.restore.completed_at == "2026-12-07T09:00:00Z"
    assert result.restore.scope == "isolated"
    assert result.restore.coverage == ("database", "documents")
    assert result.source_backup_at is None and result.source_restore is None
    assert result.recorded_at == "2026-12-24T09:30:00Z"
    payload = result.model_dump_json()
    for secret in ("PrivateCloud1", CLUSTER, str(SOURCE), "companion-production-", "a" * 64, "json"):
        assert secret not in payload


def test_independent_source_evidence_does_not_pass_for_management_data(tmp_path):
    source_backup = BINDING | {
        "schema": "companion-source-backup-1",
        "outcome": "verified",
        "completedUtc": "2026-12-02T08:02:00Z",
    }
    source_restore = exercise(systemIdentifier=None, coverage=["independent_source"], scope="operational")
    stage(tmp_path, records={"sourceBackup": source_backup, "sourceRestore": source_restore, "restore": source_restore})
    result = read(tmp_path)
    assert not result.backup and not result.restore
    assert result.source_backup_at == source_backup["completedUtc"]
    assert result.source_restore.scope == "operational"


@pytest.mark.parametrize(
    "change",
    [
        {"instanceId": str(uuid4())},
        {"sourceInstanceId": str(uuid4())},
        {"recordedUtc": "2026-12-24T12:01:00Z"},
        {"directory": "other"},
        {"schema": "companion-recovery-index-2"},
    ],
)
def test_unbound_future_or_unsupported_indexes_stay_unknown(tmp_path, change):
    stage(tmp_path, **change)
    assert read(tmp_path) == read(None)


@pytest.mark.parametrize(
    "change",
    [
        {"scope": "release"},
        {"outcome": "failed"},
        {"completedUtc": "2026-12-24T09:59:59Z"},
        {"coverage": []},
        {"coverage": ["database", "database"]},
        {"coverage": ["database", "independent_source"]},
        {"systemIdentifier": "999999999999"},
        {"instanceId": str(uuid4())},
    ],
)
def test_rejected_restore_keeps_valid_backup_visible(tmp_path, change):
    stage(tmp_path, records={"restore": exercise(**change), "backup": receipt()})
    result = read(tmp_path)
    assert result.backup and not result.restore


@pytest.mark.parametrize(
    ("section", "change"),
    [
        ("destination", {"bytes": 46}),
        ("destination", {"sha256": "b" * 64}),
        ("destination", {"session": False}),
        ("destination", {"scopeCheckDenied": False}),
        ("source", {"createdUtc": "2026-12-24T08:05:00Z"}),
        ("source", {"systemIdentifier": "999999999999"}),
        ("source", {"kind": "unknown"}),
        ("source", {"file": "synthetic-test.pmb"}),
    ],
)
def test_rejected_cloud_receipt_cannot_erase_previous_exercise(tmp_path, section, change):
    data = receipt()
    data[section].update(change)
    stage(tmp_path, records={"backup": data, "restore": exercise()})
    result = read(tmp_path)
    assert not result.backup and result.restore


def test_alerts_jobs_duplicates_and_changed_evidence_never_count(tmp_path):
    assert read(tmp_path) == read(None)
    stage(tmp_path, records={"backup": {"job": "Base", "state": "verified", "verifiedUploads": 1}})
    assert not read(tmp_path).backup
    stage(tmp_path)
    (tmp_path / FILES["backup"]).write_text(json.dumps(receipt()), encoding="utf-8")
    assert not read(tmp_path).backup and read(tmp_path).restore
    index = tmp_path / "index.json"
    index.write_text('{"backup":null,' + index.read_text(encoding="utf-8")[1:], encoding="utf-8")
    assert read(tmp_path) == read(None)
    index.write_bytes(b"x" * 4097)
    assert read(tmp_path) == read(None)


def test_access_is_required_before_and_after_files_and_no_client_path_is_accepted(tmp_path, monkeypatch):
    stage(tmp_path)
    roles = iter(["Operator", "Administrator", "Operator", "Administrator", "Administrator"])
    seen = []

    def observe(path, context, source):
        seen.append(path)
        return read_readiness(path, context, source, now=NOW)

    def invoke(**extra):
        body = json.dumps({"expected_context": CONTEXT.model_dump(), **extra}).encode()
        request = ServiceRequest("POST", "/operations/readiness", body, "application/json", CONTRACT, "", "")
        return execute_operator(service, object(), CONTEXT, request)

    monkeypatch.setattr("book_builder.service.operator_review.read_readiness", observe)
    store = SimpleNamespace(
        transaction=nullcontext,
        authorized_state=lambda *_: (None, next(roles)),
        source_instance=SOURCE,
    )
    service = SimpleNamespace(recovery_directory=tmp_path, users=SimpleNamespace(store=store))
    with pytest.raises(Rejected):
        invoke(directory="other")
    with pytest.raises(ContextChanged):
        invoke(expected_context=CONTEXT.model_dump() | {"instance_id": str(uuid4())})
    with pytest.raises(Forbidden):
        invoke()
    assert not seen
    with pytest.raises(Forbidden):
        invoke()
    assert seen == [tmp_path]
    status, payload = invoke()
    assert status == 200 and payload["restore"]["scope"] == "isolated"

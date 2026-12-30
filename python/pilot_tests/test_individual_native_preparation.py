"""Actual bounded native Individual preparation without service SQL or printing."""

import base64
import json
import os
import sys
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError
from book_builder.service.document_protocol import DocumentWork, encode_work
from book_builder.service.individual_results import individual_preparation_result
from book_builder.service.report_work import PrepareIndividual, ReportAttempt, decode_command, operation
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401


def attempt_for(query):
    command = PrepareIndividual.model_validate_json(
        json.dumps(
            {
                **query.model_dump(mode="json"),
                "command_id": str(uuid4()),
                "document_kind": "individual",
            }
        )
    )
    return ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)


def test_closed_individual_command_and_owned_library_inputs_round_trip(retained):  # noqa: F811
    query, source, policy, library, _workspace = retained
    attempt = attempt_for(query)
    assert operation(attempt.command) == "prepare"
    assert decode_command("prepare", attempt.command.model_dump_json().encode()) == attempt.command
    payload = encode_work(attempt, source, policy, policy_revision=1, library=library)
    value = json.loads(payload)
    assert value["schema"] == "companion-individual-request-1" and len(value) == 14
    work = DocumentWork.model_validate_json(payload)
    assert work.attempt() == attempt
    assert work.individual.library.descriptor() == library


@pytest.mark.parametrize(
    "change", ["resource", "generation", "missing_library", "legacy_schema", "missing_inputs", "unknown_kind"]
)
def test_private_profile_rejects_mismatched_or_ambiguous_library_inputs(retained, change):  # noqa: F811
    query, source, policy, library, _workspace = retained
    value = json.loads(encode_work(attempt_for(query), source, policy, policy_revision=1, library=library))
    if change == "resource":
        value["individual"]["library"]["resource"]["resource_id"] = str(uuid4())
    elif change == "generation":
        value["individual"]["library"]["generation_id"] = "f" * 64
    elif change == "missing_library":
        value["individual"]["library"] = None
    elif change == "legacy_schema":
        value["schema"] = "companion-report-request-2"
    elif change == "missing_inputs":
        value.pop("individual")
    else:
        value["individual"]["kind"] = "other"
    with pytest.raises(ValueError):
        DocumentWork.model_validate_json(json.dumps(value))


@pytest.fixture
def owner(tmp_path):
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built Windows document host required for actual native ownership")
    root = tmp_path / "native-work"
    root.mkdir()
    execution = DocumentExecution(HOST, Path(sys.executable), root, source_entry=ENTRY)
    try:
        yield execution
    finally:
        execution.close()


def test_native_preparation_retains_manual_packets_and_normal_empty_job(retained, owner):  # noqa: F811
    query, source, policy, library, _workspace = retained
    attempt = attempt_for(query)
    result = owner.execute(attempt, source, policy, policy_revision=1, library=library)
    assert individual_preparation_result(json.dumps(result).encode(), attempt.job_id, query=query) == result
    captured = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
    assert [(row["part_number"], row["qty"]) for row in captured["packets"]] == [("UTLN-TEST", 3), ("COMP", 4)]
    receipt = json.loads((owner.directory(attempt) / "process.json").read_bytes())
    assert receipt["job_empty"] and receipt["worker_started"] and receipt["worker_resumed"]
    assert receipt["exit_code"] == 0 and not receipt["forced_stop"]
    assert not receipt["cancelled"] and not receipt["deadline_expired"]
    assert owner.cleanup_verified(attempt)
    reopened = DocumentExecution(HOST, Path(sys.executable), owner.workspace, source_entry=ENTRY)
    try:
        assert reopened.cleanup_verified(attempt)
        assert not reopened.cleanup_verified(replace(attempt, boot_id=uuid4()))
    finally:
        reopened.close()


def test_changed_original_fails_in_owned_child_and_releases_verified_capacity(retained, owner):  # noqa: F811
    query, source, policy, library, _workspace = retained
    record = next(row for row in library.metadata()["files"] if row["itemId"] == "drawing-b")
    original_path = library.directory / record["storageKey"]
    original = original_path.read_bytes()
    original_path.write_bytes(b"synthetic changed retained original")
    failed = attempt_for(query)
    with pytest.raises(DocumentExecutionError, match="preparation_failed"):
        owner.execute(failed, source, policy, policy_revision=1, library=library)
    assert owner.cleanup_verified(failed)
    assert not (owner.directory(failed) / "completed.json").exists()
    original_path.write_bytes(original)
    successful = attempt_for(query)
    result = owner.execute(successful, source, policy, policy_revision=1, library=library)
    assert result["view"]["preparation_id"] == successful.job_id.hex
    assert owner.cleanup_verified(successful)


def test_expired_individual_deadline_never_starts_a_document_worker(retained, owner):  # noqa: F811
    query, source, policy, library, _workspace = retained
    attempt = replace(attempt_for(query), deadline=datetime.now(UTC) - timedelta(seconds=1))
    with pytest.raises(DocumentExecutionError, match="deadline_exceeded"):
        owner.execute(attempt, source, policy, policy_revision=1, library=library)
    receipt = json.loads((owner.directory(attempt) / "process.json").read_bytes())
    assert receipt["job_empty"] and receipt["deadline_expired"] and not receipt["worker_started"]
    assert owner.cleanup_verified(attempt)
    assert not (owner.directory(attempt) / "started.json").exists()

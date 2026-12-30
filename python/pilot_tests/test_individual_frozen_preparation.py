"""Explicitly supplied frozen Individual worker, never an installed service."""

import base64
import json
import os
from copy import deepcopy
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path

import pytest

from book_builder.document_preparation import read_preparation
from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError
from book_builder.service.individual_documents import prepare_individual
from book_builder.service.individual_results import individual_preparation_result
from pilot_tests.test_document_worker_lifetime import HOST
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401
from pilot_tests.test_individual_native_preparation import attempt_for


@pytest.fixture
def frozen_owner(tmp_path):
    supplied = os.environ.get("COMPANION_FROZEN_DOCUMENT_WORKER")
    if not supplied:
        pytest.skip("Explicit verified frozen document worker required")
    executable = Path(supplied)
    assert executable.is_absolute() and executable.resolve(strict=True) == executable and executable.is_file()
    assert os.name == "nt" and HOST.is_file(), "Built native Windows document host required"
    workspace = tmp_path / "native"
    workspace.mkdir()
    owner = DocumentExecution(HOST, executable, workspace)
    try:
        yield owner
    finally:
        owner.close()


def normalized_capture(captured):
    """Map only fresh owned paths/IDs, after separately verifying original bytes."""
    captured = deepcopy(captured)
    paths = {}
    for index, row in enumerate(captured["drawing_resources"]["files"]):
        paths[row["path"]] = f"retained-drawing-{index}"
        row["path"] = paths[row["path"]]
        row["source"] = f"selected-original-{index}"
        row["artifact"]["artifact_id"] = f"drawing-identity-{index}"
    for packet in captured["packets"]:
        packet["drawing"]["files"] = [paths[path] for path in packet["drawing"]["files"]]
    captured["output_dir"] = "owned-output"
    return captured


def test_frozen_individual_preserves_source_capture_and_reopened_cleanup(retained, frozen_owner):  # noqa: F811
    query, source, policy, library, workspace = retained
    before = sha256((source.directory / "snapshot.db").read_bytes()).hexdigest()
    attempt = attempt_for(query)
    source_prepared = prepare_individual(
        query, source, policy, library, preparation_id=attempt.job_id, policy_revision=1, directory=workspace
    )
    expected = read_preparation(source_prepared["resource"])
    result = frozen_owner.execute(attempt, source, policy, policy_revision=1, library=library)
    assert individual_preparation_result(json.dumps(result).encode(), attempt.job_id, query=query) == result
    actual = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
    assert [Path(row["path"]).read_bytes() for row in expected["drawing_resources"]["files"]] == [
        Path(row["path"]).read_bytes() for row in actual["drawing_resources"]["files"]
    ]
    assert normalized_capture(actual) == normalized_capture(expected)
    assert sha256((source.directory / "snapshot.db").read_bytes()).hexdigest() == before
    receipt = json.loads((frozen_owner.directory(attempt) / "process.json").read_bytes())
    assert receipt["job_empty"] and receipt["exit_code"] == 0 and not receipt["forced_stop"]
    assert frozen_owner.cleanup_verified(attempt)
    reopened = DocumentExecution(HOST, frozen_owner.executable, frozen_owner.workspace)
    try:
        assert reopened.cleanup_verified(attempt)
    finally:
        reopened.close()


def test_frozen_individual_rejects_changed_original_with_verified_cleanup(retained, frozen_owner):  # noqa: F811
    query, source, policy, library, _workspace = retained
    record = next(row for row in library.metadata()["files"] if row["itemId"] == "drawing-b")
    (library.directory / record["storageKey"]).write_bytes(b"synthetic unavailable original")
    attempt = attempt_for(query)
    with pytest.raises(DocumentExecutionError, match="preparation_failed"):
        frozen_owner.execute(attempt, source, policy, policy_revision=1, library=library)
    assert frozen_owner.cleanup_verified(attempt)
    assert not (frozen_owner.directory(attempt) / "completed.json").exists()


def test_frozen_unconfigured_library_preserves_drawing_warning(retained, frozen_owner):  # noqa: F811
    query, source, policy, _library, _workspace = retained
    query = type(query).model_validate_json(json.dumps(query.model_dump(mode="json") | {"library": None}))
    attempt = attempt_for(query)
    result = frozen_owner.execute(attempt, source, policy, policy_revision=1)
    assert result["view"]["missing_drawings"] == ["COMP", "UTLN-TEST"]
    assert [row["reason"] for row in result["view"]["drawing_problems"]] == ["root_unavailable", "root_unavailable"]
    assert frozen_owner.cleanup_verified(attempt)


def test_expired_frozen_individual_never_starts(retained, frozen_owner):  # noqa: F811
    query, source, policy, library, _workspace = retained
    attempt = replace(attempt_for(query), deadline=datetime.now(UTC) - timedelta(seconds=1))
    with pytest.raises(DocumentExecutionError, match="deadline_exceeded"):
        frozen_owner.execute(attempt, source, policy, policy_revision=1, library=library)
    assert frozen_owner.cleanup_verified(attempt)
    assert not (frozen_owner.directory(attempt) / "started.json").exists()

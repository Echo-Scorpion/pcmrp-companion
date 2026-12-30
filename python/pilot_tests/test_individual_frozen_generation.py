"""Actual frozen retained generation, with originals compared to shared Documents."""

import json
import shutil
import subprocess
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

import pytest
from pypdf import PdfReader

from book_builder.document_artifact import read_verified_pdf
from book_builder.service.document_execution import DocumentExecution, DocumentExecutionError
from book_builder.service.individual_documents import generate_individual
from pilot_tests.test_document_worker_lifetime import HOST
from pilot_tests.test_individual_document_inputs import retained as retained
from pilot_tests.test_individual_frozen_preparation import frozen_owner as frozen_owner
from pilot_tests.test_individual_generation import native_generation


def rendered_page_digest(renderer, path):
    result = subprocess.run(
        [renderer, "-r", "150", "-"], input=path.read_bytes(), capture_output=True, check=True, timeout=45
    )
    assert result.stdout.startswith(b"P6\n"), "The renderer must return the packet's page pixels"
    return sha256(result.stdout).hexdigest()


def test_frozen_generation_preserves_retained_packet_pages_and_reopened_cleanup(
    retained,  # noqa: F811
    frozen_owner,  # noqa: F811
    tmp_path,
):
    preparation, attempt, payload, _ = native_generation(frozen_owner, retained)
    _query, source, _policy, library, _workspace = retained
    # Disposable fixture publications become unavailable after preparation.
    (source.directory / "snapshot.db").unlink()
    for original in library.metadata()["files"]:
        (library.directory / original["storageKey"]).unlink()
    result = frozen_owner.execute(
        attempt, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=preparation
    )
    source_root = tmp_path / "source-render"
    source_root.mkdir()
    expected = generate_individual(attempt, payload, origin=frozen_owner.directory(preparation), directory=source_root)
    root = frozen_owner.directory(attempt)
    assert [(row["part_number"], row["qty"]) for row in result["packets"]] == [("UTLN-TEST", 3), ("COMP", 4)]
    for actual, reference in zip((result, *result["packets"]), (expected, *expected["packets"]), strict=True):
        actual_path = root / actual["relative_path"]
        reference_path = source_root / reference["relative_path"]
        read_verified_pdf(str(actual_path), actual["artifact"])
        read_verified_pdf(str(reference_path), reference["artifact"])
        assert actual["artifact"]["page_sizes"] == reference["artifact"]["page_sizes"]
        actual_pages, reference_pages = PdfReader(actual_path).pages, PdfReader(reference_path).pages
        assert [page.extract_text() for page in actual_pages] == [page.extract_text() for page in reference_pages]
        actual_commands = [page.get_contents().get_data() for page in actual_pages]
        reference_commands = [page.get_contents().get_data() for page in reference_pages]
        if actual_commands != reference_commands:
            # PDF generators may select different fonts between text blocks that paint no glyphs.
            renderer = shutil.which("pdftoppm")
            assert renderer, "Install Poppler to verify the pixels when packet drawing instructions differ"
            assert rendered_page_digest(renderer, actual_path) == rendered_page_digest(renderer, reference_path)
    assert frozen_owner.cleanup_verified(attempt)
    reopened = DocumentExecution(HOST, frozen_owner.executable, frozen_owner.workspace)
    try:
        assert reopened.cleanup_verified(attempt)
        assert not reopened.cleanup_verified(replace(attempt, boot_id=uuid4()))
    finally:
        reopened.close()


@pytest.mark.parametrize("failure", ["warnings", "deadline"])
def test_frozen_generation_rejection_retains_empty_job_and_no_completion(
    retained,  # noqa: F811
    frozen_owner,  # noqa: F811
    failure,
):
    preparation, attempt, payload, prepared = native_generation(frozen_owner, retained)
    if failure == "warnings":
        assert prepared["view"]["warning_ids"]
        attempt = replace(attempt, command=attempt.command.model_copy(update={"accepted_warning_ids": ()}))
    else:
        attempt = replace(attempt, deadline=datetime.now(UTC) - timedelta(seconds=1))
    with pytest.raises(
        DocumentExecutionError, match="warnings_changed" if failure == "warnings" else "deadline_exceeded"
    ):
        frozen_owner.execute(
            attempt, None, None, policy_revision=1, retained_preparation=payload, preparation_attempt=preparation
        )
    root = frozen_owner.directory(attempt)
    assert frozen_owner.cleanup_verified(attempt) and not (root / "completed.json").exists()
    assert not list(root.rglob("originals/*.pdf"))
    receipt = json.loads((root / "process.json").read_bytes())
    assert receipt["job_empty"]
    if failure == "deadline":
        assert receipt["deadline_expired"] and not receipt["worker_started"]
        assert not (root / "started.json").exists()

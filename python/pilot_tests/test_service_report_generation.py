"""Owned Report work reuses canonical tables and immutable generation inputs."""

import json
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from pypdf import PdfReader

from book_builder.document_artifact import read_verified_pdf
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.document_protocol import DocumentWork, encode_work
from book_builder.service.document_worker import managed_preparation
from book_builder.service.report_documents import ReportWorkError, calculate_table, generate_report, prepare_report
from book_builder.service.report_work import CalculateReportTable, GenerateReport
from pcmrp.source_generation import PreparedSourceGeneration
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_report_document_inputs import retained as retained
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import coordinator, request
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change
from pilot_tests.test_source_publication import generation


@pytest.fixture
def generation_work(retained):  # noqa: F811
    attempt, source, policy, root, _ = retained
    result = managed_preparation(prepare_report(attempt, source, policy, policy_revision=1, directory=root), root)
    original = json.dumps(result, separators=(",", ":")).encode()
    command = GenerateReport(
        command_id=uuid4(),
        generation_id=attempt.command.generation_id,
        policy_revision=1,
        business_date=attempt.command.business_date,
        preparation_id=attempt.job_id,
        preparation_result_sha256=sha256(original).hexdigest(),
        accepted_warning_ids=tuple(result["view"]["warning_ids"]),
    )
    return replace(attempt, job_id=uuid4(), attempt_id=uuid4(), command=command), original, result


def test_owned_table_preserves_canonical_visible_rows(retained):  # noqa: F811
    attempt, source, policy, root, expected = retained
    table = CalculateReportTable(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=attempt.command.business_date,
        sales_order=("SO1",),
    )
    result = calculate_table(replace(attempt, command=table), source, policy, policy_revision=1, directory=root)
    assert result["view"]["items"] == expected["items"]
    assert result["view"]["table_id"] == expected["table_id"]
    assert result["view"]["planning"]["writes_permitted"] is False


def test_retained_generation_has_no_fresh_source_or_sql_capability(generation_work, tmp_path, monkeypatch):
    attempt, original, prepared = generation_work
    root = tmp_path / "render"
    root.mkdir()

    def forbidden(*args, **kwargs):
        pytest.fail("Retained generation attempted fresh data access")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    monkeypatch.setattr(PreparedSourceGeneration, "open_reader", forbidden)
    work = DocumentWork.model_validate_json(
        encode_work(attempt, None, None, policy_revision=1, retained_preparation=original)
    )
    assert work.generation is None and work.policy is None and work.attempt() == attempt
    result = generate_report(attempt, original, directory=root)
    path = root / result["relative_path"]
    data = read_verified_pdf(str(path), result["artifact"])
    assert result["source"] == prepared["view"]["source"]
    assert result["preparation_id"] == attempt.command.preparation_id.hex
    assert path.name == result["artifact"]["artifact_id"] + ".pdf"
    text = "\n".join(page.extract_text() for page in PdfReader(path).pages)
    assert "COMP" in text and "7" in text
    rendered = [p for p in root.glob("*/*.pdf") if p != path]
    assert len(rendered) == 1 and rendered[0].read_bytes() == data
    assert (root / "operations.db").is_file()
    assert sha256(original).hexdigest() == attempt.command.preparation_result_sha256


def test_changed_retained_bytes_are_rejected_before_output(generation_work, tmp_path):
    attempt, original, _ = generation_work
    with pytest.raises(ReportWorkError, match="preparation_unavailable"):
        before = set(tmp_path.iterdir())
        generate_report(attempt, original + b" ", directory=tmp_path)
    assert set(tmp_path.iterdir()) == before


def test_changed_warning_acknowledgement_is_a_finite_failed_delivery(generation_work, tmp_path):
    attempt, original, prepared = generation_work
    accepted = () if prepared["view"]["warning_ids"] else (attempt.command.preparation_id.hex + ":source",)
    command = attempt.command.model_copy(update={"accepted_warning_ids": accepted})
    with pytest.raises(ReportWorkError, match="warnings_changed"):
        generate_report(replace(attempt, command=command), original, directory=tmp_path)
    assert not list(tmp_path.rglob("*.pdf")) and (tmp_path / "operations.db").is_file()


def test_original_flush_failure_cannot_publish_worker_completion(generation_work, tmp_path, monkeypatch):
    import os

    from book_builder.service.document_worker import run

    attempt, original, _ = generation_work
    root = tmp_path / attempt.instance_id.hex / attempt.attempt_id.hex
    root.mkdir(parents=True)
    payload = encode_work(attempt, None, None, policy_revision=1, retained_preparation=original)
    (root / "request.json").write_bytes(payload)
    flush = os.fsync
    failures = []

    def fail_original(descriptor):
        opened = os.fstat(descriptor)
        for path in (root / "originals").glob("*.pdf"):
            if path.stat().st_ino == opened.st_ino:
                failures.append(path)
                raise OSError("Synthetic original flush failure")
        flush(descriptor)

    monkeypatch.setattr(os, "fsync", fail_original)
    assert run(root, sha256(payload).hexdigest()) == 1
    assert len(failures) == 1 and not (root / "completed.json").exists()
    assert json.loads((root / "failed.json").read_bytes())["error"] == "generation_failed"


def test_source_becoming_stale_requires_a_new_review(generation_work, tmp_path, monkeypatch):
    import base64

    from pcmrp.snapshot import SnapshotManager

    attempt, _, prepared = generation_work
    captured = json.loads(base64.b64decode(prepared["resource"]["data_base64"], validate=True))
    captured["view"]["source"]["is_stale"] = False
    captured["planning"]["freshness"]["is_stale"] = False
    captured["view"]["warning_ids"] = []
    data = json.dumps(captured).encode()
    prepared["view"] = captured["view"]
    prepared["resource"].update(
        sha256=sha256(data).hexdigest(), byte_length=len(data), data_base64=base64.b64encode(data).decode()
    )
    original = json.dumps(prepared).encode()
    command = attempt.command.model_copy(
        update={"preparation_result_sha256": sha256(original).hexdigest(), "accepted_warning_ids": ()}
    )
    monkeypatch.setattr(SnapshotManager, "source_is_stale", classmethod(lambda cls, stamp: True))
    with pytest.raises(ReportWorkError, match="source_now_stale"):
        generate_report(replace(attempt, command=command), original, directory=tmp_path)
    assert not list(tmp_path.rglob("*.pdf"))


def test_native_generation_verifies_the_original_after_empty_job(generation_work, tmp_path, monkeypatch):
    import sys

    attempt, original, _ = generation_work
    workspace = tmp_path / "native"
    workspace.mkdir()
    owner = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    try:

        def forbidden(*args, **kwargs):
            pytest.fail("PDF parsing escaped the native Job into the coordinator")

        with monkeypatch.context() as patch:
            patch.setattr("book_builder.document_artifact._page_sizes", forbidden)
            result = owner.execute(attempt, None, None, policy_revision=1, retained_preparation=original)
        root = owner.directory(attempt)
        assert owner.cleanup_verified(attempt)
        assert read_verified_pdf(str(root / result["relative_path"]), result["artifact"])
        receipt = json.loads((root / "process.json").read_bytes())
        assert receipt["operation"] == "generate" and receipt["job_empty"] and receipt["exit_code"] == 0
    finally:
        owner.close()


def test_enrolled_queue_runs_table_preparation_and_retained_generation_once(reports, tmp_path, monkeypatch):  # noqa: F811
    from uuid import UUID

    from book_builder.service.policy import PolicyService
    from pilot_tests.test_source_publication import INSTANCE

    with coordinator(reports, tmp_path) as (service, execution), service.worker():
        command = request(reports)
        table = CalculateReportTable(
            command_id=uuid4(),
            generation_id=command.generation_id,
            policy_revision=1,
            business_date=command.business_date,
            sales_order=command.sales_order,
        )
        queued_table = service.admit(OPERATOR, table)
        prepared = service.admit(OPERATOR, command)
        assert service.step() and service.read(OPERATOR, queued_table.job_id).state == "completed"
        assert service.result(OPERATOR, queued_table.job_id)["view"]["table_id"] == command.table_id
        assert service.step() and service.read(OPERATOR, prepared.job_id).state == "completed"
        basis, digest = service.preparation_basis(OPERATOR, prepared.job_id)
        reviewed = service.reviewed(OPERATOR, prepared.job_id)
        replacement = generation(reports[3], stock=-8)
        reports[1].publish(replacement, expected_generation=command.generation_id)
        PolicyService(reports[5], source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
        render = GenerateReport(
            command_id=uuid4(),
            generation_id=basis.generation_id,
            policy_revision=basis.policy_revision,
            business_date=basis.business_date,
            preparation_id=basis.job_id,
            preparation_result_sha256=digest,
            accepted_warning_ids=tuple(reviewed["warning_ids"]),
        )
        job = service.admit(OPERATOR, render)

        def forbidden(*args, **kwargs):
            pytest.fail("Generation attempted to select a source or policy")

        monkeypatch.setattr(service._sources, "retained", forbidden)
        monkeypatch.setattr(service._policies, "retained_values", forbidden)
        assert service.step()
        completed = service.read(OPERATOR, job.job_id)
        assert completed.state == "completed" and completed.operation == "generate"
        result = service.result(OPERATOR, job.job_id)
        originals = list(execution.workspace.glob("*/*/originals/*.pdf"))
        assert len(originals) == 1
        assert read_verified_pdf(str(originals[0]), result["artifact"])
        assert service.admit(OPERATOR, render) == completed
        assert not service.step() and len(list(execution.workspace.glob("*/*/process.json"))) == 3

"""A completed Book may reuse only the exact owner's already verified first page."""

import json
from datetime import date
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest
from psycopg import sql

from book_builder.service import book_documents, book_results, document_execution, report_jobs
from book_builder.service.book_api import BookPreparationView
from book_builder.service.book_components import BookComponentQuery
from book_builder.service.book_documents import prepare_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.book_results import managed_book_preparation
from book_builder.service.policy import PolicyService
from book_builder.service.report_jobs import ReportJobs
from book_builder.service.report_work import PrepareBook
from book_builder.service.store import Forbidden, StoreConflict
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from tests.test_source_generation import INSTANCE


@pytest.fixture
def book(reports, tmp_path):  # noqa: F811
    jobs, _, source, _, owner, db = reports
    query = BookPreparationQuery(
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date.fromisoformat(planning_as_of_date()),
        library=None,
        sales_order=("SO1",),
        sections=BookSections(checklist=False, production_orders_report=True),
    )
    command = PrepareBook(command_id=uuid4(), **query.model_dump())
    job = jobs.admit(OPERATOR, command)
    attempt = jobs.claim(boot_id=uuid4())
    policy = PolicyService(db, source_instance=UUID(INSTANCE)).retained_values(1)
    directory = tmp_path / "book"
    directory.mkdir()
    prepared = prepare_book(
        query, source, policy, None, preparation_id=job.job_id, policy_revision=1, directory=directory, templates=None
    )
    payload = json.dumps(managed_book_preparation(prepared, query, directory)).encode()
    return jobs, attempt, payload, owner, db


def test_overlapping_decode_is_bound_to_final_bytes_and_checks_originals_after_exit(book, tmp_path, monkeypatch):
    _, attempt, payload, _, _ = book
    root = tmp_path / "book"
    digest = "a" * 64
    receipt = {
        "schema": "companion-report-completed-2",
        **document_execution._identity(attempt, digest),
        "result": json.loads(payload),
    }
    raw = json.dumps(receipt).encode()
    path = root / "completed.json"
    path.write_bytes(raw)
    decoded = document_execution._DecodedBook.decode(raw, attempt, digest)
    decode = Mock(wraps=book_results.book_preparation_result)
    originals = Mock(wraps=book_documents.verify_book_resources)
    monkeypatch.setattr(book_results, "book_preparation_result", decode)
    monkeypatch.setattr(book_documents, "verify_book_resources", originals)
    assert document_execution._completed(root, attempt, digest, decoded_book=decoded) == receipt["result"]
    decode.assert_not_called()
    originals.assert_called_once()
    originals.side_effect = ValueError("original changed")
    with pytest.raises(ValueError, match="original changed"):
        document_execution._completed(root, attempt, digest, decoded_book=decoded)
    with pytest.raises(ValueError, match="identity differs"):
        document_execution._completed(root, attempt, "b" * 64, decoded_book=decoded)
    receipt["result"]["resource"]["sha256"] = "f" * 64
    path.write_bytes(json.dumps(receipt).encode())
    with pytest.raises(ValueError, match="capture bytes differ"):
        document_execution._completed(root, attempt, digest, decoded_book=decoded)
    decode.assert_called_once()


def test_book_review_identifies_the_selected_library_without_leaking_the_private_capture(monkeypatch):
    selection = {"resource_id": str(uuid4()), "generation_id": "a" * 64}
    result = {"view": {"warning_ids": []}, "basis": {"library": selection, "policy_revision": 7}}
    capture = {"templates": ["private"]}
    monkeypatch.setattr(report_jobs, "confirmed_book_preparation", Mock(return_value=(result, b"", capture)))
    view, retained = report_jobs._book_review_capture(b"", uuid4(), Mock())
    assert retained is capture
    assert view == {"warning_ids": [], "library": selection}
    assert result["view"] == {"warning_ids": []}


def test_first_page_reuses_verified_completion_and_reopens_identically(book, monkeypatch):
    jobs, attempt, payload, owner, db = book
    job_id = attempt.job_id
    decode = Mock(wraps=book_results.book_preparation_result)
    monkeypatch.setattr(book_results, "book_preparation_result", decode)
    page = BookComponentQuery()
    jobs.finish(attempt, result=payload, cleanup_verified=True)
    decode.assert_called_once()
    assert decode.call_args.kwargs["query"].sales_order == ("SO1",)
    decode.reset_mock()
    expected = jobs.book_review(OPERATOR, job_id, page)
    decode.assert_not_called()
    assert json.loads(expected)["components"]["rows"][0]["part_number"] == "COMP"
    assert json.loads(expected)["library"] is None
    assert BookPreparationView.model_validate_json(expected).library is None
    with pytest.raises(KeyError):
        jobs.book_review(ADMIN, job_id, page)
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        jobs.book_review(OPERATOR, job_id, page)
    owner.execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(StoreConflict):
        ReportJobs(db, source_instance=uuid4()).book_review(OPERATOR, job_id, page)
    decode.assert_not_called()
    assert ReportJobs(db, source_instance=UUID(INSTANCE)).book_review(OPERATOR, job_id, page) == expected
    assert json.loads(jobs.book_review(OPERATOR, job_id, None))["components"] is None
    assert decode.call_count == 2
    owner.execute("UPDATE companion_service.report_jobs SET boot_id=%s WHERE job_id=%s", (uuid4(), job_id))
    assert jobs.book_review(OPERATOR, job_id, page) == expected
    assert decode.call_count == 3


@pytest.mark.parametrize("field", ["result", "request"])
def test_replaced_result_or_request_cannot_reuse_the_verified_page(book, field, monkeypatch):
    jobs, attempt, payload, owner, _ = book
    jobs.finish(attempt, result=payload, cleanup_verified=True)
    assert jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())
    decode = Mock(wraps=book_results.book_preparation_result)
    monkeypatch.setattr(book_results, "book_preparation_result", decode)
    original_digest = owner.execute(
        f"SELECT {field}_sha256 FROM companion_service.report_jobs WHERE job_id=%s", (attempt.job_id,)
    ).fetchone()[0]
    owner.execute(
        f"UPDATE companion_service.report_jobs SET {field}={field} || ' '::bytea,"
        f"{field}_sha256=sha256({field} || ' '::bytea) WHERE job_id=%s",
        (attempt.job_id,),
    )
    assert jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())
    decode.assert_called_once()
    # Inject corruption below PostgreSQL's checksum guard in the disposable fixture.
    [guard] = owner.execute(
        "SELECT conname FROM pg_constraint WHERE conrelid='companion_service.report_jobs'::regclass "
        "AND pg_get_constraintdef(oid) LIKE %s",
        (f"%sha256({field})%",),
    ).fetchone()
    owner.execute(sql.SQL("ALTER TABLE companion_service.report_jobs DROP CONSTRAINT {}").format(sql.Identifier(guard)))
    owner.execute(
        f"UPDATE companion_service.report_jobs SET {field}_sha256=%s WHERE job_id=%s",
        (original_digest, attempt.job_id),
    )
    with pytest.raises(StoreConflict, match="integrity differs"):
        jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())


def test_projection_size_limit_preserves_book_and_public_page(book, monkeypatch):
    jobs, attempt, payload, _, _ = book
    monkeypatch.setattr(report_jobs, "MAX_CACHED_BOOK_PAGE", 1)
    assert jobs.finish(attempt, result=payload, cleanup_verified=True).state == "completed"
    with monkeypatch.context() as patch:
        decode = Mock(wraps=book_results.book_preparation_result)
        patch.setattr(book_results, "book_preparation_result", decode)
        assert jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())
        decode.assert_called_once()


def test_rolled_back_or_uncertain_completion_exposes_no_page(book, monkeypatch):
    jobs, attempt, payload, _, _ = book
    with monkeypatch.context() as patch:
        patch.setattr(report_jobs, "_history", Mock(side_effect=RuntimeError("injected journal failure")))
        with pytest.raises(RuntimeError, match="journal failure"):
            jobs.finish(attempt, result=payload, cleanup_verified=True)
    assert jobs.read(OPERATOR, attempt.job_id).state == "running"
    with pytest.raises(KeyError):
        jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())
    assert jobs.finish(attempt, result=payload, cleanup_verified=False).state == "uncertain"
    with pytest.raises(KeyError):
        jobs.book_review(OPERATOR, attempt.job_id, BookComponentQuery())
    assert jobs._book_page is None

"""Real per-operator Book history against a test-owned, loopback PostgreSQL instance."""

import json
from datetime import date
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.api_contract import DocumentNotFound, ServiceContext
from book_builder.service.book_api import execute_book
from book_builder.service.book_documents import prepare_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.book_results import generate_book, managed_book_preparation
from book_builder.service.report_work import GenerateBook, PrepareBook
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_database as service_database
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline


@pytest.fixture(scope="module")
def service_cluster(tmp_path_factory):
    with _owned_postgres(tmp_path_factory, kind="service", initialization_seconds=180) as cluster:
        yield cluster


def _status(reports, actor, job_id, **options):
    context = ServiceContext(instance_id=str(reports[5].instance_id), actor_sid=actor.sid)
    request = SimpleNamespace(path="/books/job-status", body=json.dumps({"job_id": job_id.hex, **options}).encode())
    code, response = execute_book(reports[0], actor, context, request)
    assert code == 200
    return response


def _prepare(reports, actor, origin, **choices):
    jobs, _, source, *_ = reports
    query = BookPreparationQuery(
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date.fromisoformat(planning_as_of_date()),
        library=None,
        sales_order=("SO1",),
        forced_work_order_part_numbers=("COMP",),
        sections=BookSections(checklist=False, production_orders_report=True, **choices),
    )
    job = jobs.admit(actor, PrepareBook(command_id=uuid4(), **query.model_dump()))
    attempt = jobs.claim(boot_id=uuid4())
    assert attempt.job_id == job.job_id
    origin.mkdir()
    review = prepare_book(
        query, source, baseline(), None, preparation_id=job.job_id, policy_revision=1, directory=origin, templates=None
    )
    payload = json.dumps(managed_book_preparation(review, query, origin)).encode()
    jobs.finish(attempt, result=payload, cleanup_verified=True)
    return job, query, payload, review


@pytest.fixture
def book_jobs(reports, tmp_path):
    jobs = reports[0]
    origin = tmp_path / "prepare"
    job, query, payload, review = _prepare(reports, ADMIN, origin)
    generation = GenerateBook(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=query.policy_revision,
        business_date=query.business_date,
        preparation_id=job.job_id,
        preparation_result_sha256=sha256(payload).hexdigest(),
        accepted_warning_ids=tuple(review["view"]["warning_ids"]),
        delivery_mode="pdf",
    )
    pdf = jobs.admit(ADMIN, generation)
    attempt = jobs.claim(boot_id=uuid4())
    assert attempt.job_id == pdf.job_id
    output = tmp_path / "generate"
    output.mkdir()
    result = generate_book(attempt, payload, origin=origin, directory=output)
    jobs.finish(attempt, result=json.dumps(result).encode(), cleanup_verified=True)
    return reports, job.job_id, pdf.job_id


def test_retained_combined_book_keeps_measured_sections_outside_the_native_print_receipt(book_jobs):
    reports, _, pdf = book_jobs
    receipt = _status(reports, ADMIN, pdf)
    [original] = receipt["delivery"]["originals"]
    assert set(original) == {"artifact", "section_names", "staple"}
    counts = receipt["section_page_counts"]
    assert len(counts) == len(original["section_names"])
    assert sum(counts) == original["artifact"]["page_count"]
    assert _status(reports, ADMIN, pdf) == receipt


def test_book_inspection_rechecks_both_owners_and_leaves_the_original_alone(book_jobs, tmp_path):
    service, first, pdf = book_jobs
    original = _status(service, ADMIN, pdf)
    saved = _status(service, ADMIN, first, components={})
    assert "inspection" not in saved["reviewed"]
    units = _status(service, ADMIN, first, inspection={"kind": "units"})["reviewed"]
    assert "components" not in units
    assert units["inspection"]["units"][0]["part_number"] == "UTLN-TEST"
    forces = _status(service, ADMIN, first, inspection={"kind": "forces"})["reviewed"]
    assert forces["inspection"]["rows"][0]["part_number"] == "COMP"
    current, *_ = _prepare(service, ADMIN, tmp_path / "second", shipout=False)
    comparison = {"kind": "changes", "compare_to": current.job_id.hex}
    diff = _status(service, ADMIN, first, inspection=comparison)["reviewed"]["inspection"]
    assert diff["compare_to"] == current.job_id.hex
    assert any(row["label"] == "Shipout" and row["current"] is None for row in diff["rows"])
    other, *_ = _prepare(service, OPERATOR, tmp_path / "another")
    for unavailable in (other.job_id, pdf, uuid4()):
        with pytest.raises(DocumentNotFound):
            _status(service, ADMIN, first, inspection={"kind": "changes", "compare_to": unavailable.hex})
    with pytest.raises(DocumentNotFound):
        _status(service, OPERATOR, first, inspection={"kind": "units"})
    assert _status(service, ADMIN, first, components={}) == saved
    assert _status(service, ADMIN, pdf) == original

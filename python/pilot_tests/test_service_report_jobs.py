"""One enrolled Report capacity and claim across all operation kinds."""

from uuid import UUID, uuid4

import psycopg
import pytest

from book_builder.service.report_jobs import ReportCapacity, ReportConflict, ReportJobs
from book_builder.service.report_work import CalculateReportTable, GenerateReport, PrepareReport
from pilot_tests.test_report_preparations import prepared as preparation_result
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import request as preparation
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from tests.test_source_generation import INSTANCE


def requests(context):
    prepared = PrepareReport.model_validate_json(preparation(context).model_dump_json())
    table = CalculateReportTable(
        command_id=uuid4(),
        generation_id=prepared.generation_id,
        policy_revision=prepared.policy_revision,
        business_date=prepared.business_date,
        sales_order=prepared.sales_order,
    )
    return table, prepared


def test_generation_admission_binds_completed_preparation_to_its_person_and_bytes(reports):  # noqa: F811
    jobs = reports[0]
    _, command = requests(reports)
    prepared = jobs.admit(OPERATOR, command)
    attempt = jobs.claim(boot_id=uuid4())
    jobs.finish(attempt, result=preparation_result(attempt), cleanup_verified=True)
    basis, digest = jobs.preparation_basis(OPERATOR, prepared.job_id)
    render = GenerateReport(
        command_id=uuid4(),
        generation_id=basis.generation_id,
        policy_revision=basis.policy_revision,
        business_date=basis.business_date,
        preparation_id=basis.job_id,
        preparation_result_sha256=digest,
    )
    with pytest.raises(KeyError):
        jobs.preparation_basis(ADMIN, prepared.job_id)
    for actor, candidate in (
        (ADMIN, render),
        (OPERATOR, render.model_copy(update={"preparation_result_sha256": "f" * 64})),
        (OPERATOR, render.model_copy(update={"generation_id": "e" * 64})),
        (OPERATOR, render.model_copy(update={"preparation_id": uuid4()})),
    ):
        with pytest.raises(ReportConflict, match="preparation_unavailable"):
            jobs.admit(actor, candidate)
    admitted = jobs.admit(OPERATOR, render)
    assert admitted.operation == "generate" and jobs.admit(OPERATOR, render) == admitted
    claim = jobs.claim(boot_id=uuid4())
    assert jobs.retained_preparation(claim) == preparation_result(attempt)
    jobs.finish(claim, error="generation_failed", cleanup_verified=True)


def test_table_and_preparation_share_eight_occupied_slots_and_one_attempt(reports):  # noqa: F811
    jobs = ReportJobs(reports[5], source_instance=UUID(INSTANCE))
    table, prepared = requests(reports)
    admitted = jobs.admit(OPERATOR, table)
    queued = [jobs.admit(OPERATOR, prepared.model_copy(update={"command_id": uuid4()})) for _ in range(7)]
    assert admitted.operation == "table" and all(job.operation == "prepare" for job in queued)
    with pytest.raises(ReportCapacity):
        jobs.admit(OPERATOR, table.model_copy(update={"command_id": uuid4()}))
    assert jobs.admit(OPERATOR, table) == admitted
    attempt = jobs.claim(boot_id=uuid4())
    assert attempt.job_id == admitted.job_id and attempt.operation == "table"
    assert jobs.claim(boot_id=uuid4()) is None
    jobs.finish(attempt, error="cleanup_unverified", cleanup_verified=False)
    assert ReportJobs(reports[5], source_instance=UUID(INSTANCE)).outstanding() == attempt
    assert not jobs.reconcile(attempt, cleanup_verified=False)
    with pytest.raises(ReportCapacity):
        jobs.admit(OPERATOR, table.model_copy(update={"command_id": uuid4()}))
    assert jobs.reconcile(attempt, cleanup_verified=True)
    following = jobs.claim(boot_id=uuid4())
    assert following.operation == "prepare" and following.job_id == queued[0].job_id
    jobs.finish(following, error="preparation_failed", cleanup_verified=True)


def test_cross_operation_command_reuse_conflicts_and_errors_stay_typed(reports):  # noqa: F811
    jobs = ReportJobs(reports[5], source_instance=UUID(INSTANCE))
    table, prepared = requests(reports)
    jobs.admit(OPERATOR, table)
    changed = prepared.model_copy(update={"command_id": table.command_id})
    with pytest.raises(ReportConflict, match="changed_command"):
        jobs.admit(OPERATOR, changed)
    attempt = jobs.claim(boot_id=uuid4())
    with pytest.raises(ValueError, match="termination"):
        jobs.finish(attempt, error="generation_failed", cleanup_verified=True)
    assert jobs.read(OPERATOR, attempt.job_id).state == "running"
    jobs.finish(attempt, error="table_failed", cleanup_verified=True)
    assert jobs.read(OPERATOR, attempt.job_id).state == "failed"


def test_database_itself_refuses_two_active_kinds_and_runtime_cannot_rewrite_operation(reports):  # noqa: F811
    jobs = ReportJobs(reports[5], source_instance=UUID(INSTANCE))
    table, prepared = requests(reports)
    jobs.admit(OPERATOR, table)
    second = jobs.admit(OPERATOR, prepared)
    attempt = jobs.claim(boot_id=uuid4())
    with pytest.raises(psycopg.errors.UniqueViolation):
        reports[4].execute(
            "UPDATE companion_service.report_jobs SET state='running',attempt_id=%s,boot_id=%s,deadline=%s WHERE job_id=%s",
            (uuid4(), uuid4(), attempt.deadline, second.job_id),
        )
    with reports[5].connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
        connection.execute(
            "UPDATE companion_service.report_jobs SET operation='generate' WHERE job_id=%s", (attempt.job_id,)
        )
    assert jobs.outstanding() == attempt
    jobs.finish(attempt, error="table_failed", cleanup_verified=True)

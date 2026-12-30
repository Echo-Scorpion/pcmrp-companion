"""Real enrolled PostgreSQL admission; no operational inputs or native launch."""

import base64
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, replace
from datetime import date, timedelta
from hashlib import sha256
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from pydantic import ValidationError

from book_builder.document_preparation import report_content_request
from book_builder.service.policy import PolicyService
from book_builder.service.report_jobs import (
    ReportCapacity,
    ReportConflict,
    ReportJobs,
)
from book_builder.service.report_work import QUEUE_CAPACITY, PrepareReport
from book_builder.service.source_publication import SourcePublications
from book_builder.service.store import Forbidden, StoreConflict
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE


@pytest.fixture
def reports(service_database, service_cluster, tmp_path):  # noqa: F811
    root = tmp_path / "generations"
    root.mkdir()
    sources = SourcePublications(service_database, generations=root, source_instance=UUID(INSTANCE))
    first = generation(root, stock=-2)
    sources.publish(first, expected_generation=None)
    with psycopg.connect(
        make_conninfo(service_cluster.conninfo, dbname="pcmrp_service_" + service_database.instance_id.hex),
        autocommit=True,
    ) as owner:
        owner.execute("INSERT INTO companion_service.principals VALUES (%s,'Operator',true)", (OPERATOR.sid,))
        yield (
            ReportJobs(service_database, source_instance=UUID(INSTANCE)),
            sources,
            first,
            root,
            owner,
            service_database,
        )


def command(reports, **changes):
    return PrepareReport(
        **{
            "command_id": uuid4(),
            "generation_id": reports[2].generation_id,
            "policy_revision": 1,
            "business_date": date.fromisoformat(planning_as_of_date()),
            "table_id": "c" * 64,
            "aerials": ("UTLN-TEST",),
            "visible_parts": ("COMP",),
        }
        | changes
    )


def prepared(attempt, **changes):
    source = {"last_load": "2026-11-03T00:00:00", "is_stale": True, "offline": False}
    view = {
        "preparation_id": attempt.job_id.hex,
        "warning_ids": [attempt.job_id.hex + ":source"],
        "source": source,
        "missing_drawings": [],
        "drawing_problems": [],
    }
    content = {
        "version": 1,
        "kind": "production_orders_report",
        "view": view,
        "request": report_content_request(attempt.command.model_dump(mode="json")),
        "output_dir": "private-capture",
        "aerial_parts": ["UTLN-TEST"],
        "items": [
            {
                "part_number": "COMP",
                "description": "Fixture component",
                "ticket_type": "type",
                "qty_required": 1,
                "on_hand": -0.0,
                "net_needed": 1,
                "lead_days": 1,
                "lead_source": "global_default",
            }
        ],
        "planning": {
            "mode": "canonical",
            "authoritative_path": "canonical",
            "writes_permitted": False,
            "snapshot_id": "fixture",
            "as_of_date": attempt.command.business_date.isoformat(),
            "policy_version": "fixture",
            "freshness": source,
        },
        "source_selections": [],
    }
    original = json.dumps(content, allow_nan=False).encode()
    return json.dumps(
        {
            "view": view,
            "resource": {
                "schema": "managed-report-preparation-1",
                "sha256": sha256(original).hexdigest(),
                "byte_length": len(original),
                "data_base64": base64.b64encode(original).decode(),
            },
        }
        | changes
    ).encode()


def counts(owner):
    return tuple(
        owner.execute("SELECT count(*) FROM companion_service." + table).fetchone()[0]
        for table in ("report_jobs", "report_job_history")
    )


def test_admission_replays_after_source_policy_change_and_restart(reports, service_cluster):  # noqa: F811
    jobs, sources, first, root, owner, database = reports
    request = command(reports)
    original = jobs.admit(OPERATOR, request)
    second = generation(root, stock=-3)
    sources.publish(second, expected_generation=first.generation_id)
    PolicyService(database, source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
    service_cluster.restart()
    reopened = ReportJobs(database, source_instance=UUID(INSTANCE))
    assert reopened.admit(OPERATOR, request) == original
    with psycopg.connect(
        make_conninfo(service_cluster.conninfo, dbname="pcmrp_service_" + database.instance_id.hex)
    ) as fresh:
        assert counts(fresh) == (1, 1)
    with pytest.raises(ReportConflict, match="changed_command"):
        reopened.admit(OPERATOR, command(reports, command_id=request.command_id, visible_parts=()))
    with pytest.raises(ReportConflict, match="stale_basis"):
        reopened.admit(OPERATOR, command(reports))
    assert reopened.claim(boot_id=uuid4()).command == request


@pytest.mark.parametrize(
    "changed",
    [
        {"generation_id": "f" * 64},
        {"policy_revision": 2},
        {"business_date": date.fromisoformat(planning_as_of_date()) - timedelta(days=1)},
    ],
)
def test_stale_basis_is_not_admitted(reports, changed):
    with pytest.raises(ReportConflict, match="stale_basis"):
        reports[0].admit(OPERATOR, command(reports, **changed))
    assert counts(reports[4]) == (0, 0)


def test_competing_same_command_has_one_durable_request(reports):
    jobs = reports[0]
    request = command(reports)
    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(executor.map(lambda _: jobs.admit(OPERATOR, request), range(2)))
    assert outcomes[0] == outcomes[1]
    assert counts(reports[4]) == (1, 1)


def test_concurrent_admission_observes_fixed_capacity_and_replay(reports):
    jobs = reports[0]
    requests = [command(reports) for _ in range(QUEUE_CAPACITY + 3)]

    def admit(request):
        try:
            return jobs.admit(OPERATOR, request)
        except ReportCapacity:
            return None

    with ThreadPoolExecutor(max_workers=3) as executor:
        outcomes = list(executor.map(admit, requests))
    assert sum(job is not None for job in outcomes) == QUEUE_CAPACITY
    assert counts(reports[4]) == (QUEUE_CAPACITY, QUEUE_CAPACITY)
    admitted = next((request, job) for request, job in zip(requests, outcomes, strict=True) if job)
    assert jobs.admit(OPERATOR, admitted[0]) == admitted[1]
    cancelled = jobs.cancel(OPERATOR, admitted[1].job_id, expected_revision=1)
    assert cancelled.state == "cancelled"
    assert jobs.cancel(OPERATOR, admitted[1].job_id, expected_revision=1) == cancelled
    rejected = next(request for request, job in zip(requests, outcomes, strict=True) if job is None)
    assert jobs.admit(OPERATOR, rejected).state == "queued"


def test_independent_claims_start_one_attempt_and_preserve_selection(reports):
    jobs, _, _, _, owner, database = reports
    original = jobs.admit(OPERATOR, command(reports, visible_parts=()))
    other = ReportJobs(database, source_instance=UUID(INSTANCE))
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(owner.claim, boot_id=uuid4()) for owner in (jobs, other)]
        attempts = [future.result() for future in futures]
    attempt = next(attempt for attempt in attempts if attempt is not None)
    assert sum(value is not None for value in attempts) == 1
    assert attempt.job_id == original.job_id
    assert attempt.command.visible_parts == ()
    assert attempt.deadline.tzinfo is not None
    assert counts(owner) == (1, 2)


def test_completed_original_survives_owner_reopen_and_exact_response_replay(reports):
    jobs, _, _, _, owner, database = reports
    original = jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    payload = prepared(attempt)
    completed = jobs.finish(attempt, result=payload, cleanup_verified=True)
    assert completed.state == "completed"
    assert jobs.finish(attempt, result=payload, cleanup_verified=True) == completed
    assert counts(owner) == (1, 3)
    reopened = ReportJobs(database, source_instance=UUID(INSTANCE))
    assert reopened.result(OPERATOR, original.job_id) == json.loads(payload)
    assert owner.execute("SELECT result FROM companion_service.report_jobs").fetchone()[0] == payload
    assert "-0.0" in base64.b64decode(json.loads(payload)["resource"]["data_base64"]).decode()
    assert "resource" not in asdict(reopened.read(OPERATOR, original.job_id))
    assert reopened.claim(boot_id=uuid4()) is None
    with pytest.raises(ReportConflict, match="stale_attempt"):
        jobs.finish(attempt, error="preparation_failed", cleanup_verified=True)


def test_uncertain_cleanup_retains_capacity_and_never_automatically_retries(reports):
    jobs, _, _, _, owner, database = reports
    first = jobs.admit(OPERATOR, command(reports))
    jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    uncertain = jobs.finish(attempt, result=prepared(attempt), cleanup_verified=False)
    assert uncertain.state == "uncertain" and uncertain.error == "cleanup_unverified"
    reopened = ReportJobs(database, source_instance=UUID(INSTANCE))
    assert reopened.claim(boot_id=uuid4()) is None
    assert not reopened.reconcile(attempt, cleanup_verified=False)
    with pytest.raises(KeyError):
        reopened.result(OPERATOR, first.job_id)
    assert reopened.reconcile(attempt, cleanup_verified=True)
    assert not reopened.reconcile(attempt, cleanup_verified=True)
    assert reopened.read(OPERATOR, first.job_id).state == "failed"
    assert reopened.claim(boot_id=uuid4()).job_id != first.job_id
    assert counts(owner) == (2, 6)


def test_lost_worker_claim_requires_matching_cleanup(reports):
    jobs = reports[0]
    jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    assert jobs.interrupt(boot_id=uuid4()) == 0
    assert jobs.interrupt(boot_id=attempt.boot_id) == 1
    assert jobs.interrupt(boot_id=attempt.boot_id) == 0
    assert jobs.claim(boot_id=uuid4()) is None
    with pytest.raises(ReportConflict, match="stale_attempt"):
        jobs.reconcile(replace(attempt, attempt_id=uuid4()), cleanup_verified=True)
    assert jobs.reconcile(attempt, cleanup_verified=True)
    assert jobs.claim(boot_id=uuid4()) is None


def test_reopen_recovers_cleanup_without_the_original_python_attempt(reports):
    jobs, _, _, _, owner, database = reports
    job = jobs.admit(OPERATOR, command(reports))
    assert jobs.claim(boot_id=uuid4()) is not None
    del jobs
    reopened = ReportJobs(database, source_instance=UUID(INSTANCE))
    retained = reopened.outstanding()
    assert retained.job_id == job.job_id
    assert retained.command.visible_parts == ("COMP",)
    assert reopened.interrupt(boot_id=retained.boot_id) == 1
    assert reopened.outstanding() == retained
    assert reopened.reconcile(retained, cleanup_verified=True)
    assert reopened.outstanding() is None
    assert counts(owner) == (1, 4)


def test_retained_request_cannot_silently_change_its_durable_basis(reports):
    jobs, sources, first, root, owner, _ = reports
    jobs.admit(OPERATOR, command(reports))
    second = generation(root, stock=-3)
    sources.publish(second, expected_generation=first.generation_id)
    owner.execute(
        "UPDATE companion_service.report_jobs SET generation_id=%s",
        (second.generation_id,),
    )
    with pytest.raises(StoreConflict, match="basis differs"):
        jobs.claim(boot_id=uuid4())
    assert counts(owner) == (1, 1)


@pytest.mark.parametrize("field", ["instance_id", "job_id", "attempt_id", "boot_id"])
def test_another_attempt_cannot_publish_or_release_claim(reports, field):
    jobs = reports[0]
    jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    wrong = replace(attempt, **{field: uuid4()})
    with pytest.raises(ReportConflict):
        jobs.finish(wrong, error="preparation_failed", cleanup_verified=True)
    assert jobs.claim(boot_id=uuid4()) is None
    assert jobs.finish(attempt, error="preparation_failed", cleanup_verified=True).state == "failed"


@pytest.mark.parametrize(
    "payload",
    [
        b"[]",
        b'{"view":{},"resource":{}}',
        b'{"view":{},"view":{},"resource":{}}',
        b'{"view":{},"resource":{"quantity":NaN}}',
    ],
)
def test_malformed_result_does_not_publish_or_release(reports, payload):
    jobs = reports[0]
    jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    with pytest.raises(ReportConflict, match="invalid_result"):
        jobs.finish(attempt, result=payload, cleanup_verified=True)
    assert jobs.claim(boot_id=uuid4()) is None
    assert counts(reports[4]) == (1, 2)
    jobs.finish(attempt, error="invalid_result", cleanup_verified=True)


def test_history_failure_rolls_back_completion(reports, monkeypatch):
    jobs, _, _, _, owner, _ = reports
    job = jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    execute = psycopg.Connection.execute

    def fail_history(connection, statement, *args, **kwargs):
        if isinstance(statement, str) and statement.startswith("INSERT INTO companion_service.report_job_history"):
            raise OSError("Synthetic history failure")
        return execute(connection, statement, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(psycopg.Connection, "execute", fail_history)
        with pytest.raises(OSError, match="Synthetic"):
            jobs.finish(attempt, result=prepared(attempt), cleanup_verified=True)
    assert jobs.read(OPERATOR, job.job_id).state == "running"
    assert counts(owner) == (1, 2)
    assert jobs.finish(attempt, result=prepared(attempt), cleanup_verified=True).state == "completed"


def test_expired_attempt_cannot_publish_even_after_normal_cleanup(reports):
    jobs, _, _, _, owner, _ = reports
    jobs.admit(OPERATOR, command(reports))
    attempt = jobs.claim(boot_id=uuid4())
    deadline = owner.execute(
        "UPDATE companion_service.report_jobs SET deadline=clock_timestamp()-interval '1 second' RETURNING deadline"
    ).fetchone()[0]
    attempt = replace(attempt, deadline=deadline)
    result = jobs.finish(attempt, result=prepared(attempt), cleanup_verified=True)
    assert result.state == "failed" and result.error == "deadline_exceeded"
    assert owner.execute("SELECT result FROM companion_service.report_jobs").fetchone() == (None,)


def test_current_authorization_and_person_ownership_apply_on_reconnect(reports):
    jobs, _, _, _, owner, _ = reports
    request = command(reports)
    job = jobs.admit(OPERATOR, request)
    with pytest.raises(KeyError):
        jobs.read(ADMIN, job.job_id)
    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        jobs.admit(OPERATOR, request)
    with pytest.raises(Forbidden):
        jobs.read(OPERATOR, job.job_id)
    assert jobs.claim(boot_id=uuid4()) is None


def test_runtime_cannot_rewrite_request_history_or_enrollment(reports):
    jobs, _, _, _, _, database = reports
    jobs.admit(OPERATOR, command(reports))
    for statement in (
        "UPDATE companion_service.report_jobs SET request='changed'::bytea",
        "DELETE FROM companion_service.report_jobs",
        "UPDATE companion_service.report_job_history SET state='completed'",
        "UPDATE companion_service.enrollment SET schema_version=4",
        "TRUNCATE companion_service.report_jobs CASCADE",
    ):
        with database.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute(statement)


def test_inventory_selection_does_not_wait_for_document_guard(reports):
    _, _, _, _, owner, database = reports
    with owner.transaction():
        owner.execute("SELECT singleton FROM companion_service.report_execution_guard WHERE singleton FOR UPDATE")
        with ThreadPoolExecutor(max_workers=1) as executor:
            result = executor.submit(PolicyService(database, source_instance=UUID(INSTANCE)).read, OPERATOR)
            assert result.result(timeout=2).revision == 1


@pytest.mark.parametrize(
    "field,value",
    [
        ("output_path", "C:/untrusted"),
        ("actor_sid", OPERATOR.sid),
        ("role", "Administrator"),
        ("quantity", 100),
        ("conninfo", "untrusted"),
        ("generation_path", "C:/untrusted"),
    ],
)
def test_request_cannot_supply_authority_paths_or_quantities(reports, field, value):
    payload = command(reports).model_dump(mode="json") | {field: value}
    with pytest.raises(ValidationError):
        PrepareReport.model_validate_json(json.dumps(payload))
    assert counts(reports[4]) == (0, 0)

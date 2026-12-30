"""A competing printer worker must see only fully published deliveries."""

import json
import os
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from book_builder.document_artifact import describe_pdf
from book_builder.production_operations import DELIVERY_JOB_TYPE, PRINT_JOB_TYPE, ProductionOperations
from pcmrp.db import LocalDB
from tests.pdf_fixtures import write_pdf


@pytest.fixture(params=["sqlite", "postgres"])
def publication_backends(request, tmp_path):
    if request.param == "sqlite":
        writer = LocalDB(str(tmp_path / "jobs.db"))
        worker = writer.open_connection()
        try:
            yield writer, worker
        finally:
            worker.close()
            writer.close()
        return

    conninfo = os.environ.get("PCMRP_PG_TEST_CONNINFO")
    if not conninfo:
        pytest.skip("Temporary PostgreSQL unavailable (PCMRP_PG_TEST_CONNINFO)")
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo

    from pcmrp.postgres import PostgresBackend

    schema = "publication_test_" + uuid4().hex
    with psycopg.connect(conninfo, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        writer = worker = None
        try:
            isolated_conninfo = make_conninfo(conninfo, options=f"-c search_path={schema}")
            writer = PostgresBackend(isolated_conninfo)
            worker = PostgresBackend(isolated_conninfo, auto_migrate=False)
            yield writer, worker
        finally:
            if worker:
                worker.close()
            if writer:
                writer.close()
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.fixture(params=["individual", "book"])
def publication_case(request, publication_backends, tmp_path):
    writer, worker = publication_backends
    paths = [str(tmp_path / f"packet-{index}.pdf") for index in range(2)]
    for path in paths:
        write_pdf(path)
    packets = [{"part_number": f"PART-{index}", "qty": 1, "output_path": path} for index, path in enumerate(paths)]
    builder = MagicMock(return_value={"packets": packets, "print_jobs": packets, "output_path": paths[0]})
    starter = MagicMock()
    documents = ProductionOperations(
        db=writer, packet_builder=builder, book_builder=builder, start_print_worker=starter
    )
    params = {
        "idempotency_key": "publication-test",
        "delivery_mode": "print",
        "printer_name": "Synthetic printer; never invoked",
        "items": [{"part_number": "PART-0", "qty": 1}, {"part_number": "PART-1", "qty": 1}],
        "aerials": ["UTLN1000"],
    }
    deliver = (
        documents.deliver_individual_work_orders if request.param == "individual" else documents.deliver_production_book
    )
    return writer, worker, deliver, params, builder, starter


def test_competing_worker_cannot_claim_between_packet_inserts(publication_case, monkeypatch):
    writer, worker, deliver, params, _, _ = publication_case
    create = writer.create_job
    claims_during_publication = []

    def insert_then_claim(job_type, *args, **kwargs):
        job_id = create(job_type, *args, **kwargs)
        if job_type == PRINT_JOB_TYPE:
            claims_during_publication.append(worker.claim_next_job(PRINT_JOB_TYPE))
        return job_id

    monkeypatch.setattr(writer, "create_job", insert_then_claim)
    result = deliver(params)

    assert claims_during_publication == [None, None]
    assert result["status"] == "submitted"
    assert [job["status"] for job in result["print_jobs"]] == ["pending", "pending"]
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == result["print_jobs"][0]["id"]


def test_partial_publication_never_releases_a_packet(publication_case, monkeypatch):
    writer, worker, deliver, params, _, starter = publication_case
    create = writer.create_job
    claims = []

    def fail_second_packet(job_type, *args, **kwargs):
        if job_type == PRINT_JOB_TYPE and claims:
            raise OSError("Synthetic second-child commit failure")
        job_id = create(job_type, *args, **kwargs)
        if job_type == PRINT_JOB_TYPE:
            claims.append(worker.claim_next_job(PRINT_JOB_TYPE))
        return job_id

    monkeypatch.setattr(writer, "create_job", fail_second_packet)
    result = deliver(params)

    assert claims == [None]
    assert result["status"] == "failed"
    assert result["retry_allowed"] is True
    assert result["regenerate_allowed"] is True
    assert [job["status"] for job in result["print_jobs"]] == ["cancelled"]
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    starter.assert_not_called()


def test_lost_child_commit_ack_cancels_every_unpublished_child(publication_case, monkeypatch):
    writer, worker, deliver, params, _, _ = publication_case
    create = writer.create_job
    inserted = []

    def insert_then_lose_ack(job_type, *args, **kwargs):
        job_id = create(job_type, *args, **kwargs)
        if job_type == PRINT_JOB_TYPE:
            inserted.append(job_id)
            if len(inserted) == 2:
                raise OSError("Synthetic lost child acknowledgement")
        return job_id

    monkeypatch.setattr(writer, "create_job", insert_then_lose_ack)
    result = deliver(params)

    assert result["status"] == "failed"
    assert result["retry_allowed"] is True
    assert [job["id"] for job in result["print_jobs"]] == inserted
    assert [job["status"] for job in result["print_jobs"]] == ["cancelled", "cancelled"]
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None


def test_preexisting_uncertain_child_is_never_reported_safe_to_repeat(publication_case, monkeypatch):
    writer, worker, deliver, params, _, _ = publication_case
    create = writer.create_job
    active = []

    def reproduce_old_unpublished_claim(job_type, *args, **kwargs):
        if job_type == PRINT_JOB_TYPE and active:
            raise OSError("Synthetic failure with an old active child")
        job_id = create(job_type, *args, **kwargs)
        if job_type == PRINT_JOB_TYPE:
            # Model a child already claimed under the previous executable.
            worker.start_job(job_id)
            active.append(job_id)
        return job_id

    monkeypatch.setattr(writer, "create_job", reproduce_old_unpublished_claim)
    result = deliver(params)

    assert result["status"] == "failed"
    assert result["retry_allowed"] is False
    assert result["regenerate_allowed"] is False
    assert result["print_jobs"][0]["id"] == active[0]
    assert result["print_jobs"][0]["status"] == "running"
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None


def test_lost_publication_ack_preserves_accepted_packet_and_receipt(publication_case, monkeypatch):
    writer, worker, deliver, params, builder, _ = publication_case
    complete = writer.complete_job
    accepted = []

    def complete_then_lose_ack(job_id, result=None):
        complete(job_id, result)
        if writer.get_job(job_id)["type"] == DELIVERY_JOB_TYPE:
            child = worker.claim_next_job(PRINT_JOB_TYPE)
            worker.complete_job(child["id"], {"submission_state": "submitted", "spool_job_id": 417})
            accepted.append(child["id"])
            raise OSError("Synthetic lost publication acknowledgement")

    monkeypatch.setattr(writer, "complete_job", complete_then_lose_ack)
    result = deliver(params)

    assert writer.get_job(result["delivery_id"])["status"] == "completed"
    assert result["status"] == "submitted"
    assert result["completed_job_ids"] == accepted
    assert result["retry_allowed"] is False
    assert [job["status"] for job in result["print_jobs"]] == ["completed", "pending"]
    replay = deliver(params)
    assert replay["delivery_id"] == result["delivery_id"]
    assert replay["completed_job_ids"] == accepted
    builder.assert_called_once()


def test_precommit_transition_failure_is_not_mistaken_for_publication(publication_case):
    writer, worker, deliver, params, _, starter = publication_case
    if isinstance(writer, LocalDB):
        writer.execute(
            """CREATE TRIGGER reject_publication BEFORE INSERT ON job_transitions
               WHEN NEW.to_state = 'completed' AND
                 (SELECT type FROM jobs WHERE id = NEW.job_id) = 'production_document_delivery'
               BEGIN SELECT RAISE(ABORT, 'Synthetic precommit failure'); END"""
        )
    else:
        writer.execute(
            """CREATE FUNCTION reject_publication() RETURNS trigger LANGUAGE plpgsql AS $$
               BEGIN
                 IF NEW.to_state = 'completed' AND EXISTS (
                   SELECT 1 FROM jobs WHERE id = NEW.job_id AND type = 'production_document_delivery'
                 ) THEN RAISE EXCEPTION 'Synthetic precommit failure'; END IF;
                 RETURN NEW;
               END $$"""
        )
        writer.execute(
            """CREATE TRIGGER reject_publication BEFORE INSERT ON job_transitions
               FOR EACH ROW EXECUTE FUNCTION reject_publication()"""
        )
    result = deliver(params)

    assert result["status"] == "failed"
    assert result["retry_allowed"] is True
    assert writer.get_job(result["delivery_id"])["status"] == "failed"
    assert worker.get_job(result["delivery_id"])["status"] == "failed"
    assert [child["status"] for child in worker.get_child_jobs(result["delivery_id"])] == ["cancelled", "cancelled"]
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    starter.assert_not_called()


@pytest.mark.parametrize("original_state", ["completed", "unknown"])
@pytest.mark.parametrize("document_type", ["individual_work_order", "full_production_book"])
def test_explicit_reprint_of_failed_delivery_is_independently_claimable(
    publication_backends, original_state, document_type, tmp_path
):
    writer, worker = publication_backends
    pdf = tmp_path / "prepared.pdf"
    write_pdf(pdf)
    parent = writer.create_job(DELIVERY_JOB_TYPE, {"delivery_mode": "print"})
    original = writer.create_job(
        PRINT_JOB_TYPE,
        {
            "document_type": document_type,
            "sequence": 1,
            "pdf_path": str(pdf),
            "artifact": describe_pdf(str(pdf)),
            "auto_retry": False,
        },
        parent_job_id=parent,
    )
    sibling = writer.create_job(
        PRINT_JOB_TYPE,
        {"document_type": document_type, "sequence": 2, "pdf_path": "unfinished.pdf", "auto_retry": False},
        parent_job_id=parent,
    )
    writer.start_job(original)
    if original_state == "completed":
        writer.complete_job(original, {"submission_state": "submitted", "spool_job_id": 417})
    else:
        writer.fail_job(original, "Old uncertain submission", {"submission_state": "unknown", "retry_safe": False})
    writer.fail_job(parent, "Old interrupted delivery", {"retry_safe": False})
    builder = MagicMock()
    documents = ProductionOperations(
        db=writer, packet_builder=builder, book_builder=builder, start_print_worker=MagicMock()
    )
    params = {"job_id": original, "idempotency_key": "explicit-reprint", "requested_by": "operator:test"}
    if original_state == "unknown":
        assert documents.reprint_job(params)["id"] == original
        assert worker.claim_next_job(PRINT_JOB_TYPE) is None
        params["confirmed_after_queue_check"] = True
    reprint = documents.reprint_job(params)

    assert reprint["id"] != original
    claimed = worker.claim_next_job(PRINT_JOB_TYPE)
    assert claimed is not None and claimed["id"] == reprint["id"]
    assert worker.get_job(parent)["status"] == "failed"
    assert worker.get_job(sibling)["status"] == "pending"
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    assert documents.reprint_job(params)["id"] == reprint["id"]
    builder.assert_not_called()


def test_worker_start_failure_preserves_publication_and_replay_resumes(publication_case):
    writer, worker, deliver, params, builder, starter = publication_case
    starter.side_effect = RuntimeError("Synthetic worker unavailable")
    result = deliver(params)

    assert writer.get_job(result["delivery_id"])["status"] == "completed"
    assert result["status"] == "pending"
    assert result["retry_allowed"] is False
    assert "remain queued" in result["message"]
    assert "Synthetic worker unavailable" in result["message"]
    assert [job["status"] for job in result["print_jobs"]] == ["pending", "pending"]

    def submit_one_pending_packet():
        child = worker.claim_next_job(PRINT_JOB_TYPE)
        worker.complete_job(child["id"], {"submission_state": "submitted", "spool_job_id": 418})

    starter.side_effect = submit_one_pending_packet
    replay = deliver(params)
    assert replay["delivery_id"] == result["delivery_id"]
    assert [job["id"] for job in replay["print_jobs"]] == [job["id"] for job in result["print_jobs"]]
    assert replay["completed_job_ids"] == [result["print_jobs"][0]["id"]]
    builder.assert_called_once()


@pytest.mark.parametrize("other_outcome", ["completed", "unknown"])
def test_one_retryable_packet_never_permits_regenerating_published_siblings(publication_case, other_outcome):
    writer, _, deliver, params, builder, _ = publication_case
    initial = deliver(params)
    first, second = initial["print_jobs"]
    writer.fail_job(first["id"], "Not submitted", {"retry_safe": True, "submission_state": "not_submitted"})
    if other_outcome == "completed":
        writer.complete_job(second["id"], {"submission_state": "submitted", "spool_job_id": 417})
    else:
        writer.fail_job(second["id"], "Unknown", {"retry_safe": False, "submission_state": "unknown"})

    replay = deliver(params)
    assert replay["status"] == ("partial" if other_outcome == "completed" else "failed")
    assert replay["retry_allowed"] is True
    assert replay["regenerate_allowed"] is False
    assert replay["delivery_id"] == initial["delivery_id"]
    builder.assert_called_once()


def test_legacy_failed_receipt_cannot_override_a_submitted_child(publication_case):
    writer, _, deliver, params, builder, _ = publication_case
    initial = deliver(params)
    writer.complete_job(initial["print_jobs"][0]["id"], {"submission_state": "submitted", "spool_job_id": 417})
    writer.fail_job(initial["delivery_id"], "Legacy false-safe receipt", {"retry_safe": True})

    replay = deliver(params)
    assert replay["status"] == "failed"
    assert replay["retry_allowed"] is False
    assert replay["regenerate_allowed"] is False
    assert "Check Print History" in replay["message"]
    builder.assert_called_once()


@pytest.mark.parametrize("state", ["pending", "failed", "cancelled"])
def test_unpublished_parent_stays_unclaimable_while_standalone_jobs_work(publication_backends, state):
    writer, worker = publication_backends
    parent = writer.create_job(DELIVERY_JOB_TYPE, {"delivery_mode": "print"})
    writer.create_job(PRINT_JOB_TYPE, {"pdf_path": "unpublished.pdf"}, parent_job_id=parent)
    if state == "failed":
        writer.fail_job(parent, "Synthetic failure")
    elif state == "cancelled":
        writer.cancel_job(parent)
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    standalone = writer.create_job(PRINT_JOB_TYPE, {"pdf_path": "standalone.pdf"})
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == standalone


@pytest.mark.parametrize("data", [{}, {"auto_retry": True}, {"auto_retry": False}])
def test_interrupted_print_recovery_never_requeues_uncertain_legacy_jobs(publication_backends, data):
    writer, worker = publication_backends
    job_id = writer.create_job(PRINT_JOB_TYPE, data)
    worker.claim_next_job(PRINT_JOB_TYPE)
    writer.execute("UPDATE jobs SET updated_at = '2000-01-01 00:00:00' WHERE id = ?", (job_id,))

    assert worker.recover_stale_print_jobs() == {"recovered": 0, "needs_attention": 1}
    job = writer.get_job(job_id)
    assert job["status"] == "failed"
    result = job["result"] if isinstance(job["result"], dict) else json.loads(job["result"])
    assert result["submission_state"] == "unknown"
    assert result["retry_safe"] is False
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None

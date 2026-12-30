"""Cancellation and explicit continuation preserve the retained Book's attempts."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import MagicMock

import pytest

from book_builder.production_operations import PRINT_JOB_TYPE, ProductionOperations
from tests.pdf_fixtures import write_pdf
from tests.test_document_publication import publication_backends as publication_backends


@pytest.fixture
def book_case(publication_backends, tmp_path):
    writer, worker = publication_backends
    groups = []
    for sequence in range(1, 9):
        path = tmp_path / f"group-{sequence}.pdf"
        write_pdf(path)
        groups.append({"output_path": str(path), "document_name": f"Group {sequence}", "staple": sequence % 2 == 0})
    builder = MagicMock(return_value={"print_jobs": groups, "output_path": groups[0]["output_path"]})
    owner = ProductionOperations(
        db=writer, packet_builder=builder, book_builder=builder, start_print_worker=lambda: None
    )
    delivery = owner.deliver_production_book(
        {
            "idempotency_key": "eight-groups",
            "aerials": ["TEST"],
            "delivery_mode": "print",
            "printer_name": "SYNTHETIC NEVER PRINT",
            "copies": 2,
            "staple": True,
            "staple_position": "StapleTopLeft",
        }
    )
    return owner, writer, worker, delivery, builder


def test_cancel_remaining_preserves_three_submitted_groups_and_all_pdfs(book_case):
    owner, _, worker, delivery, builder = book_case
    original = {job["id"]: Path(job["data"]["pdf_path"]).read_bytes() for job in delivery["print_jobs"]}
    for spool_id in (101, 102, 103):
        claimed = worker.claim_next_job(PRINT_JOB_TYPE)
        worker.complete_job(claimed["id"], {"submission_state": "submitted", "spool_job_id": spool_id})

    result = owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"], "requested_by": "operator:test"})

    assert result["job_summary"] == {
        "total": 8,
        "completed": 3,
        "cancelled": 5,
        "running": 0,
        "pending": 0,
        "failed": 0,
    }
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    assert [job["result"]["spool_job_id"] for job in result["print_jobs"][:3]] == [101, 102, 103]
    for job in result["print_jobs"]:
        assert Path(job["data"]["pdf_path"]).read_bytes() == original[job["id"]]
    events = owner.get_job({"job_id": result["print_jobs"][3]["id"]})["events"]
    assert events[-1]["metadata"] == {"requested_by": "operator:test", "reason": "cancel_book_remaining"}
    replay = owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"], "requested_by": "operator:test"})
    assert replay["job_summary"] == result["job_summary"]
    assert len(owner.get_job({"job_id": result["print_jobs"][3]["id"]})["events"]) == len(events)
    builder.assert_called_once()


@pytest.mark.parametrize("outcome", ["submitted", "not_submitted", "unknown"])
def test_running_group_finishes_with_actual_result_after_cancellation(book_case, outcome):
    owner, _, worker, delivery, _ = book_case
    running = worker.claim_next_job(PRINT_JOB_TYPE)
    cancelled = owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    assert cancelled["job_summary"]["running"] == 1
    assert cancelled["job_summary"]["cancelled"] == 7
    if outcome == "submitted":
        worker.complete_job(running["id"], {"submission_state": outcome, "spool_job_id": 42})
    else:
        worker.fail_job(
            running["id"],
            "synthetic failure",
            details={"submission_state": outcome, "retry_safe": outcome == "not_submitted"},
        )
    final = owner.get_delivery({"delivery_id": delivery["delivery_id"]})
    assert final["print_jobs"][0]["result"]["submission_state"] == outcome
    assert final["job_summary"]["running"] == 0
    assert final["job_summary"]["cancelled"] == 7
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None


def test_worker_claim_races_whole_book_cancellation_without_losing_outcomes(book_case):
    owner, writer, worker, delivery, _ = book_case
    barrier = Barrier(2)

    def claim():
        barrier.wait(timeout=10)
        return worker.claim_next_job(PRINT_JOB_TYPE)

    def cancel():
        barrier.wait(timeout=10)
        return owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})

    with ThreadPoolExecutor(max_workers=2) as pool:
        claim_future = pool.submit(claim)
        cancel_future = pool.submit(cancel)
        claimed, _ = claim_future.result(timeout=15), cancel_future.result(timeout=15)
    final = owner.get_delivery({"delivery_id": delivery["delivery_id"]})
    assert final["job_summary"]["pending"] == 0
    assert final["job_summary"]["running"] == int(claimed is not None)
    assert final["job_summary"]["cancelled"] == (7 if claimed else 8)
    if claimed:
        assert writer.get_job(claimed["id"])["status"] == "running"
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None


def test_cancelled_group_requires_one_explicit_new_attempt_using_retained_bytes(book_case):
    owner, _, worker, delivery, builder = book_case
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    original = delivery["print_jobs"][0]
    request = {"job_id": original["id"], "idempotency_key": "resume-one", "requested_by": "operator:test"}
    attempt = owner.reprint_job(request)
    assert attempt["status"] == "pending"
    assert attempt["id"] != original["id"]
    for key in ("artifact", "pdf_path", "copies", "staple_position", "sequence"):
        assert attempt["data"][key] == original["data"][key]
    assert attempt["parent_job_id"] == delivery["delivery_id"]
    assert attempt["data"]["supersedes_job_id"] == original["id"]
    replay = owner.reprint_job({**request, "idempotency_key": "another-click"})
    assert replay["id"] == attempt["id"]
    assert replay["replayed"] is True
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == attempt["id"]
    worker.complete_job(attempt["id"], {"submission_state": "submitted", "spool_job_id": 111})
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    assert owner.reprint_job(request)["id"] == attempt["id"]
    assert owner.get_delivery({"delivery_id": delivery["delivery_id"]})["job_summary"]["total"] == 8
    builder.assert_called_once()


def test_competing_explicit_continuations_create_only_one_attempt(book_case):
    owner, _, worker, delivery, builder = book_case
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    other = ProductionOperations(
        db=worker, packet_builder=builder, book_builder=builder, start_print_worker=lambda: None
    )
    barrier = Barrier(2)

    def resume(instance, key):
        barrier.wait(timeout=10)
        return instance.reprint_job({"job_id": delivery["print_jobs"][0]["id"], "idempotency_key": key})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(resume, owner, "click-a")
        second = pool.submit(resume, other, "click-b")
        results = [first.result(timeout=15), second.result(timeout=15)]
    assert results[0]["id"] == results[1]["id"]
    assert sorted(result["replayed"] for result in results) == [False, True]
    assert len(owner.get_delivery({"delivery_id": delivery["delivery_id"]})["print_jobs"]) == 9


def test_cancelled_continuation_can_be_explicitly_replaced_without_repeating_submitted_groups(book_case):
    owner, _, worker, delivery, _ = book_case
    completed = worker.claim_next_job(PRINT_JOB_TYPE)
    worker.complete_job(completed["id"], {"submission_state": "submitted", "spool_job_id": 80})
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    original_id = delivery["print_jobs"][1]["id"]
    first = owner.reprint_job({"job_id": original_id, "idempotency_key": "first"})
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    replay = owner.reprint_job({"job_id": original_id, "idempotency_key": "again"})
    assert replay["id"] == first["id"] and replay["status"] == "cancelled"
    second = owner.reprint_job({"job_id": first["id"], "idempotency_key": "second"})
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == second["id"]
    worker.complete_job(second["id"], {"submission_state": "submitted", "spool_job_id": 81})
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    summary = owner.get_delivery({"delivery_id": delivery["delivery_id"]})["job_summary"]
    assert summary["total"] == 8 and summary["completed"] == 2 and summary["cancelled"] == 6


def test_cancelled_continuation_checks_artifact_and_preserves_book_order(book_case):
    owner, _, worker, delivery, _ = book_case
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    second = owner.reprint_job({"job_id": delivery["print_jobs"][1]["id"], "idempotency_key": "second"})
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None
    first_job = delivery["print_jobs"][0]
    path = Path(first_job["data"]["pdf_path"])
    original = path.read_bytes()
    path.write_bytes(b"corrupted")
    failed = owner.reprint_job({"job_id": first_job["id"], "idempotency_key": "first"})
    assert failed["status"] == "failed"
    assert len(owner.get_delivery({"delivery_id": delivery["delivery_id"]})["print_jobs"]) == 9
    path.write_bytes(original)
    first = owner.reprint_job({"job_id": first_job["id"], "idempotency_key": "first"})
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == first["id"]
    worker.complete_job(first["id"], {"submission_state": "submitted"})
    assert worker.claim_next_job(PRINT_JOB_TYPE)["id"] == second["id"]


@pytest.mark.parametrize(
    "kind,mode,state",
    [
        ("individual_work_order", "print", "completed"),
        ("full_production_book", "pdf", "completed"),
        ("full_production_book", "print", "pending"),
        ("full_production_book", "print", "failed"),
    ],
)
def test_cancel_remaining_rejects_other_or_unpublished_deliveries(book_case, kind, mode, state):
    owner, writer, _, _, _ = book_case
    parent_id = writer.create_job("production_document_delivery", {"document_type": kind, "delivery_mode": mode})
    child_id = writer.create_job(PRINT_JOB_TYPE, {"document_type": kind}, parent_job_id=parent_id)
    if state == "completed":
        writer.complete_job(parent_id, {})
    elif state == "failed":
        writer.fail_job(parent_id, "not published")
    result = owner.cancel_book_remaining({"delivery_id": parent_id})
    assert result["status"] == "failed"
    assert writer.get_job(child_id)["status"] == "pending"


def test_ipc_routes_cancellation_to_operations(tmp_path):
    from book_builder.main import IPCHandler

    handler = IPCHandler(db_path=str(tmp_path / "ipc.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    result = handler.handle_request("cancel_production_book_remaining", {"delivery_id": 987})
    assert result["status"] == "failed"
    assert "published Book" in result["message"]


def test_lost_continuation_acknowledgement_replays_committed_attempt_after_reopen(book_case, monkeypatch):
    owner, writer, worker, delivery, builder = book_case
    owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    original = delivery["print_jobs"][0]
    create = writer.create_cancelled_book_reprint

    def lose_ack(*args, **kwargs):
        create(*args, **kwargs)
        raise OSError("commit acknowledgement lost")

    monkeypatch.setattr(writer, "create_cancelled_book_reprint", lose_ack)
    with pytest.raises(OSError, match="acknowledgement lost"):
        owner.reprint_job({"job_id": original["id"], "idempotency_key": "lost"})
    recovered = ProductionOperations(
        db=worker, packet_builder=builder, book_builder=builder, start_print_worker=lambda: None
    )
    Path(original["data"]["pdf_path"]).unlink()
    replay = recovered.reprint_job({"job_id": original["id"], "idempotency_key": "another-after-restart"})
    assert replay["status"] == "pending" and replay["replayed"] is True
    assert len(recovered.get_delivery({"delivery_id": delivery["delivery_id"]})["print_jobs"]) == 9


def test_lost_cancellation_acknowledgement_does_not_restart_any_group(book_case, monkeypatch):
    owner, writer, worker, delivery, builder = book_case
    cancel = writer.cancel_book_print_jobs

    def lose_ack(*args, **kwargs):
        cancel(*args, **kwargs)
        raise OSError("commit acknowledgement lost")

    monkeypatch.setattr(writer, "cancel_book_print_jobs", lose_ack)
    with pytest.raises(OSError, match="acknowledgement lost"):
        owner.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    recovered = ProductionOperations(
        db=worker, packet_builder=builder, book_builder=builder, start_print_worker=lambda: None
    )
    result = recovered.cancel_book_remaining({"delivery_id": delivery["delivery_id"]})
    assert result["job_summary"]["cancelled"] == 8
    assert worker.claim_next_job(PRINT_JOB_TYPE) is None


def test_recent_history_orders_same_timestamp_groups_newest_first(book_case):
    _, writer, _, delivery, _ = book_case
    # Restore a retained history fixture with tied creation timestamps.
    writer.execute("UPDATE jobs SET created_at = '2020-01-01 00:00:00'")
    recent = writer.list_jobs(job_type=PRINT_JOB_TYPE, limit=3)
    assert [job["id"] for job in recent] == [job["id"] for job in reversed(delivery["print_jobs"][-3:])]

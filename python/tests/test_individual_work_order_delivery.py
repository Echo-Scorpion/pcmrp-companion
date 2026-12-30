"""IPC contract tests for Individual Work Order delivery."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

import pytest

from book_builder.main import IPCHandler
from tests.pdf_fixtures import write_pdf


@pytest.fixture
def delivery_handler(tmp_path: Path):
    packet_path = tmp_path / "FAB-BRACKET.pdf"
    write_pdf(packet_path)
    merged_path = tmp_path / "WORK_ORDERS.pdf"
    write_pdf(merged_path)

    handler = IPCHandler(db_path=str(tmp_path / "delivery.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    handler._ensure_job_worker = MagicMock()
    handler.handle_generate_work_order_packet = MagicMock(
        return_value={
            "packets": [
                {
                    "part_number": "FAB-BRACKET",
                    "qty": 2,
                    "output_path": str(packet_path),
                    "has_drawing": True,
                }
            ],
            "merged_path": str(merged_path),
        }
    )

    try:
        yield handler
    finally:
        handler.close()


def _print_request(idempotency_key: str = "delivery-27-print") -> dict:
    return {
        "idempotency_key": idempotency_key,
        "items": [{"part_number": "FAB-BRACKET", "qty": 2}],
        "delivery_mode": "print",
        "printer_name": "Test Printer",
        "copies": 1,
        "staple_position": "StapleTopLeft",
        "staple": True,
        "requested_by": "operator:test",
    }


@pytest.mark.parametrize("copies", [0, -1, 1.5, True, "invalid"])
def test_invalid_print_copy_count_is_durably_rejected(delivery_handler, copies):
    request = {**_print_request(), "copies": copies}
    result = delivery_handler.handle_deliver_individual_work_orders(request)
    assert result["status"] == "failed"
    assert "positive whole number" in result["message"]
    delivery_handler.handle_generate_work_order_packet.assert_not_called()
    delivery_handler._ensure_job_worker.assert_not_called()
    replay = delivery_handler.handle_deliver_individual_work_orders(request)
    assert replay["delivery_id"] == result["delivery_id"]


def test_durable_print_work_is_resumed_when_the_sidecar_starts(tmp_path: Path):
    handler = IPCHandler(db_path=str(tmp_path / "startup-resume.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    handler._ensure_job_worker = MagicMock()
    try:
        handler._resume_durable_print_jobs()
        handler._ensure_job_worker.assert_not_called()
        assert getattr(handler, "_production_operations", None) is None

        handler.db.create_job(
            "print_document",
            {"pdf_path": "pending.pdf", "auto_retry": False},
        )
        handler._resume_durable_print_jobs()

        handler._ensure_job_worker.assert_called_once()
    finally:
        handler.close()


def test_pdf_delivery_is_durable_and_idempotent(delivery_handler: IPCHandler):
    request = {
        "idempotency_key": "delivery-27-pdf",
        "items": [{"part_number": "FAB-BRACKET", "qty": 2}],
        "delivery_mode": "pdf",
        "requested_by": "operator:test",
    }

    first = delivery_handler.handle_deliver_individual_work_orders(request)
    replay = delivery_handler.handle_deliver_individual_work_orders(request)

    assert first["status"] == "completed"
    assert first["delivery_mode"] == "pdf"
    assert first["merged_path"].endswith("WORK_ORDERS.pdf")
    assert first["delivery_id"] == replay["delivery_id"]
    assert replay["replayed"] is True
    delivery_handler.handle_generate_work_order_packet.assert_called_once()

    evidence = delivery_handler.handle_get_production_document_delivery({"delivery_id": first["delivery_id"]})
    assert [event["to_state"] for event in evidence["events"]] == [
        "pending",
        "running",
        "completed",
    ]


def test_delivery_idempotency_key_is_bound_to_the_original_request(
    delivery_handler: IPCHandler,
):
    original = {
        "idempotency_key": "delivery-27-bound-request",
        "items": [{"part_number": "FAB-BRACKET", "qty": 2}],
        "delivery_mode": "pdf",
        "requested_by": "operator:test",
    }
    changed = {
        **original,
        "items": [{"part_number": "DIFFERENT-PART", "qty": 1}],
    }

    first = delivery_handler.handle_deliver_individual_work_orders(original)
    conflict = delivery_handler.handle_deliver_individual_work_orders(changed)

    assert first["status"] == "completed"
    assert conflict["status"] == "failed"
    assert conflict["idempotency_conflict"] is True
    assert "different request" in conflict["message"].lower()
    delivery_handler.handle_generate_work_order_packet.assert_called_once()


def test_concurrent_idempotency_winner_is_rechecked_before_generation(
    delivery_handler: IPCHandler,
):
    request = _print_request("delivery-27-race")
    competing_job_id = delivery_handler.db.create_job(
        "production_document_delivery",
        {
            "document_type": "individual_work_order",
            "delivery_mode": "print",
            "items": [{"part_number": "OTHER-PART", "qty": 1}],
            "output_path": "",
            "requested_by": "operator:test",
            "printer_name": "Test Printer",
            "copies": 1,
            "staple_position": "StapleTopLeft",
            "staple": True,
        },
        idempotency_key=request["idempotency_key"],
    )
    module = delivery_handler._get_production_operations()
    module._db.get_job_by_idempotency_key = MagicMock(return_value=None)
    module._db.create_job = MagicMock(return_value=competing_job_id)

    conflict = delivery_handler.handle_deliver_individual_work_orders(request)

    assert conflict["status"] == "failed"
    assert conflict["idempotency_conflict"] is True
    delivery_handler.handle_generate_work_order_packet.assert_not_called()


def test_concurrent_same_request_has_only_one_generation_owner(
    delivery_handler: IPCHandler,
):
    request = _print_request("delivery-27-same-request-race")
    stored_request = {
        "document_type": "individual_work_order",
        "delivery_mode": "print",
        "items": request["items"],
        "output_path": "",
        "requested_by": "operator:test",
        "printer_name": "Test Printer",
        "copies": 1,
        "staple_position": "StapleTopLeft",
        "staple": True,
    }
    competing_job_id = delivery_handler.db.create_job(
        "production_document_delivery",
        stored_request,
        idempotency_key=request["idempotency_key"],
    )
    module = delivery_handler._get_production_operations()
    module._db.get_job_by_idempotency_key = MagicMock(return_value=None)
    module._db.create_job = MagicMock(return_value=competing_job_id)
    module._db.start_job = MagicMock(return_value=None)

    replay = delivery_handler.handle_deliver_individual_work_orders(request)

    assert replay["status"] == "pending"
    assert replay["replayed"] is True
    delivery_handler.handle_generate_work_order_packet.assert_not_called()


def test_print_delivery_queues_one_durable_job_without_duplicate_submission(
    delivery_handler: IPCHandler,
):
    first = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    replay = delivery_handler.handle_deliver_individual_work_orders(_print_request())

    assert first["status"] == "submitted"
    assert len(first["print_jobs"]) == 1
    assert first["print_jobs"][0]["status"] == "pending"
    assert replay["print_jobs"][0]["id"] == first["print_jobs"][0]["id"]
    assert replay["replayed"] is True
    assert len(delivery_handler.db.list_jobs(job_type="print_document")) == 1


def test_pending_print_job_can_be_cancelled_with_audited_outcome(
    delivery_handler: IPCHandler,
):
    delivery = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    job_id = delivery["print_jobs"][0]["id"]

    cancelled = delivery_handler.handle_cancel_production_document_job(
        {"job_id": job_id, "requested_by": "operator:test"}
    )

    assert cancelled["status"] == "cancelled"
    evidence = delivery_handler.handle_get_production_document_job({"job_id": job_id})
    assert [event["to_state"] for event in evidence["events"]] == ["pending", "cancelled"]
    assert evidence["events"][-1]["metadata"]["requested_by"] == "operator:test"


def test_failed_print_job_retries_same_job_when_submission_was_not_accepted(
    delivery_handler: IPCHandler,
):
    delivery = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    job_id = delivery["print_jobs"][0]["id"]
    delivery_handler.db.start_job(job_id)
    delivery_handler.db.fail_job(
        job_id,
        "Printer is offline",
        details={"retry_safe": True, "submission_state": "not_submitted"},
    )

    retried = delivery_handler.handle_retry_production_document_job({"job_id": job_id, "requested_by": "operator:test"})

    assert retried["id"] == job_id
    assert retried["status"] == "pending"
    assert retried["retry_count"] == 1
    assert len(delivery_handler.db.list_jobs(job_type="print_document")) == 1
    evidence = delivery_handler.handle_get_production_document_job({"job_id": job_id})
    assert [event["to_state"] for event in evidence["events"]] == [
        "pending",
        "running",
        "failed",
        "pending",
    ]


def test_retry_is_blocked_when_spool_submission_may_have_succeeded(
    delivery_handler: IPCHandler,
):
    delivery = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    job_id = delivery["print_jobs"][0]["id"]
    delivery_handler.db.start_job(job_id)
    delivery_handler.db.fail_job(
        job_id,
        "Connection dropped after submission",
        details={
            "retry_safe": False,
            "submission_state": "unknown",
            "spool_job_id": 417,
        },
    )

    outcome = delivery_handler.handle_retry_production_document_job({"job_id": job_id, "requested_by": "operator:test"})

    assert outcome["status"] == "failed"
    assert outcome["retry_allowed"] is False
    assert "417" in outcome["message"]
    assert "printer queue" in outcome["message"].lower()


def test_uncertain_submission_can_be_explicitly_reprinted_after_queue_check(
    delivery_handler: IPCHandler,
):
    delivery = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    original_job_id = delivery["print_jobs"][0]["id"]
    delivery_handler.db.start_job(original_job_id)
    delivery_handler.db.fail_job(
        original_job_id,
        "Connection dropped after submission",
        details={
            "retry_safe": False,
            "submission_state": "unknown",
            "spool_job_id": 417,
        },
    )

    blocked = delivery_handler.handle_reprint_production_document_job(
        {
            "job_id": original_job_id,
            "idempotency_key": "delivery-27-uncertain-reprint",
            "requested_by": "operator:test",
        }
    )
    reprint = delivery_handler.handle_reprint_production_document_job(
        {
            "job_id": original_job_id,
            "idempotency_key": "delivery-27-uncertain-reprint",
            "requested_by": "operator:test",
            "confirmed_after_queue_check": True,
        }
    )

    assert blocked["status"] == "failed"
    assert "confirm" in blocked["message"].lower()
    assert reprint["status"] == "pending"
    assert reprint["id"] != original_job_id
    assert reprint["data"]["reprint_of"] == original_job_id
    assert reprint["data"]["reprint_reason"] == "operator_confirmed_after_queue_check"


def test_partial_queue_creation_is_cancelled_and_reported_before_worker_starts(
    delivery_handler: IPCHandler,
    tmp_path: Path,
):
    first_packet = tmp_path / "FIRST.pdf"
    write_pdf(first_packet)
    delivery_handler.handle_generate_work_order_packet.return_value = {
        "packets": [
            {"part_number": "FIRST", "qty": 1, "output_path": str(first_packet)},
            {"part_number": "BROKEN", "qty": 1},
        ],
        "merged_path": str(tmp_path / "WORK_ORDERS.pdf"),
    }

    outcome = delivery_handler.handle_deliver_individual_work_orders(_print_request("delivery-27-partial"))

    assert outcome["status"] == "failed"
    print_jobs = delivery_handler.db.list_jobs(job_type="print_document")
    assert [job["status"] for job in print_jobs] == ["cancelled"]
    delivery_handler._ensure_job_worker.assert_not_called()


def test_completed_job_reprint_is_explicit_audited_and_idempotent(
    delivery_handler: IPCHandler,
):
    delivery = delivery_handler.handle_deliver_individual_work_orders(_print_request())
    original_job_id = delivery["print_jobs"][0]["id"]
    delivery_handler.db.start_job(original_job_id)
    delivery_handler.db.complete_job(
        original_job_id,
        {"submission_state": "submitted", "spool_job_id": 417},
    )
    request = {
        "job_id": original_job_id,
        "idempotency_key": "delivery-27-reprint",
        "requested_by": "operator:test",
    }

    first = delivery_handler.handle_reprint_production_document_job(request)
    replay = delivery_handler.handle_reprint_production_document_job(request)

    assert first["id"] != original_job_id
    assert first["id"] == replay["id"]
    assert first["status"] == "pending"
    assert first["data"]["reprint_of"] == original_job_id
    assert first["data"]["requested_by"] == "operator:test"
    assert replay["replayed"] is True
    assert len(delivery_handler.db.list_jobs(job_type="print_document")) == 2

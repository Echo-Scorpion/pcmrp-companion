"""IPC contract tests for full Production Book delivery."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

import pytest

from book_builder.main import IPCHandler
from tests.pdf_fixtures import write_pdf
from tests.test_production_planning_baseline import planning_handler as planning_handler


@pytest.fixture
def book_delivery_handler(tmp_path: Path):
    book_path = tmp_path / "BOOK_UTLN7000.pdf"
    write_pdf(book_path)

    handler = IPCHandler(db_path=str(tmp_path / "book-delivery.db"), snapshot_db_path=str(tmp_path / "snapshot.db"))
    handler._ensure_job_worker = MagicMock()
    handler._get_production_documents().generate_production_book = MagicMock(
        return_value={
            "output_path": str(book_path),
            "shared_copy": None,
            "sections": [
                {"name": "cover", "path": str(tmp_path / "cover.pdf")},
                {"name": "wo_fab-bracket", "path": str(tmp_path / "work-order.pdf")},
                {"name": "drawing_fab-bracket", "path": str(tmp_path / "drawing.pdf")},
            ],
            "drawings_found": 1,
            "drawings_missing": 0,
            "missing_part_numbers": [],
            "planning": {"authoritative_path": "canonical"},
        }
    )

    try:
        yield handler
    finally:
        handler.close()


def test_pdf_book_delivery_is_durable_and_idempotent(book_delivery_handler: IPCHandler):
    request = {
        "idempotency_key": "book-28-pdf",
        "aerials": ["UTLN7000"],
        "delivery_mode": "pdf",
        "output_path": "C:/sanitized/output",
        "requested_by": "operator:test",
    }

    first = book_delivery_handler.handle_deliver_production_book(request)
    replay = book_delivery_handler.handle_deliver_production_book(request)

    assert first["status"] == "completed"
    assert first["document_type"] == "full_production_book"
    assert first["output_path"].endswith("BOOK_UTLN7000.pdf")
    assert [section["name"] for section in first["sections"]] == [
        "cover",
        "wo_fab-bracket",
        "drawing_fab-bracket",
    ]
    assert first["delivery_id"] == replay["delivery_id"]
    assert replay["replayed"] is True
    book_delivery_handler._get_production_documents().generate_production_book.assert_called_once()

    evidence = book_delivery_handler.handle_get_production_document_delivery({"delivery_id": first["delivery_id"]})
    assert [event["to_state"] for event in evidence["events"]] == [
        "pending",
        "running",
        "completed",
    ]


@pytest.mark.parametrize("copies", [0, -1, 1.5, True, "invalid"])
def test_invalid_book_copy_count_is_durably_rejected(book_delivery_handler, copies):
    request = {
        "idempotency_key": "invalid-copies",
        "aerials": ["UTLN7000"],
        "delivery_mode": "print",
        "printer_name": "Test Printer",
        "copies": copies,
    }
    result = book_delivery_handler.handle_deliver_production_book(request)
    assert result["status"] == "failed"
    assert "positive whole number" in result["message"]
    book_delivery_handler._get_production_documents().generate_production_book.assert_not_called()
    book_delivery_handler._ensure_job_worker.assert_not_called()
    replay = book_delivery_handler.handle_deliver_production_book(request)
    assert replay["delivery_id"] == result["delivery_id"]


def test_print_book_delivery_preserves_group_order_without_duplicate_submission(
    book_delivery_handler: IPCHandler,
    tmp_path: Path,
):
    loose_path = tmp_path / "01-loose.pdf"
    stapled_path = tmp_path / "02-work-order.pdf"
    write_pdf(loose_path)
    write_pdf(stapled_path)
    book_delivery_handler._get_production_documents().generate_production_book = MagicMock(
        return_value={
            "print_jobs": [
                {
                    "output_path": str(loose_path),
                    "document_name": "Production Book group 1 of 2",
                    "section_names": ["cover", "top_level_bom_utln7000"],
                    "staple": False,
                },
                {
                    "output_path": str(stapled_path),
                    "document_name": "Production Book group 2 of 2",
                    "section_names": ["wo_fab-bracket", "drawing_fab-bracket"],
                    "staple": True,
                },
            ],
            "stapled_groups": 1,
            "loose_sections": 1,
            "planning": {"authoritative_path": "canonical"},
        }
    )
    request = {
        "idempotency_key": "book-28-print",
        "aerials": ["UTLN7000"],
        "delivery_mode": "print",
        "printer_name": "Test Printer",
        "copies": 1,
        "staple_position": "StapleTopLeft",
        "staple": True,
        "requested_by": "operator:test",
    }

    first = book_delivery_handler.handle_deliver_production_book(request)
    replay = book_delivery_handler.handle_deliver_production_book(request)

    assert first["status"] == "submitted"
    assert first["jobs_sent"] == 2
    assert [job["id"] for job in first["print_jobs"]] == [job["id"] for job in replay["print_jobs"]]
    assert [job["data"]["sequence"] for job in first["print_jobs"]] == [1, 2]
    assert [job["data"]["section_names"] for job in first["print_jobs"]] == [
        ["cover", "top_level_bom_utln7000"],
        ["wo_fab-bracket", "drawing_fab-bracket"],
    ]
    assert [job["data"]["staple_position"] for job in first["print_jobs"]] == [
        "None",
        "StapleTopLeft",
    ]
    assert all(job["data"]["document_type"] == "full_production_book" for job in first["print_jobs"])
    assert replay["replayed"] is True
    book_delivery_handler._get_production_documents().generate_production_book.assert_called_once()


def test_book_delivery_queues_generated_groups_through_production_documents(planning_handler, tmp_path):
    from book_builder.production_operations import ProductionOperations
    from tests.test_print_resolution import drawing

    handler = planning_handler
    drawing(tmp_path / "ASSY-FRAME.pdf", "SYNTHETIC DRAWING")
    handler.db.set_config("drawings_path", str(tmp_path))
    documents = handler._get_production_documents()
    owner = ProductionOperations(
        db=handler.db,
        packet_builder=documents.generate_individual_work_orders,
        book_builder=documents.generate_production_book,
        start_print_worker=lambda: None,
        book_preparer=documents.prepare_production_book,
        prepared_book_renderer=documents.render_prepared_book,
    )
    request = {
        "aerials": ["UTLN1000"],
        "sections": {
            "cover": True,
            "shortage": False,
            "shipout": False,
            "checklist": False,
            "top_level_bom": False,
            "expanded_boms": False,
            "bom_comments": False,
            "work_orders": {"WELD": True},
        },
    }
    reviewed = owner.prepare_production_book(request)
    result = owner.deliver_production_book(
        {
            **request,
            "preparation_id": reviewed["preparation_id"],
            "accepted_warning_ids": reviewed["warning_ids"],
            "idempotency_key": "real-book-route",
            "delivery_mode": "print",
            "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-BOOK",
            "staple_position": "StapleTopLeft",
        }
    )
    assert result["status"] == "submitted", result
    assert result["jobs_sent"] == 2
    assert [job["data"]["section_names"] for job in result["print_jobs"]] == [
        ["cover", "divider_WELD"],
        ["wo_ASSY-FRAME", "drawing_ASSY-FRAME"],
    ]
    assert [job["data"]["staple_position"] for job in result["print_jobs"]] == ["None", "StapleTopLeft"]


def test_partial_book_delivery_is_explicit_and_retries_only_the_failed_group(
    book_delivery_handler: IPCHandler,
    tmp_path: Path,
):
    paths = [tmp_path / "group-1.pdf", tmp_path / "group-2.pdf"]
    for path in paths:
        write_pdf(path)
    book_delivery_handler._get_production_documents().generate_production_book = MagicMock(
        return_value={
            "print_jobs": [
                {
                    "output_path": str(path),
                    "document_name": f"Production Book group {index} of 2",
                    "section_names": [f"section_{index}"],
                    "staple": False,
                }
                for index, path in enumerate(paths, start=1)
            ]
        }
    )
    request = {
        "idempotency_key": "book-28-partial",
        "aerials": ["UTLN7000"],
        "delivery_mode": "print",
        "printer_name": "Test Printer",
        "requested_by": "operator:test",
    }
    submitted = book_delivery_handler.handle_deliver_production_book(request)
    completed_id, failed_id = [job["id"] for job in submitted["print_jobs"]]

    assert book_delivery_handler.db.start_job(completed_id)
    book_delivery_handler.db.complete_job(completed_id, {"success": True, "spool_job_id": 41})
    assert book_delivery_handler.db.start_job(failed_id)
    book_delivery_handler.db.fail_job(
        failed_id,
        "printer unavailable",
        details={"retry_safe": True, "submission_state": "not_submitted"},
    )

    partial = book_delivery_handler.handle_get_production_document_delivery({"delivery_id": submitted["delivery_id"]})

    assert partial["status"] == "partial"
    assert partial["job_summary"] == {
        "total": 2,
        "pending": 0,
        "running": 0,
        "completed": 1,
        "failed": 1,
        "cancelled": 0,
    }
    assert partial["retry_allowed"] is True

    retried = book_delivery_handler.handle_retry_production_document_job(
        {"job_id": failed_id, "requested_by": "operator:test"}
    )
    assert retried["id"] == failed_id
    assert retried["status"] == "pending"
    assert book_delivery_handler.db.get_job(completed_id)["status"] == "completed"
    replay = book_delivery_handler.handle_deliver_production_book(request)
    assert [job["id"] for job in replay["print_jobs"]] == [completed_id, failed_id]


def test_confirmed_reprint_supersedes_uncertain_group_and_unblocks_book(
    book_delivery_handler: IPCHandler,
    tmp_path: Path,
):
    paths = [tmp_path / "uncertain-group.pdf", tmp_path / "later-group.pdf"]
    for path in paths:
        write_pdf(path)
    book_delivery_handler._get_production_documents().generate_production_book = MagicMock(
        return_value={
            "print_jobs": [
                {
                    "output_path": str(path),
                    "document_name": f"Production Book group {index} of 2",
                    "section_names": [f"section_{index}"],
                    "staple": False,
                }
                for index, path in enumerate(paths, start=1)
            ],
        }
    )
    submitted = book_delivery_handler.handle_deliver_production_book(
        {
            "idempotency_key": "book-28-confirmed-reprint",
            "aerials": ["UTLN7000"],
            "delivery_mode": "print",
            "printer_name": "Test Printer",
            "requested_by": "operator:test",
        }
    )
    original_id, later_id = [job["id"] for job in submitted["print_jobs"]]

    assert book_delivery_handler.db.claim_next_job("print_document")["id"] == original_id
    book_delivery_handler.db.fail_job(
        original_id,
        "submission outcome unknown",
        details={"retry_safe": False, "submission_state": "unknown"},
    )
    assert book_delivery_handler.db.claim_next_job("print_document") is None

    replacement = book_delivery_handler.handle_reprint_production_document_job(
        {
            "job_id": original_id,
            "idempotency_key": "book-28-confirmed-reprint:replacement:1",
            "confirmed_after_queue_check": True,
            "requested_by": "operator:test",
        }
    )
    assert replacement["data"]["sequence"] == 1
    assert replacement["data"]["supersedes_job_id"] == original_id
    assert book_delivery_handler.db.claim_next_job("print_document")["id"] == replacement["id"]
    book_delivery_handler.db.complete_job(replacement["id"], {"success": True})

    assert book_delivery_handler.db.claim_next_job("print_document")["id"] == later_id
    book_delivery_handler.db.complete_job(later_id, {"success": True})

    completed = book_delivery_handler.handle_get_production_document_delivery({"delivery_id": submitted["delivery_id"]})
    assert completed["status"] == "completed"
    assert completed["completed_job_ids"] == [replacement["id"], later_id]
    assert completed["superseded_job_ids"] == [original_id]

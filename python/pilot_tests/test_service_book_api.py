"""Authenticated Book preparation and verified ordered original downloads."""

import asyncio
import base64
import json
import threading
from hashlib import sha256
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pypdf import PdfReader

from book_builder.service import book_results, report_service
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_frozen_document_worker import frozen_worker  # noqa: F401
from pilot_tests.test_individual_service import library  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_individual_api import api  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR


def test_guarded_book_admission_checks_current_inputs_and_replays_original_after_publication(
    api,  # noqa: F811
    reports,  # noqa: F811
    library,  # noqa: F811
    monkeypatch,
):
    _, service, _, send = api
    publications, selected, _ = library
    body = {
        "expected_context": {"instance_id": str(reports[5].instance_id), "actor_sid": ADMIN.sid},
        "generation_id": reports[2].generation_id,
        "policy_revision": "1",
        "business_date": planning_as_of_date(),
        "library": {"resource_id": selected.resource.resource_id, "generation_id": selected.generation_id},
        "sales_order": ["SO1"],
        "sections": {},
        "check_current_library": True,
    }

    async def run():
        with service.worker():
            for stale in (
                {"library": None},
                {"library": body["library"] | {"generation_id": "0" * 64}},
                {"library": body["library"] | {"resource_id": str(uuid4())}},
                {"generation_id": "0" * 64},
                {"policy_revision": "2"},
                {"business_date": "2000-01-01"},
            ):
                code, error = await send("/books/prepare", body | stale, command_id=str(uuid4()))
                assert code == 409 and error["reason"] == "stale_basis", stale
            assert not service._admitted.is_set()
            identity = str(uuid4())
            code, admitted = await send("/books/prepare", body, command_id=identity)
            assert code == 200 and admitted["state"] == "queued" and service._admitted.is_set()
            service.wait_for_admission()
            assert not service._admitted.is_set()
            # A lost acknowledgement recovers the exact original after the library changes.
            with monkeypatch.context() as patch:
                patch.setattr(publications, "current_selection", lambda: None)
                assert await send("/books/prepare", body, command_id=identity) == (200, admitted)
                code, error = await send("/books/prepare", body, command_id=str(uuid4()))
                assert code == 409 and error["reason"] == "stale_basis"
                code, empty = await send("/books/prepare", body | {"library": None}, command_id=str(uuid4()))
                assert code == 200 and empty["job_id"] != admitted["job_id"]
            with monkeypatch.context() as patch:
                patch.setattr(publications, "current_selection", Mock(side_effect=ValueError("bad pointer")))
                code, error = await send("/books/prepare", body | {"library": None}, command_id=str(uuid4()))
                assert code == 409 and error["reason"] == "stale_basis"
                assert await send("/books/prepare", body, command_id=identity) == (200, admitted)

    asyncio.run(run())


async def _download_original(send, job_id, artifact, target):
    """Check every chunk before using a signed Book original as client test evidence."""
    query = {"job_id": job_id, "artifact_id": artifact["artifact_id"], "sha256": artifact["sha256"]}
    with target.open("xb") as saved:
        offset = 0
        while offset is not None:
            status, chunk = await send("/books/pdf-content", query | {"offset": offset})
            assert status == 200
            data = base64.b64decode(chunk["data_base64"], validate=True)
            assert data and saved.tell() + len(data) <= artifact["byte_length"]
            saved.write(data)
            offset = chunk["next_offset"]
            if offset is not None:
                assert offset == saved.tell()
    assert target.stat().st_size == artifact["byte_length"]
    assert sha256(target.read_bytes()).hexdigest() == artifact["sha256"]


@pytest.mark.timeout(150, func_only=True)
@pytest.mark.parametrize("api", ["source", "frozen"], indirect=True)
def test_book_routes_deliver_only_actor_owned_originals(api, reports, library, monkeypatch, tmp_path):  # noqa: F811
    _operations, service, execution, send = api
    selected = library[1]
    context = {"instance_id": str(reports[5].instance_id), "actor_sid": ADMIN.sid}
    selection = {
        "expected_context": context,
        "generation_id": reports[2].generation_id,
        "policy_revision": "1",
        "business_date": planning_as_of_date(),
        "library": {"resource_id": selected.resource.resource_id, "generation_id": selected.generation_id},
        "sales_order": ["SO1"],
        "forced_work_order_part_numbers": ["COMP"],
        "sections": {"checklist": False, "production_orders_report": True},
    }

    async def exercise():
        with service.worker():
            denied, _ = await send("/books/prepare", selection, command_id=str(uuid4()), actor=OPERATOR)
            assert denied == 409
            status, prepared = await send("/books/prepare", selection, command_id=str(uuid4()))
            assert status == 200 and prepared["state"] == "queued"
            status, _ = await send("/books/job-status", {"job_id": prepared["job_id"], "wait_ms": 1}, actor=OPERATOR)
            assert status == 404
            status, waiting = await send(
                "/books/job-status", {"job_id": prepared["job_id"], "wait_ms": 1, "components": {}}
            )
            assert status == 200 and waiting["state"] == "queued" and waiting["reviewed"] is None
            assert service.step()
            status, prepared = await send("/books/job-status", {"job_id": prepared["job_id"]})
            assert status == 200 and prepared["state"] == "completed"
            assert prepared["reviewed"]["root_parts"] == ["UTLN-TEST"]
            assert prepared["reviewed"]["planning"]["writes_permitted"] is False
            assert prepared["reviewed"].get("components") is None
            with monkeypatch.context() as patch:
                validator = Mock(wraps=book_results.book_preparation_result)
                patch.setattr(book_results, "book_preparation_result", validator)
                status, page = await send("/books/job-status", {"job_id": prepared["job_id"], "components": {}})
                validator.assert_not_called()
            assert status == 200
            components = page["reviewed"]["components"]
            assert components["first_unit"] == "UTLN-TEST"
            assert components["unit_parts"] == ["UTLN-TEST"]
            assert components["sales_order"] == "SO1"
            assert components["selection"]["forced_work_order_part_numbers"] == ["COMP"]
            assert components["component_count"] >= len(components["rows"])
            assert any(row["part_number"] == "COMP" for row in components["rows"])
            status, completed = await send(
                "/books/job-status", {"job_id": prepared["job_id"], "wait_ms": 750, "components": {}}
            )
            assert status == 200 and completed["reviewed"]["components"] == components
            status, _ = await send("/books/job-status", {"job_id": prepared["job_id"], "components": {"packet": 500}})
            assert status == 404
            assert "resource" not in prepared["reviewed"]
            assert str(execution.workspace) not in json.dumps(prepared)

            body = {
                "expected_context": context,
                "preparation_id": prepared["job_id"],
                "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
                "delivery_mode": "print",
            }
            identity = str(uuid4())
            status, generated = await send("/books/generate", body, command_id=identity)
            assert status == 200 and generated["state"] == "queued"
            assert service.step()
            status, generated = await send("/books/job-status", {"job_id": generated["job_id"]})
            assert status == 200 and generated["state"] == "completed"
            assert await send("/books/generate", body, command_id=identity) == (200, generated)
            assert "relative_path" not in json.dumps(generated)

            groups = generated["delivery"]["originals"]
            assert groups[0]["section_names"][0] == "cover"
            assert any(group["section_names"] == ["wo_COMP", "drawing_COMP"] for group in groups)
            artifact = groups[0]["artifact"]
            query = {
                "job_id": generated["job_id"],
                "artifact_id": artifact["artifact_id"],
                "sha256": artifact["sha256"],
            }
            group_id = str(uuid4())
            claim = {**query, "expected_context": context, "device_id": str(uuid4())}
            assert (await send("/books/print-claim", claim, command_id=group_id, actor=OPERATOR))[0] == 409
            assert (await send("/books/print-claim", claim | {"sha256": "0" * 64}, command_id=group_id))[0] == 404
            alternate = claim | {"device_id": str(uuid4())}
            alternate_group = str(uuid4())
            responses = await asyncio.gather(
                send("/books/print-claim", claim, command_id=group_id),
                send("/books/print-claim", alternate, command_id=alternate_group),
            )
            assert sorted(status for status, _ in responses) == [200, 409]
            winner, winner_id = (claim, group_id) if responses[0][0] == 200 else (alternate, alternate_group)
            expected = {
                "contract": "companion-v1",
                "context": context,
                "job_id": generated["job_id"],
                "device_id": winner["device_id"],
                "group_id": winner_id,
            }
            assert await send("/books/print-claim", winner, command_id=winner_id) == (200, expected)
            assert await send("/books/print-claim", winner, command_id=str(uuid4())) == (
                409,
                {"error": "already_claimed"},
            )
            status, _ = await send("/books/pdf-content", query, actor=OPERATOR)
            assert status == 404
            status, chunk = await send("/books/pdf-content", query)
            assert status == 200 and chunk["next_offset"] is None
            assert sha256(base64.b64decode(chunk["data_base64"], validate=True)).hexdigest() == artifact["sha256"]
            status, _ = await send("/work-orders/pdf-content", query)
            assert status == 404

            status, pdf_job = await send("/books/generate", body | {"delivery_mode": "pdf"}, command_id=str(uuid4()))
            assert status == 200 and service.step()
            status, pdf_job = await send("/books/job-status", {"job_id": pdf_job["job_id"]})
            assert status == 200 and pdf_job["state"] == "completed"
            assert pdf_job["delivery"]["preparation_id"] == prepared["job_id"]
            [merged] = pdf_job["delivery"]["originals"]
            assert merged["section_names"] == [name for group in groups for name in group["section_names"]]
            original = merged["artifact"]
            saved_path = tmp_path / "reviewed-book.pdf"
            await _download_original(send, pdf_job["job_id"], original, saved_path)
            pages = PdfReader(saved_path).pages
            assert len(pages) == original["page_count"] and "PRODUCTION BOOK" in pages[0].extract_text()

            # Preserve the ordered synthetic originals for the Rust in-memory spool check.
            # A merged Book and its print groups should cover the same number of pages.
            evidence = tmp_path / "print-evidence"
            evidence.mkdir()
            outputs = []
            for number, group in enumerate(groups, 1):
                target = evidence / f"print-group-{number:03d}.pdf"
                await _download_original(send, generated["job_id"], group["artifact"], target)
                assert len(PdfReader(target).pages) == group["artifact"]["page_count"]
                outputs.append(group | {"file": target.name})
            assert sum(group["artifact"]["page_count"] for group in groups) == len(pages)
            (evidence / "evidence.json").write_text(json.dumps({"outputs": {"print": outputs}}), encoding="utf-8")

            read = report_service.read_report_chunk
            started, release = threading.Barrier(3), threading.Event()

            def hold(*args):
                value = read(*args)
                started.wait(timeout=10)
                if not release.wait(10):
                    raise TimeoutError("Book original read was not released")
                return value

            monkeypatch.setattr(report_service, "read_report_chunk", hold)
            pending = [asyncio.create_task(send("/books/pdf-content", query)) for _ in range(2)]
            try:
                await asyncio.to_thread(started.wait, timeout=10)
                assert await send("/books/pdf-content", query) == (503, {"error": "capacity"})
                assert (await send("/books/job-status", {"job_id": generated["job_id"]}))[0] == 200
                assert (await send("/inventory/query", {"limit": 1}))[0] == 200
            finally:
                release.set()
                replies = await asyncio.gather(*pending)
            assert [status for status, _ in replies] == [200, 200]
            assert replies[0] == replies[1]

    asyncio.run(exercise())

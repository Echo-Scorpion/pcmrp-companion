"""The signed document service retains an explained repeat without making a job."""

import asyncio
import json
from uuid import uuid4

import pytest

from pilot_tests.test_individual_service import library as library
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_individual_api import api as api
from pilot_tests.test_service_individual_api import body
from pilot_tests.test_service_policy import OPERATOR


@pytest.mark.timeout(240, func_only=True)
def test_saved_book_and_manual_top_up_keep_originals_and_actor_ownership(api, reports, library):  # noqa: F811
    _, service, _, send = api
    selected = body(reports, library[1])
    context = selected["expected_context"]
    book = {key: value for key, value in selected.items() if key != "items"} | {
        "sales_order": ["SO1"],
        "forced_work_order_part_numbers": ["COMP"],
        "sections": {"checklist": False},
    }

    async def complete(family, operation, payload, command_id=None):
        status, pending = await send(f"/{family}/{operation}", payload, command_id=command_id or str(uuid4()))
        assert status == 200 and pending["state"] == "queued"
        assert await asyncio.to_thread(service.step)
        status, result = await send(f"/{family}/job-status", {"job_id": pending["job_id"]})
        assert status == 200 and result["state"] == "completed"
        return result

    def generate(prepared):
        return {
            "expected_context": context,
            "preparation_id": prepared["job_id"],
            "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
        }

    async def run():
        with service.worker():
            previous = await complete("books", "prepare", book)
            original = await complete("books", "generate", generate(previous) | {"delivery_mode": "pdf"})
            manual = await complete("work-orders", "prepare", selected)
            identity = {"job_id": manual["job_id"]}
            for other in (previous, original):
                query = identity | {"compare_book_id": other["job_id"]}
                status, result = await send("/work-orders/job-status", query)
                assert status == 200
                overlap = result.pop("overlap")
                assert result == manual
                assert overlap["preparation_id"] == previous["job_id"]
                assert overlap["generated"] is (other is original)
                build = overlap["builds"][0]
                assert build["sales_order"] == "SO1" and build["unit_parts"] == ["UTLN-TEST"]
                assert build["lines"][0]["part_number"] == "COMP"
                assert "resource" not in json.dumps(overlap)
                assert (await send("/work-orders/job-status", query, actor=OPERATOR))[0] == 404
            wrong = identity | {"compare_book_id": manual["job_id"]}
            assert (await send("/work-orders/job-status", wrong))[0] == 404
            reason = {"book_job_id": original["job_id"], "packet_number": 1, "reason": "Separate repair"}
            request = generate(manual) | {"separate_request": reason}
            for invalid, code in (({"packet_number": 2}, 404), ({"qty": 2}, 400), ({"reason": " "}, 400)):
                changed = request | {"separate_request": reason | invalid}
                assert (await send("/work-orders/generate", changed, command_id=str(uuid4())))[0] == code
            command_id = str(uuid4())
            pdf = await complete("work-orders", "generate", request, command_id)
            assert pdf["separate_request"] == reason
            assert pdf["pdf"]["packets"][0]["qty"] == 3
            check = {"job_id": pdf["job_id"], "packet_number": 1}
            status, inspected = await send("/work-orders/job-status", check)
            assert status == 200
            packet = inspected.pop("packet_status")
            assert inspected == pdf and packet["state"] == "unconnected"
            assert packet["release"] is packet["progress"] is packet["materials"] is None
            assert packet["packet"]["document_job_id"] == pdf["job_id"]
            assert packet["packet"]["artifact_sha256"] == pdf["pdf"]["packets"][0]["artifact"]["sha256"]
            assert (await send("/work-orders/job-status", check, actor=OPERATOR))[0] == 404
            assert (await send("/work-orders/job-status", check | {"packet_number": 2}))[0] == 404
            assert (await send("/work-orders/job-status", identity | {"packet_number": 1}))[0] == 404
            assert (await send("/work-orders/job-status", check | {"release": True}))[0] == 400
            assert (await send("/work-orders/job-status", check | {"issued": 2}))[0] == 400
            assert (await send("/work-orders/job-status", check | {"good": 5}))[0] == 400
            assert await send("/work-orders/generate", request, command_id=command_id) == (200, pdf)
            changed = request | {"separate_request": reason | {"reason": "Different repair"}}
            assert (await send("/work-orders/generate", changed, command_id=command_id))[0] == 409
            assert await send("/work-orders/job-status", identity) == (200, manual)
            assert await send("/books/job-status", {"job_id": original["job_id"]}) == (200, original)

    asyncio.run(run())

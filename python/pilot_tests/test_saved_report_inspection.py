"""Compare only the enrolled reader's saved input and membership, never regenerated output."""

import asyncio
from uuid import uuid4

import pytest

from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import request
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR
from pilot_tests.test_service_report_api import api as api
from pilot_tests.test_service_report_api import body
from pilot_tests.test_service_report_delivery_api import pdf_query, table_body


@pytest.mark.timeout(150, func_only=True)
def test_saved_report_snapshot_preserves_filters_empty_membership_and_pdf(api, reports):  # noqa: F811
    _, service, _, send = api
    command = request(reports)

    async def read(job_id):
        query = {"job_id": job_id, "include_snapshot": True}
        status, result = await send("/reports/job-status", query)
        assert status == 200
        assert (await send("/reports/job-status", query, actor=OPERATOR))[0] == 404
        snapshot = result.pop("snapshot")
        assert await send("/reports/job-status", {"job_id": job_id}) == (200, result)
        assert snapshot["scope"]["sales_order"] == ["SO1"]
        assert snapshot["table_id"] == command.table_id
        assert snapshot["root_parts"] == ["UTLN-TEST"]
        return snapshot, result

    async def run():
        with service.worker():
            status, queued = await send("/reports/table", table_body(reports, command), command_id=str(uuid4()))
            assert status == 200 and await asyncio.to_thread(service.step)
            snapshot, table = await read(queued["job_id"])
            assert snapshot["items"] is None
            assert any(row["part_number"] == "COMP" and row["net_needed"] == 7 for row in table["table"]["items"])
            selected = body(reports, command) | {
                "visible_parts": [],
                "filter_types": ["CNC Plasma"],
                "filter_needs_only": True,
                "filter_search": "NO MATCH",
            }
            status, queued = await send("/reports/prepare", selected, command_id=str(uuid4()))
            assert status == 200 and await asyncio.to_thread(service.step)
            snapshot, prepared = await read(queued["preparation_id"])
            assert snapshot["items"] == []
            assert snapshot["filter_types"] == ["CNC Plasma"]
            assert snapshot["filter_needs_only"] is True and snapshot["filter_search"] == "NO MATCH"
            status, queued = await send(
                "/reports/generate",
                {
                    "expected_context": selected["expected_context"],
                    "preparation_id": prepared["job_id"],
                    "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
                },
                command_id=str(uuid4()),
            )
            assert status == 200 and await asyncio.to_thread(service.step)
            status, pdf = await send("/reports/job-status", {"job_id": queued["job_id"]})
            assert status == 200 and pdf["pdf"] and "snapshot" not in pdf
            status, original = await send("/reports/pdf-content", pdf_query(pdf))
            assert status == 200
            assert await read(queued["job_id"]) == (snapshot, pdf)
            assert await send("/reports/pdf-content", pdf_query(pdf)) == (200, original)

    asyncio.run(run())

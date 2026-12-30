"""Bounded Report worker, retained result and actor-owned inspection surfaces."""

import asyncio
import json
from dataclasses import replace
from hashlib import sha256
from uuid import uuid4

import pytest

from book_builder.service.document_worker import managed_preparation
from book_builder.service.report_documents import calculate_table, generate_report, prepare_report
from book_builder.service.report_results import report_snapshot, validate_result
from book_builder.service.report_work import CalculateReportTable, GenerateReport
from pilot_tests.test_report_document_inputs import retained as retained
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import request
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR
from pilot_tests.test_service_report_api import api as api
from pilot_tests.test_service_report_delivery_api import table_body


def test_retained_table_binds_optional_breakdown_to_membership_and_totals(retained):  # noqa: F811
    attempt, source, policy, workspace, inputs = retained
    command = CalculateReportTable(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=attempt.command.business_date,
        sales_order=("SO1",),
    )
    result = calculate_table(replace(attempt, command=command), source, policy, policy_revision=1, directory=workspace)
    assert result["view"]["table_id"] == inputs["table_id"]
    snapshot = report_snapshot(command, result)
    assert snapshot.scope.sales_order == ("SO1",) and snapshot.items is None
    assert validate_result(json.dumps(result).encode(), attempt.job_id, command) == result
    breakdown = result["explanations"]["COMP"]
    assert breakdown["contributions"] == [{"sales_order": "SO1", "required": "10", "to_make": "7"}]
    for key, value in (("sales_order", "OUTSIDE"), ("required", "5"), ("to_make", "8")):
        changed = dict(breakdown, contributions=[breakdown["contributions"][0] | {key: value}])
        with pytest.raises(ValueError):
            validate_result(json.dumps(result | {"explanations": {"COMP": changed}}).encode(), attempt.job_id, command)
    legacy = {key: value for key, value in result.items() if key != "explanations"}
    assert validate_result(json.dumps(legacy).encode(), attempt.job_id, command) == legacy


@pytest.mark.parametrize("search,visible", [(None, ("COMP",)), ("NO MATCH", ())])
def test_snapshot_carries_actual_reviewed_membership_and_optional_search(retained, search, visible):  # noqa: F811
    attempt, source, policy, workspace, inputs = retained
    command = attempt.command.model_copy(update={"visible_parts": visible, "filter_search": search})
    result = managed_preparation(
        prepare_report(replace(attempt, command=command), source, policy, policy_revision=1, directory=workspace),
        workspace,
    )
    reviewed = validate_result(json.dumps(result).encode(), attempt.job_id, command)
    snapshot = report_snapshot(command, reviewed)
    assert snapshot.scope.sales_order == ("SO1",)
    assert snapshot.root_parts == tuple(inputs["aerial_parts"])
    assert snapshot.table_id == inputs["table_id"]
    assert snapshot.filter_search == search
    assert tuple(row.part_number for row in snapshot.items) == visible
    assert "resource" not in snapshot.model_dump_json() and "output" not in snapshot.model_dump_json()
    payload = json.dumps(reviewed, separators=(",", ":")).encode()
    generation = GenerateReport(
        command_id=uuid4(),
        generation_id=command.generation_id,
        policy_revision=command.policy_revision,
        business_date=command.business_date,
        preparation_id=attempt.job_id,
        preparation_result_sha256=sha256(payload).hexdigest(),
        accepted_warning_ids=tuple(reviewed["view"]["warning_ids"]),
    )
    output = workspace.parent / "render"
    output.mkdir()
    pdf = generate_report(replace(attempt, job_id=uuid4(), command=generation), payload, directory=output)
    path = output / pdf["relative_path"]
    original = path.read_bytes()
    validated = validate_result(payload, attempt.job_id, command)
    assert report_snapshot(command, validated) == snapshot
    assert validated["view"]["preparation_id"] == pdf["preparation_id"]
    assert sha256(original).hexdigest() == pdf["artifact"]["sha256"] and path.read_bytes() == original


def test_inspection_is_an_explicit_person_scoped_read_of_one_retained_row(api, reports):  # noqa: F811
    _, service, _, send = api

    async def exercise():
        with service.worker():
            status, queued = await send("/reports/table", table_body(reports, request(reports)), command_id=str(uuid4()))
            assert status == 200 and await asyncio.to_thread(service.step)
            identity = {"job_id": queued["job_id"]}
            query = identity | {"explain_part": "COMP"}
            status, original = await send("/reports/job-status", identity)
            assert status == 200 and original["state"] == "completed" and "explanation" not in original
            status, inspected = await send("/reports/job-status", query)
            assert status == 200
            explanation = inspected.pop("explanation")
            assert inspected == original
            assert explanation["part_number"] == "COMP"
            assert explanation["contributions"] == [{"sales_order": "SO1", "required": "10", "to_make": "7"}]
            assert (await send("/reports/job-status", query, actor=OPERATOR))[0] == 404
            assert (await send("/reports/job-status", query | {"explain_part": "OTHER"}))[0] == 404
            assert (await send("/reports/job-status", query | {"qty": 250}))[0] == 400

    asyncio.run(exercise())

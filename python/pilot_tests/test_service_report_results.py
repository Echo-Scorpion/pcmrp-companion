"""Retained result validation preserves canonical identity and usable captures."""

import base64
import copy
import json
from hashlib import sha256
from uuid import UUID, uuid4

import pytest

from book_builder.document_preparation import planning_document_metadata, report_content_request, report_table_id
from book_builder.service.document_worker import managed_preparation
from book_builder.service.report_documents import prepare_report
from book_builder.service.report_jobs import ReportConflict, ReportJobs
from book_builder.service.report_results import validate_result
from book_builder.service.report_work import CalculateReportTable, PrepareReport
from pilot_tests.test_report_document_inputs import retained as retained
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR
from pilot_tests.test_service_report_jobs import requests
from pilot_tests.test_source_publication import INSTANCE


@pytest.fixture
def results(retained):  # noqa: F811
    attempt, source, policy, directory, inputs = retained
    prepared = managed_preparation(
        prepare_report(attempt, source, policy, policy_revision=1, directory=directory), directory
    )
    command = PrepareReport.model_validate_json(attempt.command.model_dump_json())
    table_command = CalculateReportTable(
        command_id=uuid4(),
        generation_id=command.generation_id,
        policy_revision=command.policy_revision,
        business_date=command.business_date,
        aerials=command.aerials,
        sales_order=command.sales_order,
        unit_types=command.unit_types,
    )
    table = {
        "schema": "managed-report-table-1",
        "view": {
            "table_id": inputs["table_id"],
            "aerial_parts": inputs["aerial_parts"],
            "items": inputs["items"],
            "planning": planning_document_metadata(inputs["plan"], prepared["view"]["source"]),
        },
    }
    return attempt.job_id, command, prepared, table_command, table


def encoded(value):
    return json.dumps(value, allow_nan=False).encode()


def test_actual_preparation_and_table_pass_the_shared_result_contract(results):
    preparation_id, command, prepared, table_command, table = results
    assert validate_result(encoded(prepared), preparation_id, command) == prepared
    assert validate_result(encoded(table), uuid4(), table_command) == table


@pytest.mark.parametrize("change", ["rows", "scope", "digest"])
def test_table_identity_is_checked_against_original_rows_and_scope(results, change):
    _, _, _, command, original = results
    table = copy.deepcopy(original)
    if change == "rows":
        table["view"]["items"][0]["net_needed"] += 1
    elif change == "scope":
        command = command.model_copy(update={"sales_order": ("OTHER",)})
    else:
        table["view"]["table_id"] = "0" * 64
    with pytest.raises(ValueError, match="identity"):
        validate_result(encoded(table), uuid4(), command)


def test_table_numeric_representation_survives_validation_for_its_identity(results):
    _, _, _, command, original = results
    table = copy.deepcopy(original)
    table["view"]["items"][0]["lead_days"] = 1
    view = table["view"]
    view["table_id"] = report_table_id(command.model_dump(mode="json"), view["planning"], view["items"])
    result = validate_result(encoded(table), uuid4(), command)
    assert result == table and type(result["view"]["items"][0]["lead_days"]) is int


@pytest.mark.parametrize("missing", ["items", "aerial_parts", "source_selections", "view"])
def test_correct_hash_cannot_make_an_incomplete_capture_completed(results, missing):
    preparation_id, command, original, _, _ = results
    prepared = copy.deepcopy(original)
    captured = json.loads(base64.b64decode(prepared["resource"]["data_base64"], validate=True))
    if missing == "view":
        captured["view"] = {"preparation_id": preparation_id.hex}
        prepared["view"] = captured["view"]
    else:
        captured.pop(missing)
    data = encoded(captured)
    prepared["resource"].update(
        sha256=sha256(data).hexdigest(), byte_length=len(data), data_base64=base64.b64encode(data).decode()
    )
    with pytest.raises(ValueError):
        validate_result(encoded(prepared), preparation_id, command)


def test_incomplete_but_hash_consistent_preparation_cannot_publish_in_enrolled_sql(reports):  # noqa: F811
    jobs = ReportJobs(reports[5], source_instance=UUID(INSTANCE))
    _, command = requests(reports)
    job = jobs.admit(OPERATOR, command)
    attempt = jobs.claim(boot_id=uuid4())
    view = {"preparation_id": job.job_id.hex}
    captured = {
        "version": 1,
        "kind": "production_orders_report",
        "view": view,
        "request": report_content_request(command.model_dump(mode="json")),
        "planning": {"as_of_date": command.business_date.isoformat(), "writes_permitted": False},
    }
    data = encoded(captured)
    result = {
        "view": view,
        "resource": {
            "schema": "managed-report-preparation-1",
            "sha256": sha256(data).hexdigest(),
            "byte_length": len(data),
            "data_base64": base64.b64encode(data).decode(),
        },
    }
    with pytest.raises(ReportConflict, match="invalid_result"):
        jobs.finish(attempt, result=encoded(result), cleanup_verified=True)
    assert jobs.read(OPERATOR, job.job_id).state == "running"
    with pytest.raises(KeyError):
        jobs.result(OPERATOR, job.job_id)
    jobs.finish(attempt, error="preparation_failed", cleanup_verified=True)

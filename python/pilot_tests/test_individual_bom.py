"""Manual BOM review shares Individual capture and never substitutes Book allocation."""

import json
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

import psycopg
import pytest

from book_builder.service.individual_documents import calculate_individual_bom
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.report_documents import ReportWorkError
from book_builder.service.report_work import CalculateIndividualBom, ReportAttempt
from pilot_tests.test_individual_document_inputs import retained as retained
from pilot_tests.test_individual_native_preparation import owner as owner


def test_owned_bom_keeps_unit_requirements_despite_available_stock(retained, monkeypatch):  # noqa: F811
    query, source, policy, _library, workspace = retained
    command = CalculateIndividualBom(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        part_number="UTLN-TEST",
    )
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    before = sha256((source.directory / "snapshot.db").read_bytes()).hexdigest()

    def forbidden(*_args, **_kwargs):
        pytest.fail("Manual BOM child attempted backend SQL access")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    result = calculate_individual_bom(attempt, source, policy, policy_revision=1, directory=workspace)
    assert result["bom_id"] == attempt.job_id.hex and result["unit_quantity"] == 1
    root = result["root"]
    assert root["part_number"] == "UTLN-TEST" and root["qty_required"] == 1
    assert [
        (row["part_number"], row["qty_per"], row["qty_required"], row["on_hand"], row["ticket_type"])
        for row in root["children"]
    ] == [("COMP", 10, 10, 100, "CNC Plasma")]
    assert result["planning"]["as_of_date"] == query.business_date.isoformat()
    assert result["basis"]["generation_id"] == query.generation_id
    assert "override_print_file" not in json.dumps(result)
    assert "planning_path_segment" not in json.dumps(result)
    assert str(source.directory) not in json.dumps(result)
    with LocalInventoryViews().open(source, policy, query.business_date) as view:
        page = view.read("work_order_components", {"part_number": "UTLN-TEST", "offset": 0})["result"]
    assert page["business_date"] == query.business_date.isoformat() and page["part_number"] == "UTLN-TEST"
    assert page["total"] == len(root["children"])
    assert page["rows"] == [
        {
            key: row[key]
            for key in ("part_number", "description", "part_assy", "ticket_type", "qty_per", "qty_required", "on_hand")
        }
        for row in root["children"]
    ]
    assert sha256((source.directory / "snapshot.db").read_bytes()).hexdigest() == before


def test_bom_has_closed_native_profile_and_owned_result(retained, owner):  # noqa: F811
    from book_builder.service.document_protocol import DocumentWork, encode_work

    query, source, policy, _library, _workspace = retained
    command = CalculateIndividualBom(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        part_number="UTLN-TEST",
    )
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    encoded = encode_work(attempt, source, policy, policy_revision=1)
    configuration = json.loads(encoded)
    assert configuration["schema"] == "companion-individual-request-1" and len(configuration) == 14
    assert configuration["individual"] == {"kind": "bom"}
    assert DocumentWork.model_validate_json(encoded).attempt() == attempt
    result = owner.execute(attempt, source, policy, policy_revision=1)
    assert result["bom_id"] == attempt.job_id.hex and result["root"]["children"][0]["qty_required"] == 10
    receipt = json.loads((owner.directory(attempt) / "process.json").read_bytes())
    assert receipt["job_empty"] and receipt["worker_started"] and receipt["worker_resumed"]
    assert receipt["exit_code"] == 0 and not receipt["forced_stop"]
    assert owner.cleanup_verified(attempt)


def test_unknown_manual_bom_is_a_finite_business_rejection(retained):  # noqa: F811
    query, source, policy, _library, workspace = retained
    command = CalculateIndividualBom(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        part_number="NOT-A-PART",
    )
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    with pytest.raises(ReportWorkError, match="no_units"):
        calculate_individual_bom(attempt, source, policy, policy_revision=1, directory=workspace)
    assert not list(workspace.iterdir())


@pytest.mark.parametrize("changed", ["id", "unit_bool", "root", "quantity", "source", "policy", "date", "private"])
def test_bom_result_rejects_changed_identity_basis_or_private_fields(retained, changed):  # noqa: F811
    from book_builder.service.individual_bom import individual_bom_result

    query, source, policy, _library, workspace = retained
    command = CalculateIndividualBom(
        command_id=uuid4(),
        generation_id=query.generation_id,
        policy_revision=1,
        business_date=query.business_date,
        part_number="UTLN-TEST",
    )
    attempt = ReportAttempt(uuid4(), uuid4(), uuid4(), uuid4(), datetime.now(UTC) + timedelta(seconds=120), command)
    result = calculate_individual_bom(attempt, source, policy, policy_revision=1, directory=workspace)
    if changed == "id":
        result["bom_id"] = uuid4().hex
    elif changed == "unit_bool":
        result["unit_quantity"] = True
    elif changed == "root":
        result["root"]["part_number"] = "ANOTHER"
    elif changed == "quantity":
        result["root"]["qty_required"] = 2
    elif changed == "source":
        result["basis"]["generation_id"] = "f" * 64
    elif changed == "policy":
        result["basis"]["policy_revision"] = 2
    elif changed == "date":
        result["planning"]["as_of_date"] = "2001-01-01"
    else:
        result["root"]["override_print_file"] = "untrusted.pdf"
    with pytest.raises(ValueError):
        individual_bom_result(json.dumps(result).encode(), attempt.job_id, command)

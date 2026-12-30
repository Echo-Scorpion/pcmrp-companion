"""Prepare from verified retained inputs without SQL, Book adapters or printing."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest

from book_builder.document_preparation import ReportSelectionError, read_preparation
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.report_documents import prepare_report
from book_builder.service.report_work import PrepareReport, ReportAttempt
from pilot_tests.test_service_policy import baseline
from pilot_tests.test_source_publication import generation


@pytest.fixture
def retained(tmp_path):
    root = tmp_path / "generations"
    root.mkdir()
    source = generation(root, stock=-2)
    policy = baseline()
    with LocalInventoryViews().open(source, policy, date(2026, 11, 2)) as view:
        inputs = view.read(
            "report_inputs",
            {
                "sales_order": ["SO1"],
                "aerials": [],
                "unit_types": [],
                "include_sub_assemblies": False,
            },
        )["result"]
    request = PrepareReport(
        command_id=uuid4(),
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date(2026, 11, 2),
        sales_order=("SO1",),
        table_id=inputs["table_id"],
        visible_parts=("COMP",),
    )
    attempt = ReportAttempt(
        uuid4(),
        uuid4(),
        uuid4(),
        uuid4(),
        datetime.now(UTC) + timedelta(seconds=120),
        request,
    )
    workspace = tmp_path / "attempt"
    workspace.mkdir()
    return attempt, source, policy, workspace, inputs


def test_owned_report_capture_preserves_canonical_rows_and_does_not_contact_sql(retained, monkeypatch):
    attempt, source, policy, workspace, inputs = retained

    def forbidden(*_, **__):
        pytest.fail("Report calculation attempted a SQL connection")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    before = sha256((source.directory / "snapshot.db").read_bytes()).hexdigest()
    prepared = prepare_report(attempt, source, policy, policy_revision=1, directory=workspace)
    payload = read_preparation(prepared["resource"], "production_orders_report")
    assert payload["items"] == [row for row in inputs["items"] if row["part_number"] == "COMP"]
    assert payload["items"][0]["net_needed"] == 7
    assert payload["planning"]["as_of_date"] == "2026-11-02"
    assert payload["planning"]["writes_permitted"] is False
    assert payload["request"]["visible_parts"] == ["COMP"] and payload["request"]["output_path"] == ""
    assert Path(prepared["resource"]["path"]).is_relative_to(workspace)
    assert prepared["view"]["preparation_id"] == attempt.job_id.hex
    assert sha256((source.directory / "snapshot.db").read_bytes()).hexdigest() == before


def test_empty_visible_membership_stays_empty(retained):
    attempt, source, policy, workspace, _ = retained
    attempt = replace(attempt, command=attempt.command.model_copy(update={"visible_parts": ()}))
    prepared = prepare_report(attempt, source, policy, policy_revision=1, directory=workspace)
    assert read_preparation(prepared["resource"], "production_orders_report")["items"] == []


def test_enabled_purchased_assembly_is_visible_without_a_manufacturing_quantity(retained):
    attempt, source, policy, workspace, _ = retained
    part_types = tuple(
        part_type.model_copy(update={"sourcing": "buy"}) if part_type.name == "CNC Plasma" else part_type
        for part_type in policy.part_types
    )
    policy = policy.model_copy(update={"part_types": part_types})
    with LocalInventoryViews().open(source, policy, attempt.command.business_date) as view:
        inputs = view.read(
            "report_inputs", {"sales_order": ["SO1"], "aerials": [], "unit_types": [], "include_sub_assemblies": False}
        )["result"]
    [row] = inputs["items"]
    assert (row["part_number"], row["qty_required"], row["on_hand"], row["net_needed"]) == ("COMP", 10, -2, 0)
    shortages = inputs["plan"]["evidence"]["shortages"]
    assert [entry["quantity"] for entry in shortages if entry["part_number"] == "COMP"] == [7]
    command = attempt.command.model_copy(update={"table_id": inputs["table_id"]})
    reviewed = prepare_report(replace(attempt, command=command), source, policy, policy_revision=1, directory=workspace)
    assert read_preparation(reviewed["resource"], "production_orders_report")["items"] == [row]


@pytest.mark.parametrize("changes", [{"sales_order": ("MISSING-ORDER",)}, {"unit_types": ("decal",)}])
def test_unresolved_sales_order_preserves_the_finite_no_units_outcome(retained, changes):
    attempt, source, policy, workspace, _ = retained
    request = attempt.command.model_copy(update=changes)
    with pytest.raises(ReportSelectionError) as rejection:
        prepare_report(replace(attempt, command=request), source, policy, policy_revision=1, directory=workspace)
    assert rejection.value.code == "no_units"
    assert list(workspace.iterdir()) == []


@pytest.mark.parametrize("visible", [("COMP",), None])
def test_service_always_compares_the_reviewed_table_before_creating_output(retained, visible):
    attempt, source, policy, workspace, _ = retained
    command = attempt.command.model_copy(update={"table_id": "f" * 64, "visible_parts": visible})
    with pytest.raises(ReportSelectionError, match="table changed"):
        prepare_report(replace(attempt, command=command), source, policy, policy_revision=1, directory=workspace)
    assert list(workspace.iterdir()) == []


@pytest.mark.parametrize("change", ["generation", "policy"])
def test_other_retained_basis_cannot_be_prepared(retained, change):
    attempt, source, policy, workspace, _ = retained
    revision = 2 if change == "policy" else 1
    if change == "generation":
        source = replace(source, generation_id="f" * 64)
    with pytest.raises(ValueError, match="basis differs"):
        prepare_report(attempt, source, policy, policy_revision=revision, directory=workspace)
    assert list(workspace.iterdir()) == []

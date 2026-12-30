"""Document scope resolves from retained source facts, without an IPC handler."""

from datetime import date
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from book_builder.checklist_manager import ChecklistManager
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_selections import ProductionSelections
from book_builder.service.report_queries import ReportScopeQuery
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


@pytest.mark.parametrize(
    "description,model,expected,approved",
    [
        ("UTLN SKYTEL UTEC ASC", "", "ASC", True),
        ("UTLN35A SKYTEL UTEC ASP", "", "UTLN35A", True),
        ("UTLN41 SKYTEL UTEC ASC", "", "UTLN41", True),
        ("UTLN35A AERIAL", "BASE-MULTI", "UTLN35A", True),
        ("UJI4321 AERIAL", "", "UJI4321", True),
        ("ASC1234 UNIT", "", "ASC1234", True),
        ("UTLN SKYTEL UTEC ASC", "UTLN46", "UTLN46", True),
        ("UTLN SKYTEL UTEC ASC", "UNMAPPED", "UNMAPPED", False),
        ("UTLN SKYTEL UTEC (asc)", "", "ASC", True),
        ("UTLN SKYTEL ASC UTLN41", "", "UTLN", False),
        ("UTLN SKYTEL ASCENDER", "", "UTLN", False),
        ("ASCENDER AERIAL", "", "ASCENDER", False),
        ("UTLN SKYTEL", "", "UTLN", False),
    ],
)
def test_book_model_uses_only_identified_checklist_models(description, model, expected, approved):
    reader = SimpleNamespace(
        get_open_sales_orders=lambda: [{"SONO": "SO-1", "PARTNO": "UTLN-TEST"}],
        get_part=lambda _: {"DESCRIPT": description, "MODEL_NO": " ", "MODELNO": model},
    )
    owner = ProductionSelections(reader, SimpleNamespace(capture=lambda: SimpleNamespace(demands=())))
    for selection in ({"sales_order": ["SO-1"]}, {"aerials": ["UTLN-TEST"]}):
        [unit] = owner.book_units(selection)
        assert unit["model_prefix"] == expected
        assert bool(ChecklistManager.base_filename(unit["model_prefix"])) == approved


@pytest.mark.parametrize(
    "scope,roots,parts",
    [
        ({"sales_order": ["S1000"], "unit_types": ["aerial"]}, ["UTLN1000"], ["ASSY-FRAME", "UTLN1000"]),
        ({"sales_order": ["S1000"], "unit_types": ["kit"]}, [], []),
        ({"aerials": ["UTLN3000"], "sales_order": ["S1000"]}, ["UTLN3000"], ["ASSY-SINGLE", "UTLN3000"]),
        (
            {"sales_order": ["S3000", "S1000"]},
            ["UTLN3000", "UTLN1000"],
            ["ASSY-FRAME", "UTLN1000", "ASSY-SINGLE", "UTLN3000"],
        ),
    ],
)
def test_report_scope_preserves_root_precedence_order_and_type_membership(planning_handler, scope, roots, parts):  # noqa: F811
    handler = planning_handler
    planning = ProductionPlanning(
        snapshot_reader=handler.snap_reader,
        inputs=handler.db.capture_planning_inputs(),
        as_of=date(2026, 11, 2),
    )
    owner = ProductionSelections(handler.snap_reader, planning)
    before = (handler.snapshot.conn.total_changes, handler.db.conn.total_changes)
    result = owner.report_inputs(scope, calculate=planning.production_orders)
    assert result["aerial_parts"] == roots
    assert [row["part_number"] for row in result["items"]] == parts
    assert (handler.snapshot.conn.total_changes, handler.db.conn.total_changes) == before
    if roots:
        assert result["plan"]["as_of_date"] == "2026-11-02"
        assert result["plan"]["writes_permitted"] is False
        assert len(result["table_id"]) == 64
    else:
        assert result == {"aerial_parts": [], "items": []}


def test_scope_and_rows_stay_on_one_capture_when_source_changes(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    planning = ProductionPlanning(snapshot_reader=handler.snap_reader, db=handler.db)
    owner = ProductionSelections(handler.snap_reader, planning)
    scope = {"sales_order": ["S1000"], "unit_types": ["aerial"]}
    before = owner.report_inputs(scope, calculate=planning.production_orders)
    original = owner.sales_order_parts

    def change_after_scope(*args, **kwargs):
        result = original(*args, **kwargs)
        handler.snapshot.conn.execute("UPDATE sales SET qtyord=50 WHERE sono='S1000'")
        handler.snapshot.conn.commit()
        return result

    monkeypatch.setattr(owner, "sales_order_parts", change_after_scope)
    retained = owner.report_inputs(scope, calculate=planning.production_orders)
    assert retained == before
    monkeypatch.setattr(owner, "sales_order_parts", original)
    after = owner.report_inputs(scope, calculate=planning.production_orders)
    assert after["table_id"] != before["table_id"]
    assert after["items"][0]["qty_required"] == 150


@pytest.mark.parametrize(
    "scope",
    [
        {},
        {"sales_order": []},
        {"aerials": ["UTLN1000"], "quantity": 999},
        {"aerials": ["UTLN1000"], "server_path": "untrusted"},
        {"aerials": ["UTLN1000"], "actor_sid": "S-1-5-21-1-2-3-1001"},
        {"sales_order": ["S1000"], "unit_types": ["unknown"]},
        {"sales_order": ["S1000"] * 501},
    ],
)
def test_private_report_scope_rejects_empty_unsafe_or_unbounded_scopes(scope):
    import json

    with pytest.raises(ValidationError):
        ReportScopeQuery.model_validate_json(json.dumps(scope))

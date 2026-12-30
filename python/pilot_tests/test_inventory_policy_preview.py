"""On-demand Inventory proposals compare the canonical plan without recording any edit."""

import json
from datetime import date

import pytest
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline, counts, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import prepare, source_files

from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy_preview import PolicyImpact
from book_builder.service.policy_values import PolicyValues
from book_builder.service.store import Forbidden


def sample():
    values = baseline().model_dump()
    purchase = {
        **values["part_types"][1],
        "name": "Supplier made",
        "sourcing": "buy",
        "is_work_order": False,
        "show_in_shortages": False,
        "show_in_production_orders": False,
    }
    return PolicyValues.model_validate({**values, "part_types": (*values["part_types"], purchase)})


def test_preview_twenty_from_distinct_selections_counts_rows_and_open_orders_once(tmp_path):
    parts = ["COMP", "BRACKET", "SPARE", *(f"CLIP-{i}" for i in range(17))]
    files = source_files(
        tmp_path / "dbfs",
        stock=0,
        ordered=0,
        extra_parts=[
            dict(PARTNO=p, PART_ASSY="A" if p in ("BRACKET", "SPARE") else "P", UNIT="EA", POUNIT="EA", PORATIO=1)
            for p in parts[1:]
        ],
        extra_bom_lines=[dict(BOMNO="UTLN-TEST", PARTNO="BRACKET", ITEMNO="002", QTY=2)],
    )
    source = prepare(tmp_path / "generation", files)
    with LocalInventoryViews().open(source, sample(), date(2026, 10, 8)) as view:
        original = view.read("detail", {"part_number": "COMP"})
        change = {"kind": "classify_parts", "parts": [{"part_number": p, "ticket_type": "Supplier made"} for p in parts]}
        result = view.read("policy_preview", {"change": change, "hidden_shortages": ["Supplier made"]})["result"]
        assert PolicyImpact.model_validate_json(json.dumps(result)).model_dump(mode="json") == result
        assert result["snapshot_id"] == original["result"]["snapshot_id"]
        assert result["changed_parts"] == 20
        assert result["new_buy"] == 3
        assert result["hidden_parts"] == result["hidden_shortages"] == 2
        assert result["hidden_mrp"] == 0
        assert result["orders"] == ["SO1"] and result["order_count"] == 1
        assert result["next_book"] == {"sales_order": "SO1", "root_part_number": "UTLN-TEST", "need_by": "2026-10-20"}
        comp = next(item for item in result["rows"] if item["part_number"] == "COMP")
        assert comp["before"]["work_order"] and not comp["after"]["work_order"]
        assert comp["before"]["production"] and not comp["after"]["production"]
        assert comp["before"]["sourcing"] == "make" and comp["after"]["sourcing"] == "buy"
        assert view.read("detail", {"part_number": "COMP"}) == original


def test_preview_uses_canonical_lead_resolution_and_propagates_removed_demand(tmp_path):
    source = prepare(tmp_path / "generation", source_files(tmp_path / "dbfs", stock=0))
    with LocalInventoryViews().open(source, sample(), date(2026, 10, 8)) as view:
        def preview(**change):
            return view.read("policy_preview", {"change": change})["result"]

        changed = preview(kind="set_part_lead", part_number="COMP", days=5)
        assert changed["rows"][0]["before"]["lead_days"] == 12
        assert changed["rows"][0]["after"]["lead_days"] == 5
        inherited = preview(kind="change_type_default", name="CNC Plasma", days=9)
        assert inherited["changed_parts"] == 0  # The part master still supplies twelve.
        revised = preview(kind="classify_parts", parts=[{"part_number": "UTLN-TEST", "ticket_type": "Supplier made"}])
        child = next(row for row in revised["rows"] if row["part_number"] == "COMP")
        assert child["before"]["order_demand"] == 10 and child["after"]["order_demand"] == 0
        assert preview(kind="classify_parts", parts=[{"part_number": "COMP", "ticket_type": "Unknown"}]) is None


def test_signed_preview_authorizes_the_same_edit_and_never_writes(operations, policies, signing_key):  # noqa: F811
    _, _, _, owner = policies
    before = counts(owner)
    _, page = call(operations, signing_key, "/inventory/query", {})
    query = {
        "expected_context": context(operations),
        "generation_id": page["generation_id"],
        "policy_revision": page["policy_revision"],
        "snapshot_id": page["result"]["planning"]["snapshot_id"],
        "change": {"kind": "set_part_lead", "part_number": "COMP", "days": 5},
    }
    path = "/inventory/policy-preview"
    status, result = call(operations, signing_key, path, query)
    assert status == 200 and result["impact"]["rows"][0]["after"]["lead_days"] == 5
    assert result["context"] == query["expected_context"]
    for change in ({"policy_revision": "2"}, {"generation_id": "b" * 64}, {"snapshot_id": "planning:" + "b" * 20}):
        assert call(operations, signing_key, path, {**query, **change}) == (409, {"error": "stale_inventory"})
    with pytest.raises(Forbidden):
        call(operations, signing_key, path, {**query, "expected_context": context(operations, sid=OPERATOR.sid)}, sid=OPERATOR.sid)
    assert counts(owner) == before

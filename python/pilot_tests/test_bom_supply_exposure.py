"""Balance-at-risk uses the same ledger as Purchasing and actual captured line identities."""

import json
from dataclasses import replace

import pytest

from book_builder.service.bom_analysis_index import AnalysisIndex
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_workspace import BomProblem, read_workspace
from book_builder.service.bom_workspace_values import WorkspaceQuery, WorkspaceReadResponse
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_inventory,
)

DAY = "2026-12-17"


class ConnectorScenario:
    def __init__(self):
        self.analysis_index = AnalysisIndex()
        lines = (("LEFT", 25), ("RIGHT", 15), ("OTHER", 15))
        self.snapshot = PlanningSnapshot(
            snapshot_id="synthetic",
            as_of_date=DAY,
            policy=InventoryAreaPolicy("test", ()),
            parts=tuple(PartSnapshot(n, "A", n, 0) for n, _ in lines) + (PartSnapshot("OLD", "P", "Connector", 55),),
            bom_lines=tuple(BomLineSnapshot(n, "OLD", qty, "10") for n, qty in lines),
            inventory=(),
            purchase_supply=(PurchaseSupplySnapshot("pcmrp-po-line:B12:17", "OLD", 60, 5, "2026-12-18", "OPEN"),),
            demands=tuple(DemandSnapshot("sale-" + n, "SO-" + n, n, 1, "2026-12-23") for n, _ in lines),
        )

    def material_snapshot(self, as_of):
        assert as_of.isoformat() == DAY
        return self.snapshot

    def get_part(self, n):
        return next(
            (
                {"PARTNO": n, "REV_LEVEL": "C", "PART_ASSY": p.part_assy}
                for p in self.snapshot.parts
                if p.part_number == n
            ),
            None,
        )

    def get_bom_components(self, n):
        return [
            dict(PARTNO=r.component_part_number, ITEMNO=r.item_number, QTYPER=r.quantity_per)
            for r in self.snapshot.bom_lines
            if r.parent_part_number == n
        ]

    def stock_units(self, numbers):
        return {n: "EA" for n in numbers}

    def selection(self, parent):
        _, rows = source_structure(self, parent, analysis_only=True)
        line = rows[0]
        return dict(
            part_number=parent,
            line_id=line.line_id,
            quantity=line.quantity,
            item_number=line.item_number,
            reference=line.reference,
            unit="EA",
        )

    def preview(self, *omissions):
        header, _ = source_structure(self, "OLD", analysis_only=True)
        request = WorkspaceQuery.model_validate_json(
            json.dumps(
                {
                    "query": dict(
                        action="supply_exposure",
                        part_number="OLD",
                        as_of=DAY,
                        source_fingerprint=header["source_fingerprint"],
                        omit=omissions,
                    )
                }
            )
        )
        result = read_workspace(None, self, request.query)
        return WorkspaceReadResponse.model_validate_json(
            json.dumps(
                {
                    "contract": "companion-v1",
                    "context": {
                        "actor_sid": "S-1-5-21-1-2-3-1001",
                        "instance_id": "11111111-1111-4111-8111-111111111111",
                    },
                    "result": result,
                }
            )
        ).result


def test_where_used_removal_preserves_other_sales_lines_and_captured_purchase_balances():
    data = ConnectorScenario()
    captured = data.snapshot
    result = data.preview(data.selection("LEFT"), data.selection("RIGHT"))
    assert result.before_demand == 55 and result.after_demand == 15
    assert result.open_quantity == 55 and result.possible_before == 0 and result.possible_after == 40
    assert [(r.supply_id, r.open_quantity, r.remaining, r.peg) for r in result.purchases] == [
        ("pcmrp-po-line:B12:17", 55, 40, None)
    ]
    assert [(r.parent, r.sales_order, r.quantity) for r in result.demand] == [("OTHER", "SO-OTHER", 15)]
    assert data.snapshot is captured
    assert plan_inventory(data.snapshot).view["parts"]["OLD"]["order_demand"] == 55


def test_pegs_holds_closed_lines_and_aggregate_mismatch_stay_out_of_possible_surplus():
    data = ConnectorScenario()
    line = data.snapshot.purchase_supply[0]
    data.snapshot = replace(
        data.snapshot,
        purchase_supply=(
            replace(line, peg_demand_id="sale-LEFT"),
            replace(line, supply_id="held", status="HELD", held=True),
            replace(line, supply_id="closed", status="CLOSED"),
            replace(line, supply_id="unreleased", blanket_released=False),
        ),
    )
    result = data.preview(data.selection("LEFT"))
    assert result.open_quantity == 110
    assert result.possible_after == 0
    assert {r.supply_id for r in result.purchases} == {"pcmrp-po-line:B12:17", "held"}
    assert result.purchases[0].peg == "sale-LEFT"
    assert not any(r.counted for r in result.purchases)
    assert result.aggregate_mismatch
    assert "price" not in result.model_dump_json().lower()


def test_repeated_occurrence_is_checked_at_read_time_and_other_usage_survives():
    data = ConnectorScenario()
    repeated = BomLineSnapshot("LEFT", "OLD", 2, "20")
    data.snapshot = replace(data.snapshot, bom_lines=(*data.snapshot.bom_lines, repeated))
    selected = data.selection("LEFT")
    result = data.preview(selected)
    assert result.after_demand == 32 and result.possible_after == 23
    with pytest.raises(BomProblem):
        data.preview(selected | {"quantity": 100})
    with pytest.raises(BomProblem):
        data.preview(selected | {"line_id": "not-current"})

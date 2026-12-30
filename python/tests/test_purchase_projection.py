"""Small immutable captures exercise the same allocator used by Inventory."""

from contextlib import closing
from datetime import date
from sqlite3 import Row, connect
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.purchase_projection import compare_purchases
from book_builder.service.purchase_receipts import balances
from book_builder.service.purchase_schedule import review_result, scenario
from book_builder.service.purchase_values import PurchaseConflict
from pcmrp.production_planning import (
    AVAILABLE,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_inventory,
    planning_as_of_date,
)
from pcmrp.purchase_sizing import PartOrderTerms


@pytest.fixture
def projection():
    # Select the purchase source independently of the decision being tested.
    with closing(connect(":memory:")) as db:
        db.row_factory = Row
        PartOrderTerms.seal(db, [PartOrderTerms("COMP", "EA", "EA", "1", None, None, False)])
        db.execute(
            "CREATE TABLE source_purchase_history (po_number,item_number,part_number,supplier_id,unit,stock_unit,"
            "ordered,received,stock_open,due_date,order_date,status)"
        )

        def select(*, ordered=10, received=0, needs=((10, "2090-01-03"),), reported=None, pack=1):
            incoming = ordered - received
            unit = "BOX" if pack != 1 else "EA"
            purchase_count = str(ordered // pack)
            reported_received, reported_open = reported or (str(received // pack), str(incoming))
            db.execute("DELETE FROM source_purchase_history")
            db.execute(
                "INSERT INTO source_purchase_history VALUES "
                "('002071','0001','COMP','V1',?,'EA',?,?,?,'2089-12-31','2089-11-01','open')",
                (unit, purchase_count, reported_received, reported_open),
            )
            supply_id = "pcmrp-po-line:002071:0001"
            supply = PurchaseSupplySnapshot(supply_id, "COMP", ordered, received, "2089-12-31", "OPEN")
            snapshot = PlanningSnapshot(
                snapshot_id="local",
                as_of_date="2089-12-01",
                policy=InventoryAreaPolicy("1", (InventoryAreaRule("STORES", AVAILABLE),)),
                parts=(PartSnapshot("COMP", "P", "Part", incoming),),
                bom_lines=(),
                inventory=(InventoryAreaQuantity("COMP", "STORES", received),),
                purchase_supply=(supply,),
                demands=tuple(
                    DemandSnapshot(f"D{i}", f"SO{i}", "COMP", qty, day) for i, (qty, day) in enumerate(needs, 1)
                ),
            )
            original = plan_inventory(snapshot)
            planning = SimpleNamespace(capture=lambda: snapshot, inventory=lambda: original)
            line = {
                "line_id": "line",
                "part_number": "COMP",
                "supply_id": supply_id,
                "purchase_unit": unit,
                "stock_unit": "EA",
                "expected": "2089-12-31",
                "ordered": purchase_count,
                "ordered_stock": str(ordered),
                "open_stock": str(incoming),
                "arrivals": [],
            }

            def compare(kind, *, proposal=None, **fields):
                query = dict(kind=kind, supplier_id="V1", lines=[line | fields])
                if kind == "agreement":
                    query = dict(kind=kind, supplier_id="V1", capacities=[fields])
                if proposal is not None:
                    query = proposal.model_dump(mode="json")
                return compare_purchases(planning, snapshot.purchase_supply, db, query)

            return compare, original

        yield select


def test_exact_delivery_proposal_shows_late_allocations_separately_from_missing_material(projection):
    compare, original = projection()
    arrivals = [{"day": "2090-01-03", "quantity": "6"}, {"day": "2090-01-06", "quantity": "4"}]
    assert compare("delivery", arrivals=arrivals, open_stock="9") is None
    assert compare("delivery", arrivals=arrivals, expected="2090-01-15") is None
    assert compare("delivery", arrivals=arrivals, purchase_unit="BOX") is None
    assert compare("delivery", arrivals=arrivals[:1]) is None
    (line,) = compare("delivery", arrivals=arrivals)["lines"]
    assert line["open_before"] == line["open_after"] == "10"
    (risk,) = line["risks"]
    assert risk["late_after"] == "4" and risk["late_before"] == risk["short_after"] == "0"
    assert original.part("COMP")["open_purchase_supply"] == 10
    assert original.part("COMP")["allocated_purchase_supply"] == 10


def test_reduction_and_cancellation_only_change_the_remaining_six_in_the_preview(projection):
    compare, original = projection(received=4, needs=((4, "2090-01-02"), (5, "2090-01-03")))
    (line,) = compare("change", next_open="3", next_date="2089-12-31")["lines"]
    assert (line["open_before"], line["open_after"]) == ("6", "3")
    (impact,) = line["risks"]
    assert impact["sales_order"] == "SO2" and impact["need_by"] == "2090-01-03"
    assert (impact["short_before"], impact["short_after"]) == ("0", "2")
    (removed,) = compare("cancel", next_open="0", next_date=None)["lines"]
    assert removed["risks"][0]["short_after"] == "5"
    (late,) = compare("change", next_open="6", next_date="2090-01-04")["lines"]
    assert late["risks"][0]["late_after"] == "5"
    assert late["risks"][0]["short_after"] == "0"
    assert original.part("COMP")["planning_eligible_on_hand"] == 4
    assert original.part("COMP")["open_purchase_supply"] == 6
    assert original.part("COMP")["to_make"] == 0
    stale = compare("change", next_open="3", next_date="2089-12-31", open_stock="5")
    assert not stale["matched"] and not stale["lines"]


@pytest.mark.parametrize("reported", [(None, "6"), ("3", "6"), ("4", "5"), ("4", None)])
def test_incomplete_or_conflicting_capture_cannot_anchor_a_schedule_or_reduction(projection, reported):
    compare, _ = projection(received=4, reported=reported)
    assert compare("delivery", arrivals=[{"day": "2090-01-03", "quantity": "6"}]) is None
    assert not compare("change", next_open="3", next_date="2090-01-03")["matched"]


def test_purchased_boxes_reconcile_to_each_without_losing_a_partial_receipt(projection):
    compare, _ = projection(received=4, pack=2)
    days = [{"day": "2090-01-03", "quantity": "4"}, {"day": "2090-01-06", "quantity": "2"}]
    assert compare("delivery", arrivals=days)["lines"][0]["open_after"] == "6"
    compare, _ = projection(received=4, pack=2, reported=("4", "6"))
    assert compare("delivery", arrivals=days) is None


def test_a_new_line_and_a_blanket_need_the_same_stock_unit_as_the_selected_part(projection):
    compare, original = projection()
    capacity = dict(part_number="COMP", stock_unit="FT", issued="70", reserved="20", free="10", expires="2090-01-03")
    assert compare("agreement", **capacity) is None
    added = dict(addition=True, supply_id="proposal:1", open_stock="0", next_open="3", next_date="2090-01-03")
    assert not compare("change", **added, stock_unit="FT")["matched"]
    assert compare("change", **added)["lines"][0]["open_after"] == "3"
    assert original.part("COMP")["open_purchase_supply"] == 10


def test_forecast_subtracts_issued_and_reserved_once_and_never_contributes_supply(projection):
    compare, original = projection(ordered=70, needs=((78, "2090-01-02"), (5, "2090-01-05"), (2, None)))
    capacity = dict(part_number="COMP", stock_unit="EA", issued="70", reserved="20", free="10", expires="2090-01-03")
    (line,) = compare("agreement", **capacity)["lines"]
    assert (line["open_before"], line["open_after"]) == ("10", "2")
    forecast = line["forecast"]
    assert forecast["by_expiry"] == "8" and forecast["beyond"] == "5" and forecast["undated"] == "2"
    assert forecast["first_beyond"] == "2090-01-05" and forecast["exhausted_on"] is None
    assert forecast["uncovered"] == "0" and forecast["at_risk"] == "0"
    later = compare("agreement", **(capacity | {"expires": "2090-01-05"}))["lines"][0]["forecast"]
    assert later["exhausted_on"] == "2090-01-05" and later["uncovered"] == "3"
    assert original.part("COMP")["to_make"] == 15
    assert original.part("COMP")["open_purchase_supply"] == 70


def test_reopening_received_line_needs_manual_review_for_the_whole_amendment(projection):
    compare, original = projection()

    def line(part, quantity):
        return SimpleNamespace(
            line_id=uuid4(),
            stock_unit="EA",
            purchase_unit="EA",
            stock_quantity=quantity,
            purchase_quantity=quantity,
            expected_date=date(2089, 12, 31),
            part_number=part,
        )

    incoming, filled = line("COMP", "10"), line("OTHER", "2")
    rows = [{"lines": [{"line_id": str(row.line_id)} for row in (incoming, filled)]}]
    issued = SimpleNamespace(lines=[incoming, filled])
    document = SimpleNamespace(
        lines=[SimpleNamespace(**(vars(incoming) | dict(stock_quantity="7", purchase_quantity="7"))), filled],
        supplier_id="V1",
        change="amend_po",
    )
    receipt = SimpleNamespace(
        line_id=filled.line_id, operation="receive_po", receiver_number="000123", area="Stores", stock_quantity="2"
    )
    order = SimpleNamespace(
        order_id="17",
        revision="9",
        status="submitted",
        issued_revision="4",
        po_number="002071",
        issued_document=issued,
        document=document,
        receipts=[receipt],
        balances=balances(issued, [receipt]),
    )
    connection = SimpleNamespace(execute=lambda *_: rows)
    before = compare("change", proposal=scenario(connection, order, "change"))
    assert before["lines"][0]["open_after"] == "7"
    document.lines[1] = SimpleNamespace(**(vars(filled) | dict(stock_quantity="3", purchase_quantity="3")))
    proposal = scenario(connection, order, "change")
    warning = compare("change", proposal=proposal)
    assert warning == {"business_date": "2089-12-01", "matched": False, "lines": [], "basis": {}}
    assert order.balances[1].open_quantity == "0" and order.receipts[0].stock_quantity == "2"
    assert original.part("COMP")["open_purchase_supply"] == 10

    state = dict(
        active_generation="a" * 64, policy_revision=3, instance_id=uuid4(), source_instance_id=uuid4(), cursor=8
    )
    page = dict(
        generation_id=state["active_generation"],
        policy_revision="3",
        result=warning | dict(business_date=planning_as_of_date()),
    )
    current = review_result(order, proposal, page, state, None)
    assert not current.matched and not current.lines
    with pytest.raises(PurchaseConflict, match="planning_changed"):
        review_result(order, proposal, page, state | dict(policy_revision=4), None)
    with pytest.raises(PurchaseConflict, match="planning_unmatched"):
        review_result(order, proposal, page | dict(result=before), state, None)
    with pytest.raises(PurchaseConflict, match="planning_unmatched"):
        review_result(order, proposal.model_copy(update={"kind": "delivery"}), page, state, None)
    order.revision = "10"
    assert review_result(order, proposal, page, state, None).token != current.token

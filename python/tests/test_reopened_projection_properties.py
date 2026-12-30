"""Buyer previews use only matched, still-open stock. All inputs are synthetic and in memory."""

from datetime import date
from itertools import product
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service import purchase_projection as projection
from book_builder.service.purchase_schedule import scenario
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
)

AS_OF = "2089-12-01"
DUE = "2089-12-31"
MANUAL = {"business_date": AS_OF, "matched": False, "lines": [], "basis": {}}


def _line(number, part, count, pack):
    return SimpleNamespace(
        line_id=UUID(int=number, version=4),
        part_number=part,
        purchase_unit="BOX" if pack > 1 else "EA",
        purchase_quantity=str(count),
        stock_unit="EA",
        stock_quantity=str(count * pack),
        expected_date=date.fromisoformat(DUE),
    )


@pytest.mark.parametrize("status", ["draft", "submitted", "approved"])
@pytest.mark.parametrize("closed_first", [True, False])
def test_reopening_a_filled_line_invalidates_the_entire_amendment_preview(monkeypatch, status, closed_first):
    for pack in (1, 3, 12):
        filled, active = _line(1, "FULL", 2, pack), _line(2, "COMP", 5, pack)
        issued = [filled, active] if closed_first else [active, filled]
        history = [{"lines": [{"line_id": str(item.line_id)} for item in issued]}]
        connection = SimpleNamespace(execute=lambda *_, rows=history: rows)
        compare, _, original = _capture(monkeypatch, pack, received=0, item=2 if closed_first else 1)
        receipts = [
            SimpleNamespace(
                line_id=filled.line_id,
                operation="receive_po",
                receiver_number=number,
                area="Stores",
                stock_quantity=str(pack),
            )
            for number in ("000001", "000002")
        ]
        order = SimpleNamespace(
            order_id="17",
            issued_revision="4",
            po_number="002071",
            status=status,
            issued_document=SimpleNamespace(lines=issued),
            document=SimpleNamespace(supplier_id="V1", change="amend_po"),
            receipts=receipts,
            balances=[
                SimpleNamespace(line_id=filled.line_id, open_quantity="0"),
                SimpleNamespace(line_id=active.line_id, open_quantity=str(5 * pack)),
            ],
        )
        # Only the open sibling changes in the control. Reopening adds one or two packs
        # to the same received line ID, never a newly purchased line.
        for count in (2, 3, 4, 2):
            order.document.lines = [_line(2, "COMP", 4, pack), _line(1, "FULL", count, pack)]
            query = scenario(connection, order, "change").model_dump(mode="json")
            result = compare(query)
            if count == 2:
                (only,) = result["lines"]
                assert only["part_number"] == "COMP"
                assert (only["open_before"], only["open_after"]) == (str(5 * pack), str(4 * pack))
                assert only["risks"][0]["short_after"] == str(pack)
            else:
                assert query["lines"] == []
                assert result == MANUAL
            assert order.balances[0].open_quantity == "0"
            assert [entry.stock_quantity for entry in receipts] == [str(pack), str(pack)]
            assert original.part("COMP")["open_purchase_supply"] == 5 * pack


def _capture(monkeypatch, pack, received, item):
    """One imported open item, with five purchase units and demand for all its stock."""
    ordered, on_hand, incoming = 5 * pack, received * pack, (5 - received) * pack
    key = f"pcmrp-po-line:002071:{item:04d}"
    unit = "BOX" if pack > 1 else "EA"
    source = PurchaseSupplySnapshot(key, "COMP", ordered, on_hand, DUE, "OPEN")
    capture = PlanningSnapshot(
        snapshot_id="local",
        as_of_date=AS_OF,
        policy=InventoryAreaPolicy("1", (InventoryAreaRule("STORES", AVAILABLE),)),
        parts=(PartSnapshot("COMP", "P", "Part", incoming),),
        bom_lines=(),
        inventory=(InventoryAreaQuantity("COMP", "STORES", on_hand),),
        purchase_supply=(source,),
        demands=(DemandSnapshot("D1", "SO1", "COMP", ordered, "2090-01-03"),),
    )
    original = plan_inventory(capture)
    planning = SimpleNamespace(capture=lambda: capture, inventory=lambda: original)
    fact = {
        "part_number": "COMP",
        "supplier_id": "V1",
        "due_date": DUE,
        "unit": unit,
        "stock_unit": "EA",
        "ordered": "5",
        "received": str(received),
        "stock_open": str(incoming),
    }
    facts = {key: fact}
    # Replace only capture reads and the opaque signature. Matching, changes and allocation run normally.
    monkeypatch.setattr(projection.PartOrderTerms, "read_page", lambda *_: {})
    monkeypatch.setattr(projection, "purchase_facts", lambda *_: facts)
    monkeypatch.setattr(projection, "fingerprint", lambda _: "synthetic")

    def compare(query):
        return projection.compare_purchases(planning, capture.purchase_supply, None, query)

    return compare, facts, original


@pytest.mark.parametrize("pack,received", list(product((1, 3, 12), (2, 3))))
def test_buyer_projection_credits_only_unreceived_stock_after_cumulative_pack_receipts(monkeypatch, pack, received):
    # Earlier deliveries and the last one-unit delivery have entered Stores.
    # The purchase record reports cumulative purchase units, not just the last one.
    review, facts, original = _capture(monkeypatch, pack, received, item=1)
    key = "pcmrp-po-line:002071:0001"
    fact = facts[key]
    ordered, on_hand = 5 * pack, received * pack
    incoming = ordered - on_hand
    line = {
        "supply_id": key,
        "part_number": "COMP",
        "expected": DUE,
        "purchase_unit": "BOX" if pack > 1 else "EA",
        "stock_unit": "EA",
        "ordered": "5",
        "ordered_stock": str(ordered),
        "open_stock": str(incoming),
        "arrivals": [],
    }

    def compare(kind, **changes):
        return review({"kind": kind, "supplier_id": "V1", "lines": [line | changes]})

    for remaining in range(0, incoming + 1, pack):
        (preview,) = compare("change", next_open=str(remaining), next_date=DUE if remaining else None)["lines"]
        assert (preview["open_before"], preview["open_after"]) == (str(incoming), str(remaining))
        lost = ordered - on_hand - remaining
        if lost:
            (risk,) = preview["risks"]
            assert (risk["short_before"], risk["short_after"]) == ("0", str(lost))
        else:
            assert preview["risks"] == []

    arrivals = [{"day": DUE, "quantity": str(incoming)}]
    (schedule,) = compare("delivery", arrivals=arrivals)["lines"]
    assert schedule["open_before"] == schedule["open_after"] == str(incoming)
    for mismatch in (
        {"received": "1"},
        {"received": str(received + 1)},
        {"stock_open": str(incoming + 1)},
        {"stock_unit": "FT"},
        {"unit": "ROLL"},
    ):
        facts[key] = fact | mismatch
        assert compare("change", next_open=str(pack), next_date=DUE) == MANUAL
        assert compare("delivery", arrivals=arrivals) is None
    facts[key] = fact
    assert compare("delivery", arrivals=arrivals)["lines"] == [schedule]
    assert original.part("COMP")["planning_eligible_on_hand"] == on_hand
    assert original.part("COMP")["allocated_purchase_supply"] == incoming
    assert original.part("COMP")["open_purchase_supply"] == incoming

"""A buyer's dated delivery decision can only partition a matching imported balance."""

from dataclasses import replace
from decimal import Decimal
from sqlite3 import Row, connect

import pytest

from pcmrp.production_planning import PurchaseSupplySnapshot
from pcmrp.purchase_timing import arrival_parts, fingerprint, purchase_facts, scheduled_supply

SUPPLY = PurchaseSupplySnapshot(
    "pcmrp-po-line:000010:0001", "PART", 12, 2, "2090-04-15", "PARTIAL", peg_demand_id="SO:1"
)
SPLIT = ({"day": "2090-04-17", "quantity": "3.75"}, {"day": "2090-04-08", "quantity": "6.25"})


@pytest.mark.parametrize(
    "portions",
    (
        (SPLIT[0], SPLIT[0]),
        (SPLIT[0],),
        (SPLIT[0], SPLIT[1] | {"quantity": "6.26"}),
        (SPLIT[0] | {"quantity": "0"}, SPLIT[1] | {"quantity": "10"}),
        (SPLIT[0] | {"quantity": "4.0000000000000001"}, SPLIT[1] | {"quantity": "5.9999999999999999"}),
    ),
)
def test_do_not_silently_coerce_malformed_or_inexact_dates(portions):
    assert not arrival_parts(SUPPLY, portions)


def test_schedule_is_conditional_on_unique_complete_source_facts_and_preserves_demand_pegging():
    db = connect(":memory:")
    db.row_factory = Row
    try:
        db.execute(
            "CREATE TABLE source_purchase_history (po_number,item_number,part_number,supplier_id,unit,stock_unit,"
            "ordered,received,stock_open,due_date,order_date,status)"
        )
        db.execute(
            "INSERT INTO source_purchase_history VALUES "
            "('000010','0001','PART','SELLER','BOX','EA','6','1','10','2090-04-15','2090-03-12','partial')"
        )
        basis = fingerprint(purchase_facts(db, ["PART"])[SUPPLY.supply_id])
        accepted = [item | dict(supply_id=SUPPLY.supply_id, part_number="PART", basis=basis) for item in SPLIT]
        later = replace(SUPPLY, supply_id="pcmrp-po-line:000010:0002")
        timed = scheduled_supply(db, (SUPPLY, later), accepted)
        assert timed[-1] == later
        assert [p.available_date for p in timed[:2]] == ["2090-04-08", "2090-04-17"]
        assert [p.outstanding_quantity for p in timed[:2]] == [Decimal("6.25"), Decimal("3.75")]
        assert all(p.peg_demand_id == "SO:1" and p.status == "PARTIAL" for p in timed[:2])
        for field in ("supplier_id", "due_date", "received", "stock_open", "unit", "stock_unit", "order_date"):
            db.execute("SAVEPOINT before_change")
            db.execute(f"UPDATE source_purchase_history SET {field}='CHANGED'")
            assert scheduled_supply(db, (SUPPLY,), accepted) == (SUPPLY,)
            db.execute("ROLLBACK TO before_change")
            db.execute("RELEASE before_change")
        db.execute("INSERT INTO source_purchase_history SELECT * FROM source_purchase_history")
        assert scheduled_supply(db, (SUPPLY,), accepted) == (SUPPLY,)
    finally:
        db.close()

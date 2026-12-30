"""Compare a pilot-v2 count decision with independently captured buyer balances."""

from uuid import uuid4

from pilot_tests import test_inventory_areas as pilot
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_inventory_areas import stockroom  # noqa: F401
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_source_generation import prepare, write_table

PART = "PILOT-STOCK-1"
OPENING = {
    "stores": "8",
    "paint": "2",
    "inspection": "3",
    "total_on_hand": "13",
    "planning_eligible_on_hand": "10",
    "planning_available": "4",
    "to_make": "0",
}
ADJUSTED = {
    **OPENING,
    "stores": "3.5",
    "total_on_hand": "8.5",
    "planning_eligible_on_hand": "5.5",
    "planning_available": "0",
    "to_make": "0.5",
}


def _capture(root, stores):
    """Build a new synthetic input set. No journal result supplies any field."""
    directory = root.parent / uuid4().hex
    directory.mkdir()
    write_table(
        directory,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "AREA7QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
        [
            dict(
                PARTNO=PART,
                PART_ASSY="P",
                ONHAND=stores,
                ONORDER=0,
                AREA2QTY=2,
                AREA7QTY=3,
                PORATIO=1,
                UNIT="EA",
                POUNIT="EA",
            )
        ],
    )
    write_table(directory, "BOM", "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)", [])
    write_table(
        directory,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [dict(SONO="PILOT-SO", PARTNO=PART, ORQTYREQ=6, QTYSHIP=0, COMPLETE="N", DATEREQ="01/01/2027")],
    )
    write_table(
        directory,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); REJQTY N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        [dict(PONO="000480", ITEMNO="0001", PARTNO=PART, ONORDER=8, QTYREC=8, REJQTY=0, COMPLETE="Y", UNIT="EA")],
    )
    files = {path.name: path.read_bytes() for path in directory.iterdir()}
    return prepare(root / uuid4().hex, files, capture=uuid4().hex)


def _check_buyer(service, key, publication, position):
    def read(path, body):
        status, page = call(service, key, path, body, sid=OPERATOR.sid)
        assert status == 200 and page["context"] == context(service, sid=OPERATOR.sid)
        assert page["generation_id"] == publication.generation.generation_id
        assert page["cursor"] == str(publication.cursor) and page["policy_revision"] == "1"
        return page["result"]

    inventory = read("/inventory/query", {"search": PART, "require_purchasing": True, "include_purchase_sizing": True})
    detail = read("/inventory/detail", {"part_number": PART})
    history = read("/purchase-orders/report", {"scope": "history", "part_number": PART})
    assert inventory["planning"]["snapshot_id"] == detail["snapshot_id"]
    assert inventory["planning"]["policy_version"] == detail["policy_version"] == "stores-paint-v1"
    (row,) = inventory["items"]
    assert row["partno"] == PART and row["system_demand"] == detail["system_demand"] == 6
    assert row["onhand"] == float(position["stores"]) and row["area2qty"] == float(position["paint"])
    assert row["planning_eligible_on_hand"] == detail["on_hand"] == float(position["planning_eligible_on_hand"])
    assert row["avail"] == detail["effective_available"] == float(position["planning_available"])
    assert row["to_make"] == detail["net_needed"] == float(position["to_make"])
    assert row["onorder"] == detail["on_order"] == 0
    assert row["open_purchase_supply"] == detail["open_purchase_supply"] == detail["allocated_purchase_supply"] == 0
    assert history["captured"] and history["open_count"] == 0
    (line,) = history["items"]
    assert (line["po_number"], line["item_number"], line["status"]) == ("000480", "0001", "closed")
    assert (line["ordered"], line["received"], line["rejected"], line["stock_open"]) == ("8", "8", "0", "0")

    trace = detail["evidence"]
    (demand,) = trace["demands"]
    demand_id = f"demand:PILOT-SO:{PART}:1"
    assert (demand["demand_id"], demand["quantity"]) == (demand_id, 6)
    # Both exclude three units. No site mapping between AREA3 and AREA7 is assumed.
    stores, paint, hold = (f"supply:area:{PART}:{slot}" for slot in ("STORES", "AREA2", "AREA7"))
    assert len(trace["supply"]) == 3
    assert {s["supply_id"]: (s["quantity"], s["eligible"], s["classification"]) for s in trace["supply"]} == {
        stores: (float(position["stores"]), True, "AVAILABLE"),
        paint: (2, True, "AVAILABLE"),
        hold: (3, False, "UNREVIEWED"),
    }
    allocations = trace["allocations"]
    assert all(a["demand_id"] == demand_id and a["supply_id"] in {stores, paint} for a in allocations)
    # Reconcile the individual areas even when their combined total looks plausible.
    for source in trace["supply"]:
        consumed = sum(a["quantity"] for a in allocations if a["supply_id"] == source["supply_id"])
        assert 0 <= consumed <= source["quantity"]
        # Ineligible stock stays physically present with none of it applied.
        assert source["remaining_quantity"] == source["quantity"] - consumed
    assert sum(a["quantity"] for a in allocations) == row["allocated_supply"] == detail["allocated_supply"]
    sizing = row["purchase_sizing"]
    if position == OPENING:
        assert row["allocated_supply"] == 6 and trace["shortages"] == []
        assert sizing["status"] == "no_shortage"
    else:
        assert row["allocated_supply"] == 5.5
        assert sorted((a["supply_id"], a["quantity"]) for a in allocations) == [(paint, 2), (stores, 3.5)]
        (shortage,) = trace["shortages"]
        assert (shortage["demand_id"], shortage["quantity"]) == (demand_id, 0.5)
        assert sizing["status"] == "review_supply" and sizing["review_reasons"] == ["unreviewed_inventory"]
        assert sizing["purchase_quantity"] is None
    return detail["snapshot_id"]


def test_approved_count_matches_buyer_planning_only_after_publication(
    stockroom,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    signing_key,  # noqa: F811
    monkeypatch,
):
    monkeypatch.setattr("book_builder.service.inventory.planning_as_of_date", lambda: "2026-12-17")
    _, sources, root, owner = policies
    assert stockroom.instance_id != operations.admission.instance_id
    publish = operations.inventory.publish_refresh
    opening = publish(_capture(root, 8), expected_generation=sources.current().generation.generation_id)
    before = _check_buyer(operations, signing_key, opening, OPENING)

    count_id, approval_id = str(uuid4()), str(uuid4())
    count = pilot.count(stockroom, quantity="3.5")
    status, recorded = pilot.call(stockroom, signing_key, count, command=count_id)
    assert status == 200 and recorded["status"] == "counted"
    assert recorded["entry"]["part_number"] == PART and recorded["entry"]["command_id"] == count_id
    assert recorded["entry"]["actor_sid"] == pilot.OPERATOR
    assert recorded["entry"]["operation"]["reason"] == count["operation"]["reason"]
    assert recorded["entry"]["before"] == recorded["entry"]["after"] == OPENING
    _, review = pilot.call(stockroom, signing_key, sid=pilot.ADMIN)
    pending = review["count"]
    assert review["revision"] == "2" and pending["revision"] == review["revision"]
    assert (pending["count_id"], pending["area"], pending["actor_sid"]) == (count_id, "STORES", pilot.OPERATOR)
    assert (pending["expected"], pending["counted"], pending["variance"]) == ("8", "3.5", "-4.5")
    assert pending["reason"] == count["operation"]["reason"]
    assert review["position"] == OPENING and pending["proposed"] == ADJUSTED
    approval = pilot.review(stockroom, count_id, review["revision"])
    status, result = pilot.call(stockroom, signing_key, approval, command=approval_id, sid=pilot.ADMIN)
    assert status == 200 and result["status"] == "adjusted"
    entry = result["entry"]
    assert entry["part_number"] == PART and entry["actor_sid"] == pilot.ADMIN != pending["actor_sid"]
    assert entry["command_id"] == approval_id and entry["operation"]["count_id"] == count_id
    assert entry["operation"]["reason"] == approval["operation"]["reason"]
    assert entry["before"] == OPENING and entry["after"] == ADJUSTED

    # Approval and preparation are both invisible to the buyer until publication.
    candidate = _capture(root, 3.5)
    assert sources.current() == opening
    assert _check_buyer(operations, signing_key, opening, entry["before"]) == before
    prior = opening.generation.generation_id
    current = publish(candidate, expected_generation=prior)
    assert current.generation == candidate and current.prior_generation == prior
    assert current.cursor == opening.cursor + 1 and current.observation_count == 1
    after = _check_buyer(operations, signing_key, current, entry["after"])
    assert after != before

    # Recover lost replies on both sides without a second adjustment or observation.
    assert pilot.call(stockroom, signing_key, count, command=count_id) == (200, recorded)
    assert pilot.call(stockroom, signing_key, approval, command=approval_id, sid=pilot.ADMIN) == (200, result)
    status, journal = pilot.call(stockroom, signing_key)
    assert status == 200
    assert journal["revision"] == "3" and journal["position"] == ADJUSTED and journal["count"] is None
    assert journal["entries_checked"] == "2" and journal["history"] == [entry, recorded["entry"]]
    assert publish(candidate, expected_generation=prior) == current
    assert sources.current() == current
    assert owner.execute(
        "SELECT generation_id, field, old_value, new_value, delta FROM companion_service.source_observations "
        "WHERE part_number=%s",
        (PART,),
    ).fetchall() == [(candidate.generation_id, "onhand", 8, 3.5, -4.5)]
    assert _check_buyer(operations, signing_key, current, journal["position"]) == after

"""Follow one buyer's dated shortage across an admitted source refresh and a new sign-in."""

import json
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT
from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_policy import policies  # noqa: F401
from pilot_tests.test_service_users import FLAGS, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from tests.test_purchase_date_lock import PO_1, write_purchases
from tests.test_source_generation import prepare, receipt, write_table

NEED = date.today() + timedelta(days=7)
DUE = NEED + timedelta(days=3)
ROOT = "demand:SO1:UTLN-TEST:1"
COMPONENT = f"{ROOT}/001:COMP"
QUERY = {
    "require_purchasing": True,
    "shortages_and_delivery_risks": True,
    "include_demand_breakdown": True,
    "include_purchase_sizing": True,
}


def _capture(root, shipped):
    folder = root.parent / uuid4().hex
    folder.mkdir()
    write_table(
        folder,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); AREA2QTY N(12,2); ONORDER N(12,2); "
        "UNIT C(6); POUNIT C(6); PORATIO N(12,4); ORDMULT N(9,2)",
        [
            dict(PARTNO="UTLN-TEST", PART_ASSY="A", ONHAND=1),
            dict(
                PARTNO="COMP",
                PART_ASSY="P",
                ONHAND=1,
                AREA2QTY=1,
                ONORDER=3,
                UNIT="EA",
                POUNIT="EA",
                PORATIO=1,
                ORDMULT=1,
            ),
        ],
    )
    write_table(
        folder,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(12,2)",
        [dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001", QTY=4)],
    )
    write_table(
        folder,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
        [
            dict(
                SONO="SO1",
                PARTNO="UTLN-TEST",
                ORQTYREQ=3,
                QTYSHIP=shipped,
                COMPLETE="N",
                DATEREQ=NEED.strftime("%m/%d/%Y"),
            )
        ],
    )
    write_purchases(folder, {"ONORDER": 5, "QTYREC": 2, "DLRYDATE": DUE.strftime("%m/%d/%Y"), "MRPLOCK": True})
    files = {path.name: path.read_bytes() for path in folder.iterdir()}
    capture = uuid4().hex
    record = json.loads(receipt(files, capture=capture))
    record["capturedAtUtc"] = datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    return prepare(root / uuid4().hex, files, capture=capture, encoded=json.dumps(record).encode())


def _check_plan(page, detail, *, unshipped, builds, required, late, shortage):
    planning = page["planning"]
    assert planning["snapshot_id"] == detail["snapshot_id"]
    assert planning["as_of_date"] == detail["as_of_date"]
    assert planning["policy_version"] == detail["policy_version"] == "stores-paint-v1"
    assert page["total"] == len(page["items"]) == 2
    rows = {row["partno"]: row for row in page["items"]}
    assembly, part = rows["UTLN-TEST"], rows["COMP"]
    assert assembly["planning_eligible_on_hand"] == 1
    assert (assembly["order_demand"], assembly["allocated_supply"], assembly["to_make"]) == (unshipped, 1, builds)
    assert part["order_demand"] == part["system_demand"] == detail["system_demand"] == required
    assert part["planning_eligible_on_hand"] == detail["on_hand"] == 2
    assert part["open_purchase_supply"] == detail["open_purchase_supply"] == 3
    assert part["allocated_supply"] == detail["allocated_supply"] == 2 + late
    assert part["to_make"] == detail["net_needed"] == part["purchase_sizing"]["purchase_quantity"] == shortage
    assert part["purchase_sizing"]["status"] == ("sized" if shortage else "no_shortage")
    basis = part["replenishment_basis"]
    assert (basis["part_assy"], basis["sourcing"]) == ("P", "buy")
    assert basis["first_order_need"] == (NEED.isoformat() if shortage else None)

    risk = part["delivery_risk"]
    assert risk["mrp_date_locked"] is True
    assert risk["after_need"] == risk["allocated_purchase_supply"] == detail["allocated_purchase_supply"] == late
    assert (risk["overdue"], risk["held"], risk["unknown_date"]) == (0, 0, 0)
    first = risk["first_demand"]
    assert (first["planning_demand_id"], first["demand_id"]) == (ROOT, COMPONENT)

    evidence = detail["evidence"]
    (demand,) = evidence["demands"]
    assert (demand["planning_demand_id"], demand["demand_id"], demand["quantity"]) == (ROOT, COMPONENT, required)
    assert demand["need_by_date"] == first["need_by_date"] == NEED.isoformat()
    (po,) = (line for line in evidence["supply"] if line["kind"] == "purchase_line")
    assert (po["supply_id"], po["mrp_date_locked"], po["available_date"]) == (PO_1, True, DUE.isoformat())
    assert (po["quantity"], po["remaining_quantity"]) == (3, 3 - late)
    applied = evidence["allocations"]
    assert sorted((line["demand_id"], line["supply_id"], line["quantity"]) for line in applied) == [
        (COMPONENT, PO_1, late),
        (COMPONENT, "supply:area:COMP:AREA2", 1),
        (COMPONENT, "supply:area:COMP:STORES", 1),
    ]
    (purchase,) = (line for line in applied if line["supply_id"] == PO_1)
    assert purchase["timing_reasons"] == ["purchase_delivery_after_need"]
    gaps = [(line["demand_id"], line["quantity"]) for line in evidence["shortages"]]
    assert gaps == ([(COMPONENT, shortage)] if shortage else [])


def test_operator_sees_only_applied_late_supply_after_partial_shipment_and_sign_in(
    users,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
):
    send, _, _ = users
    _, sources, root, _ = policies
    credentials = {"username": "Synthetic.Buyer", "temporary_password": TEMP}
    profile = credentials | {
        "expected_context": context(operations),
        "display_name": "Synthetic Buyer",
        "permissions": FLAGS | {"purchasing": True, "approve_purchases": False, "receive_purchases": False},
    }
    status, created = send("/users/create-managed", body=profile, command_id=str(uuid4()))
    assert status == 200 and created["status"] == "applied"
    operator = context(operations, sid=created["sid"])
    first = session(send("/auth/activate", BOOTSTRAP_SUBJECT, body=credentials | {"new_password": PERSONAL}))

    def refresh(shipped):
        previous = sources.current().generation.generation_id
        candidate = _capture(root, shipped)
        publication = operations.inventory.publish_refresh(candidate, expected_generation=previous)
        assert publication.generation == candidate and candidate.generation_id != previous
        return publication

    def review(login, publication):
        def read(path, body):
            status, answer = send(path, login, body=body)
            assert status == 200 and answer["context"] == operator and answer["role"] == "Operator"
            assert answer["generation_id"] == publication.generation.generation_id
            assert (answer["cursor"], answer["policy_revision"]) == (str(publication.cursor), "1")
            assert answer["freshness"] == {
                "last_load": publication.generation.captured_at,
                "is_stale": False,
                "offline": False,
            }
            return answer["result"]

        return read("/inventory/query", QUERY), read("/inventory/detail", {"part_number": "COMP"})

    page, detail = review(first, refresh(shipped=0))
    _check_plan(page, detail, unshipped=3, builds=2, required=8, late=3, shortage=3)
    # One finished unit remains in both captures. Only the shipped quantity changes.
    updated = refresh(shipped=1)
    refreshed, explanation = review(first, updated)
    assert page["planning"]["snapshot_id"] != refreshed["planning"]["snapshot_id"]
    _check_plan(refreshed, explanation, unshipped=2, builds=1, required=4, late=2, shortage=0)

    assert send("/auth/sign-out", first)[0] == 200
    login = {"username": credentials["username"], "password": PERSONAL}
    second = session(send("/auth/sign-in", BOOTSTRAP_SUBJECT, body=login))
    assert second != first
    assert review(second, updated) == (refreshed, explanation)

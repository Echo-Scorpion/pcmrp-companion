"""Reconcile independent synthetic source snapshots against a demand for 10 EA.

The signed workflow uses a simulated writer with individually numbered Receivers.
PURCHASE.QTYREC can corroborate their cumulative quantity after corrections. Only
independent native evidence can verify pc/MRP Receiver keys and posting under #305.
"""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest

from book_builder.pilot.area_movements import AreaBalances
from book_builder.service.source_publication import PublicationConflict
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders  # noqa: F401
from pilot_tests.test_quote_competition import draft, reply
from pilot_tests.test_service_policy import OPERATOR, policies  # noqa: F401
from pilot_tests.test_source_publication import counts, store  # noqa: F401
from pilot_tests.test_supplier_quotes import REQUEST, buyer  # noqa: F401
from tests.test_source_generation import INSTANCE, prepare, source_files, write_table


@dataclass(frozen=True)
class Balance:
    received_boxes: float | None  # None before issue. Each box contains two EA.
    stores: int
    hold: int
    incoming: int
    allocated: int
    needed: int
    rejected_boxes: int = 0


def _source_tables(directory, balance, po_number):
    directory.mkdir()
    write_table(
        directory,
        "PARTMAST",
        "PARTNO C(20); PART_ASSY C(1); ONHAND N(12,2); ONORDER N(12,2); AREA2QTY N(12,2); "
        "AREA7QTY N(12,2); PORATIO N(12,4); UNIT C(6); POUNIT C(6)",
        [
            dict(PARTNO="UTLN-TEST", PART_ASSY="A", PORATIO=1, UNIT="EA", POUNIT="EA"),
            dict(
                PARTNO="COMP",
                PART_ASSY="P",
                ONHAND=balance.stores,
                ONORDER=balance.incoming,
                AREA7QTY=balance.hold,
                PORATIO=2,
                UNIT="EA",
                POUNIT="BOX",
            ),
        ],
    )
    lines = []
    if balance.received_boxes is not None:
        lines.append(
            dict(
                PONO=po_number,
                ITEMNO="0001",
                PARTNO="COMP",
                UNIT="BOX",
                ONORDER=5,
                QTYREC=balance.received_boxes,
                REJQTY=balance.rejected_boxes,
                COMPLETE="Y" if balance.received_boxes == 5 else "N",
            )
        )
    write_table(
        directory,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); REJQTY N(12,2); "
        "COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        lines,
    )
    return {path.name: path.read_bytes() for path in directory.iterdir()}


def _check_views(service, key, publication, expected, po_number="000466"):
    def read(path, body):
        status, page = call(service, key, path, body, sid=OPERATOR.sid)
        assert status == 200 and page["context"] == context(service, sid=OPERATOR.sid)
        assert page["generation_id"] == publication.generation.generation_id
        assert page["cursor"] == str(publication.cursor) and page["policy_revision"] == "1"
        return page["result"]

    inventory = read("/inventory/query", {"search": "COMP", "include_purchase_sizing": True})
    detail = read("/inventory/detail", {"part_number": "COMP"})
    history = read("/purchase-orders/report", {"scope": "history", "part_number": "COMP"})
    assert inventory["planning"]["snapshot_id"] == detail["snapshot_id"]
    assert inventory["planning"]["policy_version"] == detail["policy_version"] == "stores-paint-v1"
    (row,) = inventory["items"]
    assert row["partno"] == "COMP" and row["system_demand"] == detail["system_demand"] == 10
    assert row["onhand"] == expected.stores
    assert row["planning_eligible_on_hand"] == detail["on_hand"] == expected.stores
    assert row["open_purchase_supply"] == detail["open_purchase_supply"] == expected.incoming
    assert row["onorder"] == detail["on_order"] == expected.incoming
    assert row["to_make"] == detail["net_needed"] == expected.needed
    assert detail["allocated_purchase_supply"] == expected.incoming
    assert row["allocated_supply"] == detail["allocated_supply"] == expected.allocated

    supply = detail["evidence"]["supply"]
    incoming = [(s["supply_id"], s["quantity"]) for s in supply if s["kind"] == "purchase_line"]
    assert incoming == ([(f"pcmrp-po-line:{po_number}:0001", expected.incoming)] if expected.incoming else [])
    # The regular Stores/Paint policy leaves AREA7 unreviewed. Its physical stock
    # remains visible but cannot cover demand until released to Stores.
    held = [(s["quantity"], s["eligible"]) for s in supply if s["supply_id"] == "supply:area:COMP:AREA7"]
    assert held == ([(expected.hold, False)] if expected.hold else [])
    assert history["captured"] and history["open_count"] == int(expected.incoming > 0)
    if expected.received_boxes is None:
        assert history["items"] == []
        return None
    (line,) = history["items"]
    assert (line["po_number"], line["item_number"]) == (po_number, "0001")
    assert (line["unit"], line["stock_unit"]) == ("BOX", "EA")
    assert Decimal(line["ordered"]) == 5
    assert Decimal(line["received"]) == Decimal(str(expected.received_boxes))
    assert Decimal(line["rejected"]) == expected.rejected_boxes
    assert Decimal(line["received"]) * 2 == 10 - expected.incoming
    assert Decimal(line["stock_open"]) == expected.incoming
    return line


def _snapshots(service, key, policy_store, tmp_path, po_number="000466"):
    _, sources, root, _ = policy_store
    fixed = source_files(tmp_path / "demand")
    demand = {name: fixed[name] for name in ("BOM.DBF", "SALES.DBF")}

    def capture(name, expected):
        files = demand | _source_tables(tmp_path / name, expected, po_number)
        capture_id = uuid4().hex
        candidate = prepare(root / uuid4().hex, files, capture=capture_id)
        receipt = candidate.metadata()["receipt"]
        assert (receipt["instanceId"], receipt["captureId"]) == (INSTANCE, capture_id)
        return candidate

    def refresh(name, expected):
        candidate = capture(name, expected)
        prior = sources.current()
        published = service.inventory.publish_refresh(candidate, expected_generation=prior.generation.generation_id)
        assert published.generation == candidate and published.cursor == prior.cursor + 1
        return published, _check_views(service, key, published, expected, po_number)

    return capture, refresh


def test_purchase_refresh_reconciles_receipts_and_count(operations, signing_key, policies, tmp_path):  # noqa: F811
    _, sources, _, owner = policies
    capture, refresh = _snapshots(operations, signing_key, policies, tmp_path)
    publish = operations.inventory.publish_refresh

    # Independent expected balances in stock units. No result feeds the next capture.
    short = Balance(None, 0, 0, 0, allocated=0, needed=10)
    issued = Balance(0, 0, 0, 10, allocated=10, needed=0)
    stores = Balance(1.5, 3, 0, 7, allocated=10, needed=0)
    held = Balance(3.5, 3, 4, 3, allocated=6, needed=4)
    corrected = Balance(3, 3, 3, 4, allocated=7, needed=3)
    accepted = Balance(3, 6, 0, 4, allocated=10, needed=0)
    final = Balance(5, 10, 0, 0, allocated=10, needed=0)
    adjusted = Balance(5, 8, 0, 0, allocated=8, needed=2)
    refresh("short", short)
    order, _ = refresh("issue", issued)
    partial, _ = refresh("stores", stores)

    # A fully decoded candidate based on the wrong predecessor must stay invisible.
    inspection = capture("stale-hold", held)
    before = counts(owner)
    with pytest.raises(PublicationConflict, match="Active generation changed"):
        publish(inspection, expected_generation=order.generation.generation_id)
    assert sources.current() == partial and counts(owner) == before
    _check_views(operations, signing_key, partial, stores)
    original, _ = refresh("hold", held)

    # A fresh capture of unchanged balances records no new stock movements.
    repeated, _ = refresh("hold-again", held)
    assert repeated.observation_count == 0
    refresh("correct-hold", corrected)
    release, _ = refresh("accept", accepted)

    # A late retry returns its original receipt without undoing the acceptance.
    before = counts(owner)
    assert publish(original.generation, expected_generation=partial.generation.generation_id) == original
    assert sources.current() == release and counts(owner) == before
    _check_views(operations, signing_key, release, accepted)
    refresh("final", final)
    count, _ = refresh("count-adjustment", adjusted)
    assert owner.execute(
        "SELECT old_value,new_value,delta FROM companion_service.source_observations "
        "WHERE generation_id=%s AND part_number='COMP' AND field='onhand'",
        (count.generation.generation_id,),
    ).fetchall() == [(10, 8, -2)]


def _check_order(order, issued, item_numbers, imported, expected):
    assert order["issued_revision"] == issued["issued_revision"]
    assert order["document"] == issued["document"]
    (line,) = order["document"]["lines"]
    assert order["po_number"] == imported["po_number"] == "002071"
    assert item_numbers[line["line_id"]] == imported["item_number"] == "0001"
    assert line["part_number"] == imported["part_number"] == "COMP"
    assert line["purchase_unit"] == imported["unit"] == "BOX"
    assert line["stock_unit"] == imported["stock_unit"] == "EA"
    assert Decimal(line["purchase_quantity"]) == Decimal(imported["ordered"]) == 5
    assert Decimal(line["stock_quantity"]) == 10 and Decimal(line["units_per_purchase"]) == 2

    assert Decimal(imported["stock_open"]) == expected.incoming
    net = _check_balances(order, expected)
    assert net == Decimal(imported["received"]) * Decimal(line["units_per_purchase"])


def _check_balances(order, expected):
    (line,) = order["document"]["lines"]
    (balance,) = order["balances"]
    assert balance["line_id"] == line["line_id"]
    assert Decimal(balance["open_quantity"]) == expected.incoming
    assert Decimal(balance["rejected_quantity"]) == 0
    usable, held = Decimal(balance["usable_quantity"]), Decimal(balance["held_quantity"])
    assert (usable, held) == (expected.stores, expected.hold)
    holds = [(h["receiver_number"], h["packing_slip"], Decimal(h["quantity"])) for h in balance["holds"]]
    assert holds == ([("000003", "H-1", expected.hold)] if expected.hold else [])
    # Acceptance only transfers stock. A count correction reduces the original receipt.
    net = sum(
        Decimal(event["stock_quantity"]) * (1 if event["operation"] == "receive_po" else -1)
        for event in order["receipts"]
        if event["operation"] in {"receive_po", "correct_receipt"}
    )
    assert net == usable + held
    return net


def _submit_boxes(buy, send):
    send.catalog["COMP"] = send.catalog["007"] | {"purchase_unit": "BOX", "stock_per_purchase_unit": "2"}
    component = REQUEST["lines"][0] | {"part_number": "COMP", "quantity": "10"}
    quote = buy("create", {"lines": [component], "suppliers": REQUEST["suppliers"][:1]})[1]["request"]
    reply(buy, quote["request_id"], "V1", "COMP", price="10", price_basis="pack", units_per_pack="2")
    saved = send("save", draft(quote["request_id"], "V1", "COMP"))[1]["order"]
    return send("command", _at(saved, action="submit"))[1]["order"]


def test_signed_order_receivers_reconcile_with_independent_refreshes(
    request,
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    policies,  # noqa: F811
    buyer,  # noqa: F811
    orders,  # noqa: F811
    tmp_path,
):
    _, sources, _, _ = policies
    _, refresh = _snapshots(operations, signing_key, policies, tmp_path, po_number="002071")
    short = Balance(None, 0, 0, 0, allocated=0, needed=10)
    before, _ = refresh("short", short)
    # The simulated writer's source check must refer to the opening capture.
    writer = request.getfixturevalue("delivery")
    review = _submit_boxes(buyer, orders)
    issue = _at(review, action="approve_issue")
    issue_key = str(uuid4())
    commands = [(issue, issue_key)]
    issued = orders("command", issue, key=issue_key)[1]["order"]
    assert issued["status"] == "open" and issued["issued_revision"] and issued["receipts"] == []
    (line,) = issued["document"]["lines"]
    # Simulate the original item numbering from issue order, before any receipts.
    (intent,) = writer.applied
    assert intent["operation"] == "issue_po"
    item_numbers = {row["line_id"]: f"{n:04d}" for n, row in enumerate(intent["lines"], 1)}
    assert item_numbers == {line["line_id"]: "0001"}

    # The signed order adds no supply by itself. Its imported line covers demand once.
    _check_views(operations, signing_key, before, short, "002071")
    opening = Balance(0, 0, 0, 10, allocated=10, needed=0)
    published, imported = refresh("issue", opening)
    lookup = {"order_id": issued["order_id"]}
    current = orders("detail", lookup)[1]["order"]
    _check_order(current, issued, item_numbers, imported, opening)

    # These DBF balances are specified independently of the writer and order journal.
    complete = Balance(5, 10, 0, 0, allocated=10, needed=0)
    steps = [
        ("receive_po", "Stores", "3", "S-1", "000002", Balance(1.5, 3, 0, 7, allocated=10, needed=0)),
        ("receive_po", "Hold", "7", "H-1", "000003", Balance(5, 3, 7, 0, allocated=3, needed=7)),
        ("correct_receipt", "Hold", "1", "H-1", "000003", Balance(4.5, 3, 6, 1, allocated=4, needed=6)),
        ("accept_receipt", "Stores", "6", "H-1", "000003", Balance(4.5, 9, 0, 1, allocated=10, needed=0)),
        ("receive_po", "Stores", "1", "S-2", "000006", complete),
    ]
    received = date.today().isoformat()
    previous = opening
    for index, (action, area, quantity, slip, receiver, expected) in enumerate(steps, 1):
        receipt = dict(
            line_id=line["line_id"], area=area, stock_quantity=quantity, packing_slip=slip, received_date=received
        )
        if action != "receive_po":
            receipt["receiver_number"] = receiver
        reason = "Count correction" if action == "correct_receipt" else ""
        command = _at(current, action=action, receipt=receipt, reason=reason)
        key = str(uuid4())
        commands.append((command, key))
        status, result = orders("command", command, key=key)
        assert status == 200, result
        # The signed order advances immediately. Stock and Planning still
        # belong to the previous publication until the next capture succeeds.
        _check_balances(result["order"], expected)
        assert sources.current() == published
        _check_views(operations, signing_key, published, previous, "002071")
        published, imported = refresh(f"step-{index}", expected)
        previous = expected
        current = orders("detail", lookup | {"receipt_command_id": key})[1]["order"]
        assert current["status"] == ("received" if index == len(steps) else "partial")
        assert len(current["receipts"]) == index
        (event,) = [entry for entry in current["receipts"] if entry.get("command_id") == key]
        assert (receipt | {"operation": action, "receiver_number": receiver}).items() <= event.items()
        if action == "receive_po":
            assert event["terms"]["issued_revision"] == issued["issued_revision"]
        _check_order(current, issued, item_numbers, imported, expected)

    # Retry even the old issue and the corrected Hold after the final capture.
    final = orders("detail", lookup)[1]["order"]
    assert [
        (event["receiver_number"], event["stock_quantity"])
        for event in final["receipts"]
        if event["operation"] == "receive_po"
    ] == [("000002", "3"), ("000003", "7"), ("000006", "1")]
    for command, key in commands:
        assert orders("command", command, key=key)[1]["order"] == final
    assert len(writer.applied) == len(commands)
    assert orders("detail", lookup)[1]["order"] == final
    assert sources.current() == published
    _check_views(operations, signing_key, published, complete, "002071")


def _move_receipt(areas, event):
    # The pilot's Restricted AREA3 and the capture's unreviewed AREA7 both
    # represent inspection custody here. Neither can fulfill demand.
    units = Decimal(event["stock_quantity"])
    match event["operation"], event["area"]:
        case "receive_po", "Stores":
            return areas.move({"STORES": units})
        case "receive_po", "Hold":
            return areas.move({"AREA3": units})
        case "accept_receipt", "Stores":
            return areas.move({"AREA3": -units, "STORES": units})
        case ("correct_receipt", "Hold") | ("reject_receipt", "Return"):
            return areas.move({"AREA3": -units})
        case _:
            pytest.fail("Unexpected verified receipt operation or destination")


def _verified_receipt(send, writer, prior, action, receipt, receiver):
    reason = {"correct_receipt": "Count correction", "reject_receipt": "Damaged"}.get(action, "")
    command = _at(prior, action=action, receipt=receipt, reason=reason)
    key = str(uuid4())
    if action == "reject_receipt":
        # The writer applied the return. The journal still has no verified debit.
        writer.outcome = "timeout"
        uncertain = send("command", command, key=key)[1]["order"]
        writer.outcome = "verified"
        assert uncertain["status"] == "uncertain" and uncertain["pending_operation"] == action
        assert uncertain["receipts"] == prior["receipts"] and uncertain["balances"] == prior["balances"]
        assert send("command", command, key=key)[1]["order"] == uncertain
        verified = send("command", _at(uncertain, action="verify"))[1]["order"]
        assert send("command", command, key=key)[1]["order"] == verified
        assert writer.checked == [writer.applied[-1]]
    else:
        verified = send("command", command, key=key)[1]["order"]

    # Consume only the newly verified event, including after a lost reply.
    lookup = {"order_id": prior["order_id"], "receipt_command_id": key}
    detail = send("detail", lookup)[1]["order"]
    assert len(detail["receipts"]) == len(prior["receipts"]) + 1
    event = detail["receipts"][-1]
    assert event["command_id"] == key and event["posted_revision"] == verified["revision"]
    assert (receipt | {"operation": action, "receiver_number": receiver}).items() <= event.items()
    if action == "reject_receipt":
        assert event["debit_number"] == "000911" and event.get("replacement_open_quantity") is None
    assert detail["balances"] == verified["balances"]
    return verified, event


def test_verified_receipts_reconcile_rejected_stock_with_inventory_and_planning(
    request,
    operations,  # noqa: F811
    signing_key,  # noqa: F811
    policies,  # noqa: F811
    buyer,  # noqa: F811
    orders,  # noqa: F811
    tmp_path,
):
    _, sources, _, _ = policies
    capture, refresh = _snapshots(operations, signing_key, policies, tmp_path, po_number="002071")
    refresh("short", Balance(None, 0, 0, 0, allocated=0, needed=10))
    writer = request.getfixturevalue("delivery")
    review = _submit_boxes(buyer, orders)
    current = orders("command", _at(review, action="approve_issue"))[1]["order"]
    assert current["status"] == "open" and current["po_number"] == "002071"
    (line,) = current["document"]["lines"]
    assert (line["part_number"], line["units_per_purchase"], line["purchase_quantity"]) == ("COMP", "2", "5")
    previous = Balance(0, 0, 0, 10, allocated=10, needed=0)
    published, _ = refresh("issue", previous)

    # Rejection leaves cumulative receipts unchanged. Only the correction reopens supply.
    returned = Balance(4.5, 7, 0, 1, allocated=8, needed=2, rejected_boxes=1)
    complete = Balance(5, 8, 0, 0, allocated=8, needed=2, rejected_boxes=1)
    steps = [
        ("receive_po", "Stores", "3", "S-1", "000002", 0, Balance(1.5, 3, 0, 7, allocated=10, needed=0)),
        ("receive_po", "Hold", "7", "H-1", "000003", 0, Balance(5, 3, 7, 0, allocated=3, needed=7)),
        ("correct_receipt", "Hold", "1", "H-1", "000003", 0, Balance(4.5, 3, 6, 1, allocated=4, needed=6)),
        ("accept_receipt", "Stores", "4", "H-1", "000003", 0, Balance(4.5, 7, 2, 1, allocated=8, needed=2)),
        ("reject_receipt", "Return", "2", "H-1", "000003", 2, returned),
        ("receive_po", "Stores", "1", "S-2", "000007", 2, complete),
    ]
    areas = AreaBalances()
    received = date.today().isoformat()
    for index, (action, area, quantity, slip, receiver, rejected, expected) in enumerate(steps, 1):
        receipt = dict(
            line_id=line["line_id"], area=area, stock_quantity=quantity, packing_slip=slip, received_date=received
        )
        if action != "receive_po":
            receipt["receiver_number"] = receiver
        stale = capture("before-return", previous) if action == "reject_receipt" else None
        current, event = _verified_receipt(orders, writer, current, action, receipt, receiver)
        assert len(writer.applied) == index + 1
        areas = _move_receipt(areas, event)
        (balance,) = current["balances"]
        assert areas.stores == Decimal(balance["usable_quantity"]) == expected.stores
        assert areas.inspection == Decimal(balance["held_quantity"]) == expected.hold
        assert Decimal(balance["open_quantity"]) == expected.incoming
        assert Decimal(balance["rejected_quantity"]) == rejected
        assert areas.paint == 0
        if action == "receive_po" and area == "Hold":
            position = areas.position()
            assert (position.total_on_hand, position.planning_eligible_on_hand) == ("10", "3")

        # Only a complete publication may change Planning, even after verification.
        assert sources.current() == published
        _check_views(operations, signing_key, published, previous, "002071")
        prior = published
        published, imported = refresh(f"receipt-{index}", expected)
        assert Decimal(imported["received"]) * 2 == areas.stores + areas.inspection + rejected
        assert Decimal(imported["rejected"]) * 2 == rejected
        if stale is not None:
            with pytest.raises(PublicationConflict, match="Active generation changed"):
                operations.inventory.publish_refresh(stale, expected_generation=prior.generation.generation_id)
            assert sources.current() == published
            _check_views(operations, signing_key, published, expected, "002071")
        previous = expected
    assert current["status"] == "received"
    assert len(current["receipts"]) == 6 and len(writer.applied) == 7
    (only_order,) = orders("list", {"queue": "all"})[1]["orders"]
    assert only_order["order_id"] == current["order_id"]
    assert orders("list", {"queue": "replacements"})[1]["orders"] == []

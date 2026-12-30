"""Exercise only disposable copies of the qualified practice database. No configurable DBF path."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import NamedTuple
from uuid import uuid4

from book_builder.service.bom_direct_transport import PROVIDER_SHA256, local_path
from dbfread import DBF

BASE = Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion/Rehearsals"
PRACTICE = Path("engineering-bom-970p/UTEM-Practice")
SOURCE = BASE / PRACTICE
LAB = BASE / "Purchasing"
BIN = LAB / "tools/Pcmrp.PurchaseWriter.exe"
TABLES = ("purchase", "partmast", "receive", "addrbook")
MEMBERS = tuple(f"{name}.{ext}" for name in TABLES for ext in ("dbf", "cdx", "fpt")) + (
    "area.mem",
    "costave.mem",
    "recarea.mem",
    "recsetup.mem",
    "stocktra.dbf",
    "stocktra.cdx",
    "partvend.dbf",
    "partvend.cdx",
)


def digest(path):
    with local_path(path, file=True).open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest().upper()


def stage():
    base = local_path(BASE)
    local_path(SOURCE)
    if (SOURCE / "RECSCOST.FLG").exists():
        raise ValueError("Unqualified receiver standard-cost override")
    lab = base / "Purchasing"
    lab.mkdir(exist_ok=True)
    local_path(lab)
    target = lab / uuid4().hex[:12]
    target.mkdir()
    local_path(target)
    data = target / "PCMRPCompanion/Rehearsals" / PRACTICE
    data.mkdir(parents=True)
    local_path(data)
    journal = target / "purchase-writer-journal"
    journal.mkdir()
    before = {member: digest(SOURCE / member) for member in MEMBERS}
    for member in MEMBERS:
        with (
            local_path(SOURCE / member, file=True).open("rb") as src,
            (data / member).open("xb") as out,
        ):
            shutil.copyfileobj(src, out, 1024 * 1024)
    if before != {m: digest(data / m) for m in MEMBERS} or before != {
        m: digest(SOURCE / m) for m in MEMBERS
    }:
        raise RuntimeError("Source changed or copy was incomplete")
    (target / "baseline.json").write_text(json.dumps(before), encoding="ascii")
    (data / ".purchase-practice").write_text(str(uuid4()), encoding="ascii")
    print("Verified isolated practice copy", target.name)
    return target


def rows(data, name, fields, *, include_deleted=False):
    for _, values in numbered_rows(data, name, fields, include_deleted=include_deleted):
        yield values


def numbered_rows(data, name, fields, *, include_deleted=False):
    table = DBF(
        str(data / (name + ".dbf")), encoding="cp1252", char_decode_errors="strict"
    )
    selected = {}
    start = 1
    for field in table.fields:
        if field.name in fields.split():
            selected[field.name] = slice(start, start + field.length)
        start += field.length
    assert len(selected) == len(fields.split())
    with open(table.filename, "rb") as stream:
        stream.seek(table.header.headerlen)
        for position in range(1, table.header.numrecords + 1):
            record = stream.read(table.header.recordlen)
            if len(record) != table.header.recordlen or record[:1] not in (b" ", b"*"):
                raise RuntimeError("Unrecognized or truncated practice record")
            if record.startswith(b" ") or (include_deleted and record.startswith(b"*")):
                yield (
                    position,
                    {
                        key: record[span].decode("cp1252").strip()
                        for key, span in selected.items()
                    },
                )


def quantity(row, key):
    return Decimal(row[key] or "0")


def supplier_and_parts(data, *, packed=False):
    vendors = {
        r["ID"]: r["NAME"]
        for r in rows(data, "addrbook", "ID NAME TYPE STATUS")
        if r["TYPE"] == "VEN" and r["STATUS"] in ("", "APP") and r["ID"] and r["NAME"]
    }
    parts = {}
    for row in rows(
        data,
        "partmast",
        "PARTNO PART_ASSY SERIALITEM OBSOLETE BLOCKPO UNIT POUNIT PORATIO ONHAND ONORDER COST "
        "AREA7QTY DESCRIPT LASTPOCOST RECAREA AVAIL STDCOST",
    ):
        if (
            row["PART_ASSY"] == "P"
            and row["SERIALITEM"] != "T"
            and row["OBSOLETE"] != "T"
            and row["BLOCKPO"] != "T"
            and row["DESCRIPT"]
            and quantity(row, "RECAREA") in (0, 1)
            and (
                (
                    packed
                    and quantity(row, "PORATIO") > 1
                    and row["UNIT"]
                    and row["POUNIT"]
                    and quantity(row, "ONHAND") >= 0
                    and quantity(row, "ONORDER") >= 0
                )
                or (
                    not packed
                    and row["UNIT"] == "EA"
                    and row["POUNIT"] in ("EA", "")
                    and quantity(row, "PORATIO") == 1
                    and quantity(row, "ONHAND") > 0
                    and quantity(row, "ONORDER") == 0
                    and quantity(row, "COST") > 0
                    and quantity(row, "AREA7QTY") == 0
                )
            )
        ):
            parts[row["PARTNO"]] = row
    by_supplier = {}
    for row in rows(data, "partvend", "VENDID PARTNO VENDCURNCY VENDPN"):
        if (
            row["VENDID"] in vendors
            and row["PARTNO"] in parts
            and row["VENDCURNCY"] in ("", "USD")
        ):
            by_supplier.setdefault(row["VENDID"], {})[row["PARTNO"]] = {
                **parts[row["PARTNO"]],
                "VENDPN": row["VENDPN"] or None,
            }
    key = max(by_supplier, key=lambda k: len(by_supplier[k]))
    assert len(by_supplier[key]) >= (1 if packed else 2)
    return key, vendors[key], list(by_supplier[key].values())[:2]


def enroll(target, target_id):
    """Start the actual Companion adapter with both enrollment layers on disposable data."""
    from book_builder.service.purchase_delivery import PracticeWriter, for_practice

    assert target.parent == LAB and len(target.name) == 12
    env = {
        "instance_id": str(uuid4()),
        "source_instance_id": str(uuid4()),
        "target_id": target_id,
    }
    local_path(target / "purchase-writer-journal")
    (target / "bom-writer-journal").mkdir(exist_ok=True)
    for role, source, writer in (
        ("bom", LAB / "bom-tools", "Pcmrp.BomWriter.exe"),
        ("purchase", BIN.parent, "Pcmrp.PurchaseWriter.exe"),
    ):
        directory = target / f"{role}-writer"
        directory.mkdir(exist_ok=True)
        local_path(directory)
        for member in (writer, "vfpoledb.dll"):
            path = directory / member
            if path.exists():
                local_path(path, file=True)
            shutil.copyfile(local_path(source / member, file=True), path)
        settings = {
            **env,
            "schema": f"companion-{role}-release-practice-1",
            "writer_sha256": digest(directory / writer),
        }
        if role == "purchase":
            settings["operations"] = [
                "issue_po",
                "amend_po",
                "cancel_po",
                "receive_po",
                "accept_receipt",
                "reject_receipt",
                "correct_receipt",
            ]
        file = target / f"{role}-release-practice.json"
        if file.exists():
            local_path(file, file=True)
        file.write_text(json.dumps(settings), encoding="ascii")

    os.environ["LOCALAPPDATA"] = str(target)
    adapter = for_practice(
        PracticeWriter(target, env["instance_id"], env["source_instance_id"])
    )
    assert adapter.available() and len(adapter.enabled_operations()) == 7
    assert not for_practice(
        PracticeWriter(target, uuid4(), env["source_instance_id"])
    ).available()
    return adapter


def pack_order(data, issue):
    """Select one approved detached vendor part with a non-unit stock ratio."""
    from copy import deepcopy

    vendor, display, candidates = supplier_and_parts(data, packed=True)
    part = candidates[0]
    ratio = quantity(part, "PORATIO")
    assert ratio > 1
    order = deepcopy(issue)
    order.update(
        supplier_id=vendor,
        supplier_name=display,
        order_id="2",
        operation_id=str(uuid4()),
        freight="8.00",
        related_document="TEST-RELEASE-1",
    )
    line = order["lines"][0]
    line.update(
        line_id=str(uuid4()),
        part_number=part["PARTNO"],
        vendor_part_number=part["VENDPN"],
        description=part["DESCRIPT"],
        stock_unit=part["UNIT"],
        purchase_unit=part["POUNIT"],
        stock_quantity=str(3 * ratio),
        purchase_quantity="3",
        units_per_purchase=str(ratio),
        price=str(Decimal("2.50") * ratio),
        discount_percent="10.00",
        tax_percent="8.2500",
    )
    order["lines"] = [line]
    assert order["po_number"] is None and order["operation"] == "issue_po"
    return order, part, ratio


def purchase_pack_case(data, adapter, issue, today, command):
    """Repeat with a real non-unit Part Master ratio, a trade discount and one shipment fee."""
    order, part, ratio = pack_order(data, issue)
    line = order["lines"][0]
    answer = command(order)
    po = answer["po_number"]
    assert adapter.verify(order)["po_number"] == po

    area_fields = ["ONHAND", *(f"AREA{i}QTY" for i in range(2, 21))]

    def inventory(count):
        stock = next(
            r
            for r in rows(
                data,
                "partmast",
                "PARTNO ONORDER LASTPOCOST AVAIL COST " + " ".join(area_fields),
            )
            if r["PARTNO"] == part["PARTNO"]
        )
        # 9.70P records the gross pack price per stock unit at issue.
        assert quantity(stock, "LASTPOCOST") == Decimal("2.50")
        assert quantity(stock, "AVAIL") == quantity(part, "AVAIL") + ratio * 3
        assert quantity(stock, "ONORDER") == quantity(part, "ONORDER") + ratio * (
            3 - count
        )
        assert quantity(stock, "ONHAND") == quantity(part, "ONHAND") + ratio * count
        return sum(quantity(stock, field) for field in area_fields), quantity(
            stock, "COST"
        )

    units, average = inventory(0)
    assert average == quantity(part, "COST")
    receivers = {}
    previous = order["operation_id"]
    # The first two shipments share the PO fee. Only the third includes a
    # separately reviewed surcharge. All three survive exact replay.
    charges = {1: "8.00", 2: "0.00", 3: "3.50"}
    for i, fee in charges.items():
        receipt = order.copy()
        receipt.update(
            operation="receive_po",
            freight_allocation={
                "assigned": "0.00" if i == 1 else "8.00",
                "charge": fee,
            },
            operation_id=str(uuid4()),
            previous_operation_id=previous,
            revision=str(int(order["revision"]) + i),
            po_number=po,
            receipt={
                "line_id": line["line_id"],
                "stock_quantity": str(ratio),
                "packing_slip": f"PACK-{i}",
                "receiver_number": None,
                "received_date": today,
                "area": "Stores",
            },
        )
        if i == 3:
            receipt["reason"] = "Approved expedited final shipment"
            receipt["freight_allocation"]["extra"] = fee
        if i == 2:
            repeated = receipt | {
                "freight_allocation": {"assigned": "8.00", "charge": "8.00"}
            }
            rejected = adapter.deliver(repeated)
            assert (
                rejected["status"] == "conflict"
                and rejected["reason"] == "freight_changed"
            )
            assert inventory(1) == (units, average)
        posted = adapter.deliver(receipt)
        assert posted["status"] == "verified" and posted == adapter.verify(receipt)
        assert posted["evidence"]["freight_charged"] == fee
        assert posted == adapter.deliver(receipt)
        altered = receipt | {
            "freight_allocation": receipt["freight_allocation"] | {"charge": "1.00"}
        }
        assert adapter.verify(altered)["status"] == "unknown"
        number = posted["receiver_number"]
        assert number and number not in receivers
        receivers[number] = (i, units, average)
        previous = receipt["operation_id"]
        # The trade discount reduces inventory valuation. Freight, sales tax
        # and the gross Last PO Cost are separate from that calculation.
        average = (
            (units * average + ratio * Decimal("2.25")) / (units + ratio)
        ).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
        units += ratio
        assert inventory(i) == (units, average)
    current = next(
        r
        for r in rows(
            data,
            "purchase",
            "PONO ITEMNO CONTRACT ONORDER QTYREC FREIGHT TAXR DISCOUNT STDCOST ORDATEREQ ORSHIPDATE",
        )
        if r["PONO"] == po
    )
    assert (
        current["CONTRACT"] == "TEST-RELEASE-1"
        and quantity(current, "ONORDER") == 3
        and quantity(current, "QTYREC") == 3
        and quantity(current, "STDCOST") == quantity(part, "STDCOST") * ratio
        and current["ORDATEREQ"] == current["ORSHIPDATE"] == today.replace("-", "")
    )
    assert (
        quantity(current, "FREIGHT") == 8
        and quantity(current, "DISCOUNT") == 10
        and quantity(current, "TAXR") == Decimal("8.25")
    )
    receipts = [
        r
        for r in rows(
            data,
            "receive",
            "PONO FREIGHT TAXR DISCOUNT QTYREC CONTRACT NCNR AMOUNTPD "
            "RECEIVENO PACKLIST ORGAREAQTY ORGAVECOST BACKORDER INTOAREA",
        )
        if r["PONO"] == po
    ]
    assert len(receipts) == 3 and {r["RECEIVENO"] for r in receipts} == set(receivers)
    for r in receipts:
        i, opening, prior_cost = receivers[r["RECEIVENO"]]
        assert r["PACKLIST"] == f"PACK-{i}" and r["INTOAREA"] == "STORES"
        assert quantity(r, "ORGAREAQTY") == opening
        assert quantity(r, "ORGAVECOST") == prior_cost
        assert quantity(r, "BACKORDER") == 3 - i
        assert quantity(r, "QTYREC") == 1
        assert r["CONTRACT"] == current["CONTRACT"]
        assert r["NCNR"] == "F" and r["AMOUNTPD"] == "0.00"
        assert quantity(r, "FREIGHT") == Decimal(charges[i])
        assert quantity(r, "DISCOUNT") == 10
        assert quantity(r, "TAXR") == Decimal("8.25")
    print(
        "Pack units, linked document, discount, taxes, three deliveries, one PO fee, explicit extra and replay passed"
    )


def freight_across_lines(data, issue, today, command):
    """The carrier can deliver line two before the item that holds the PO charge."""
    order = {
        **issue,
        "order_id": "83",
        "operation_id": str(uuid4()),
        "freight": "8.00",
    }
    po = command(order)["po_number"]
    delivery = {
        **order,
        "operation": "receive_po",
        "operation_id": str(uuid4()),
        "previous_operation_id": order["operation_id"],
        "revision": "4",
        "po_number": po,
        "receipt": {
            "line_id": order["lines"][1]["line_id"],
            "stock_quantity": "1",
            "packing_slip": "BOTH",
            "received_date": today,
            "area": "Stores",
        },
        "freight_allocation": {"assigned": "0.00", "charge": "8.00"},
    }
    answer = command(delivery)
    assert answer["evidence"]["freight_charged"] == "8.00"
    before = {m: digest(data / m) for m in MEMBERS}
    amendment = {
        **order,
        "operation": "amend_po",
        "operation_id": str(uuid4()),
        "previous_operation_id": delivery["operation_id"],
        "po_number": po,
        "revision": "5",
        "freight": "4.00",
    }
    assert command(amendment, expected="conflict")["reason"] == "received_freight"
    assert before == {m: digest(data / m) for m in MEMBERS}
    assert command(delivery, mode="verify") == answer
    other = {
        **delivery,
        "operation_id": str(uuid4()),
        "previous_operation_id": delivery["operation_id"],
        "revision": "5",
        "receipt": {**delivery["receipt"], "line_id": order["lines"][0]["line_id"]},
        "freight_allocation": {"assigned": "8.00", "charge": "0.00"},
    }
    assert command(other)["evidence"]["freight_charged"] == "0.00"
    assert [
        quantity(row, "FREIGHT")
        for row in rows(data, "receive", "PONO FREIGHT")
        if row["PONO"] == po
    ] == [Decimal(8), Decimal(0)]
    print("Out-of-order delivery, protected freight and shared slip passed")


def overlapping_inspections(data, adapter, issue, today, command, journal):
    """Two POs share an inspected part, not their balances or receiver identity."""
    from copy import deepcopy

    first = deepcopy(issue["lines"][0])
    first.update(stock_quantity="3", purchase_quantity="3")
    number = first["part_number"]

    def balances():
        row = next(
            r
            for r in rows(data, "partmast", "PARTNO ONHAND AREA7QTY ONORDER")
            if r["PARTNO"] == number
        )
        return tuple(
            quantity(row, field) for field in ("ONHAND", "AREA7QTY", "ONORDER")
        )

    initial, holding, ordered = balances()

    def create(identifier):
        planned = {
            **issue,
            "operation_id": str(uuid4()),
            "order_id": identifier,
            "lines": [{**first, "line_id": str(uuid4())}],
        }
        answer = command(planned)
        return planned, answer["po_number"]

    def hold_or_accept(previous, po, receiver=None):
        event = {
            **previous,
            "operation_id": str(uuid4()),
            "previous_operation_id": previous["operation_id"],
            "po_number": po,
            "revision": str(int(previous["revision"]) + 1),
            "operation": "accept_receipt" if receiver else "receive_po",
            "receipt": {
                "line_id": previous["lines"][0]["line_id"],
                "stock_quantity": "3",
                "receiver_number": receiver,
                "packing_slip": f"QC-{po}",
                "received_date": today,
                "area": "Stores" if receiver else "Hold",
            },
        }
        # The native envelope has an operation_id that the adapter validates
        # and consumes. Compare the public result to its own public replay.
        result = adapter.deliver(event)
        assert result["status"] == "verified" and result == adapter.verify(event)
        return event, result["receiver_number"]

    a, po_a = create("3")
    b, po_b = create("4")
    assert po_a != po_b and balances() == (initial, holding, ordered + 6)
    a_held, receiver_a = hold_or_accept(a, po_a)
    b_held, receiver_b = hold_or_accept(b, po_b)
    assert receiver_a != receiver_b and balances() == (initial, holding + 6, ordered)
    assert adapter.verify(a_held)["status"] == "verified"
    # The sibling proof now owns the latest balance. A restore of only the
    # part master must not return success for either order.
    path = local_path(journal / (b_held["operation_id"] + ".verified"), file=True)
    original = path.read_bytes()
    try:
        record = json.loads(original)
        record["PartHashes"][number] = "0" * 64
        path.write_text(json.dumps(record), encoding="ascii")
        assert adapter.verify(a_held)["status"] == "unknown"
        assert adapter.verify(b_held)["status"] == "unknown"
    finally:
        path.write_bytes(original)
    hold_or_accept(a_held, po_a, receiver_a)
    assert balances() == (initial + 3, holding + 3, ordered)
    hold_or_accept(b_held, po_b, receiver_b)
    assert balances() == (initial + 6, holding, ordered)
    for original in (a, b, a_held, b_held):
        assert adapter.verify(original)["status"] == "verified"
    assert balances() == (initial + 6, holding, ordered)
    print(
        "Two simultaneous holds cleared independently. Replay and partial restores checked."
    )


def check_planning(data, po, expected, *, reporting=None):
    """Decode storage through the real refresh path. A blank numeric field is not zero."""
    import sqlite3
    from contextlib import closing

    from pcmrp.purchase_reporting import (
        buyer_report,
        capture_purchases,
        seal_purchase_reporting,
    )
    from pcmrp.purchase_supply import purchase_identity, read_purchase_supply
    from pcmrp.reader import PcmrpReader

    reader = PcmrpReader(str(data))
    if reporting is None:
        source = read_purchase_supply(reader)
    else:
        report_day, item, original, required = reporting
        source, raw, units = capture_purchases(reader)
        assert raw is not None
        selected = [
            record for record in raw if (record.get("PONO") or "").strip() == po
        ]
        del raw
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            seal_purchase_reporting(
                db, reader, source, selected, units, suppliers=False
            )
            report = buyer_report(
                db,
                {"scope": "open", "limit": 100, "offset": 0, "search": ""},
                report_day,
            )
        assert report["captured"] and report["total"] == 1
        (displayed,) = report["items"]
        assert (displayed["po_number"], displayed["item_number"]) == (po, item)
        assert displayed["original_required"] == original.isoformat()
        assert displayed["due_date"] == required.isoformat()
        assert displayed["late"] is (required < report_day)
        assert report["late_count"] == int(required < report_day)
        assert Decimal(displayed["stock_open"]) == expected[displayed["part_number"]]
    prefix = purchase_identity(po, "")
    active = [line for line in source.supply if line.supply_id.startswith(prefix)]
    assert not any(line.supply_id.startswith(prefix) for line in source.exclusions)
    assert len(active) == len(expected)
    assert {
        line.part_number: Decimal(str(line.quantity_ordered))
        - Decimal(str(line.quantity_received))
        for line in active
    } == expected
    # Keep other POs for these parts in the planner's reconciliation.
    return tuple(line for line in source.supply if line.part_number in expected)


def date_only_amendment(data, adapter, issue, today):
    """Move one overdue line without duplicating supply or undoing a newer cost."""
    from pcmrp.production_planning import (
        InventoryAreaPolicy,
        InventoryAreaRule,
        PartSnapshot,
        PlanningSnapshot,
        plan_inventory,
    )
    from pcmrp.purchase_supply import purchase_identity

    # Hold the reporting day fixed. Neither deadline precedes the actual PO.
    issued = date.fromisoformat(today)
    requested = issued + timedelta(days=1)
    report_day = issued + timedelta(days=2)
    revised = issued + timedelta(days=100)
    # Reuse the part already qualified for a physical receipt on this day.
    line = {
        **issue["lines"][0],
        "line_id": str(uuid4()),
        "purchase_quantity": "10",
        "stock_quantity": "10",
        "expected_date": requested.isoformat(),
    }
    number = line["part_number"]
    order = {
        **issue,
        "operation_id": str(uuid4()),
        "order_id": "5",
        "delivery_date": requested.isoformat(),
        "lines": [line],
    }

    def post(intent):
        answer = adapter.deliver(intent)
        assert answer["status"] == "verified", (
            intent["operation"],
            answer.get("reason"),
        )
        return answer

    def change(previous, po, operation):
        return {
            **previous,
            "operation": operation,
            "operation_id": str(uuid4()),
            "previous_operation_id": previous["operation_id"],
            "revision": str(int(previous["revision"]) + 1),
            "po_number": po,
        }

    po = post(order)["po_number"]
    # A second PO sets a distinguishable Last PO Cost. Close its balance so
    # the only remaining supply is the older line being rescheduled.
    newer = {
        **order,
        "order_id": "6",
        "operation_id": str(uuid4()),
        "lines": [{**line, "line_id": str(uuid4()), "price": "3.75"}],
    }
    newer_po = post(newer)["po_number"]
    assert newer_po != po
    post(change(newer, newer_po, "cancel_po"))

    def check(due):
        (row,) = (
            r
            for r in rows(
                data,
                "purchase",
                "PONO ITEMNO PARTNO PODATE ORDATEREQ DLRYDATE ONORDER QTYREC COST",
            )
            if r["PONO"] == po
        )
        assert row["PARTNO"] == number and row["ITEMNO"]
        assert row["PODATE"] == issued.strftime("%m/%d/%Y")
        assert row["ORDATEREQ"] == requested.strftime("%Y%m%d")
        assert row["DLRYDATE"] == due.strftime("%m/%d/%Y")
        assert Decimal(row["ONORDER"]) == 10 and Decimal(row["QTYREC"]) == 0
        assert Decimal(row["COST"]) == Decimal("2.45")
        master = next(
            r
            for r in rows(data, "partmast", "PARTNO ONORDER LASTPOCOST")
            if r["PARTNO"] == number
        )
        assert quantity(master, "ONORDER") == 10
        assert quantity(master, "LASTPOCOST") == Decimal("3.75")
        supply = check_planning(
            data,
            po,
            {number: Decimal(10)},
            reporting=(report_day, row["ITEMNO"], requested, due),
        )
        snapshot = PlanningSnapshot(
            snapshot_id="planning:date-change:" + due.isoformat(),
            as_of_date=report_day.isoformat(),
            policy=InventoryAreaPolicy(
                "stores", (InventoryAreaRule("STORES", "AVAILABLE"),)
            ),
            parts=(PartSnapshot(number, "P", "", float(master["ONORDER"])),),
            bom_lines=(),
            inventory=(),
            purchase_supply=supply,
            demands=(),
        )
        position = plan_inventory(snapshot).part(number)
        assert position["open_purchase_supply"] == 10
        (planned,) = position["evidence"]["supply"]
        assert planned["eligible"] and planned["quantity"] == 10
        assert planned["supply_id"] == purchase_identity(po, row["ITEMNO"])
        assert planned["available_date"] == due.isoformat()
        return planned

    before = check(requested)
    (warning,) = before["timing_warnings"]
    assert warning["reason_codes"] == ["purchase_delivery_overdue"]
    amend = change(order, po, "amend_po")
    amend["lines"] = [{**line, "expected_date": revised.isoformat()}]
    answer = post(amend)
    assert answer["po_number"] == po
    after = check(revised)
    assert after["supply_id"] == before["supply_id"]
    assert after["timing_warnings"] == []

    def balances():
        return [
            digest(data / name)
            for name in ("purchase.dbf", "partmast.dbf", "receive.dbf")
        ]

    unchanged = balances()
    assert adapter.verify(amend) == answer
    assert adapter.deliver(amend) == answer
    # Receipt today meets the original date but is more than 99 days early
    # against the revision. The writer must not choose a timing basis.
    receipt = change(amend, po, "receive_po")
    receipt["receipt"] = {
        "line_id": line["line_id"],
        "stock_quantity": "1",
        "receiver_number": None,
        "packing_slip": "DATE-REVIEW",
        "received_date": today,
        "area": "Stores",
    }
    refused = adapter.deliver(receipt)
    assert (
        refused["status"] == "conflict"
        and refused.get("reason") == "unsupported_delivery_basis"
    )
    assert balances() == unchanged
    print(
        "Date-only amendment, buyer report, Planning overdue warning, replay and receipt timing refusal passed"
    )


def check_order_conflicts(data, journal, command, original):
    """Change the proposed approval only. Never alter the source supplier link."""
    from copy import deepcopy

    def balances():
        return [digest(data / name) for name in ("purchase.dbf", "partmast.dbf")]

    def refuse(intent, reason):
        identity = str(uuid4())
        result = command({**intent, "operation_id": identity}, expected="conflict")
        assert result["reason"] == reason
        assert not any(journal.glob(identity + ".*"))

    before = balances()
    stale = deepcopy(original)
    line = stale["lines"][-1]
    line["vendor_part_number"] = None if line["vendor_part_number"] else "00042-aB"
    refuse(stale, "supplier_link_changed")
    del line["vendor_part_number"]
    refuse(stale, "supplier_link_changed")
    refuse({**original, "terms": "2/10 NET 30"}, "unsupported_payment_terms")
    assert before == balances()
    print(
        original["operation"],
        "supplier identity and payment refusals left PO and inventory unchanged",
    )


class Qualification(NamedTuple):
    data: Path
    journal: Path
    target_id: str
    adapter: object
    today: str
    parts: list
    command: Callable
    issue: dict


def checked_target(target):
    if (
        target.parent != LAB
        or len(target.name) != 12
        or any(c not in "0123456789abcdef" for c in target.name)
    ):
        raise ValueError("Qualification needs an isolated purchase rehearsal")
    return local_path(target)


def session(target):
    target = checked_target(target)
    data = target / "PCMRPCompanion/Rehearsals" / PRACTICE
    journal = target / "purchase-writer-journal"
    target_id = (local_path(data / ".purchase-practice", file=True)).read_text(
        encoding="ascii"
    )
    vendor, display, parts = supplier_and_parts(data)
    adapter = enroll(target, target_id)
    today = date.today().isoformat()

    def command(intent, mode="apply", expected="verified", wrong_target=False):
        assert digest(BIN.with_name("vfpoledb.dll")) == PROVIDER_SHA256
        if mode == "apply" and "freight_allocation" in intent:
            mode = "apply_allocated_receipt"
        envelope = {
            "operation_id": intent["operation_id"],
            "mode": mode,
            "target_id": str(uuid4()) if wrong_target else target_id,
            "intent": intent,
        }
        result = subprocess.run(
            [
                str(local_path(BIN, file=True)),
                "--data",
                str(data),
                "--journal",
                str(journal),
            ],
            env={**os.environ, "LOCALAPPDATA": str(target)},
            capture_output=True,
            check=False,
            cwd=BIN.parent,
            input=json.dumps(envelope, allow_nan=False, separators=(",", ":")).encode(
                "ascii"
            ),
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=90,
        )
        if not result.stdout:
            raise RuntimeError(f"Native writer unavailable ({result.returncode})")
        reply = json.loads(result.stdout)
        assert reply["operation_id"] == intent["operation_id"]
        if expected is not None and reply["status"] != expected:
            raise AssertionError(
                (
                    intent["operation"],
                    mode,
                    expected,
                    reply["status"],
                    reply.get("reason"),
                )
            )
        if expected == "verified":
            assert reply.get("po_number") and reply.get("evidence")
        return reply

    issue = {
        "operation": "issue_po",
        "operation_id": str(uuid4()),
        "order_id": "1",
        "revision": "3",
        "previous_operation_id": None,
        "actor_id": "S-1-5-21-1-2-3-1001",
        "po_number": None,
        "supplier_id": vendor,
        "supplier_name": display,
        "currency": "USD",
        "terms": "NET 30",
        "ship_to": "Practice",
        "reference": "Practice",
        "freight": "0.00",
        "related_document": None,
        "notes": "Detached purchasing rehearsal",
        "reason": "Rehearsal",
        "delivery_date": today,
        "lines": [
            {
                "line_id": str(uuid4()),
                "part_number": p["PARTNO"],
                "vendor_part_number": p["VENDPN"],
                "description": p["DESCRIPT"],
                "stock_unit": "EA",
                "stock_quantity": "10",
                "purchase_unit": "EA",
                "purchase_quantity": "10",
                "units_per_purchase": "1",
                "price": "2.45",
                "discount_percent": "0",
                "tax_percent": "0",
                "expected_date": today,
                "request_id": str(i + 1),
                "reply_revision": "1",
            }
            for i, p in enumerate(parts)
        ],
    }
    return Qualification(
        data, journal, target_id, adapter, today, parts, command, issue
    )


def exercise(target):
    from copy import deepcopy

    data, journal, _, adapter, today, parts, command, issue = session(target)
    command(issue, "verify", "unknown")
    command(issue, expected="unavailable", wrong_target=True)
    check_order_conflicts(data, journal, command, issue)
    wrong = deepcopy(issue)
    wrong["lines"][1]["stock_quantity"] = "9"
    command(wrong, expected="conflict")
    missing = deepcopy(issue)
    missing["lines"][1]["part_number"] = "MISSING-QUALIFICATION"
    command(missing, expected="conflict")
    # Two fresh processes looking at the same durable claim must never produce two POs.
    with ThreadPoolExecutor(max_workers=2) as workers:
        outcomes = list(workers.map(lambda _: command(issue, expected=None), range(2)))
    assert all(x["status"] in ("verified", "unknown") for x in outcomes)
    latest = next(x for x in outcomes if x["status"] == "verified")
    po = latest["po_number"]
    check_planning(data, po, {part["PARTNO"]: Decimal(10) for part in parts})
    other = deepcopy(issue)
    other["lines"][0]["price"] = "4.15"
    command(other, "verify", "unknown")
    command(other, "apply", "unknown")
    omitted = deepcopy(issue)
    del omitted["lines"][0]["vendor_part_number"]
    command(omitted, "verify", "unknown")
    command(omitted, "apply", "unknown")
    # Restore the exact pre-confirmation journal to simulate process death after commit.
    # The verify-only command must independently reread the native proof and advance the journal.
    done = local_path(journal / (issue["operation_id"] + ".verified"), file=True)
    pending = done.with_suffix(".pending")
    assert not pending.exists() and done.parent == journal
    done.rename(pending)
    assert command(issue, "verify")["po_number"] == po
    assert done.exists() and not pending.exists()
    assert command(issue)["po_number"] == po
    assert adapter.verify(issue)["po_number"] == po
    assert adapter.deliver(issue)["po_number"] == po
    # Simulate a document mismatching its retained proof after a restore.
    # Only a sandbox proof is altered, never an inventory or purchasing record.
    original_proof = done.read_bytes()
    proof = json.loads(original_proof)
    # The order sequence is shared across vendors and parts. A restore
    # must not allocate a number already retained by the private journal.
    try:
        future = {**proof, "Po": "999999"}
        done.write_text(json.dumps(future), encoding="ascii")
        other_claim = {**issue, "operation_id": str(uuid4()), "order_id": "99"}
        before = [digest(data / name) for name in ("purchase.dbf", "partmast.dbf")]
        rejected = command(other_claim, expected="conflict")
        assert rejected["reason"] == "numbering_changed"
        assert before == [
            digest(data / name) for name in ("purchase.dbf", "partmast.dbf")
        ]
        assert not any(journal.glob(other_claim["operation_id"] + ".*"))
    finally:
        done.write_bytes(original_proof)
    try:
        done.write_text(json.dumps({**proof, "OrderHash": "0" * 64}), encoding="ascii")
        assert adapter.verify(issue)["status"] == "unknown", (
            "restored order must be checked"
        )
    finally:
        done.write_bytes(original_proof)
    # A partial restore can preserve the PO and receiver while rolling back only
    # inventory. Simulate that mismatch in private evidence, never the DBF.
    changed = {**proof["PartHashes"], issue["lines"][0]["part_number"]: "0" * 64}
    try:
        done.write_text(json.dumps({**proof, "PartHashes": changed}), encoding="ascii")
        assert adapter.verify(issue)["status"] == "unknown", "unverified inventory"
        assert adapter.deliver(issue)["status"] == "unknown", "unverified replay"
    finally:
        done.write_bytes(original_proof)
    amendment = {
        **issue,
        "operation": "amend_po",
        "revision": str(int(issue["revision"]) + 1),
        "po_number": po,
        "previous_operation_id": issue["operation_id"],
    }
    check_order_conflicts(data, journal, command, amendment)
    # Changing a historical conversion must block both an amended and a removed line.
    for keep in (True, False):
        proposed = deepcopy(amendment)
        proposed["operation_id"] = str(uuid4())
        if not keep:
            proposed["lines"].pop()
        units = {**proof["Units"], issue["lines"][-1]["line_id"]: "invalidated"}
        try:
            done.write_text(json.dumps({**proof, "Units": units}), encoding="ascii")
            assert (
                command(proposed, expected="conflict")["reason"]
                == "previous_unit_changed"
            )
        finally:
            done.write_bytes(original_proof)
    assert command(issue, "verify")["po_number"] == po
    assert len([r for r in rows(data, "purchase", "PONO") if r["PONO"] == po]) == 2
    print(
        "Concurrent issue, negative cases, lost reply, read-only recovery and replay passed"
    )

    prior = issue
    part = parts[0]
    original = {
        key: quantity(part, key) for key in ("ONHAND", "ONORDER", "AREA7QTY", "COST")
    }

    def check(on_order, stores, held, received, total, complete, rejected=0):
        master = next(
            r
            for r in rows(
                data, "partmast", "PARTNO ONHAND ONORDER AREA7QTY LASTPOCOST COST"
            )
            if r["PARTNO"] == part["PARTNO"]
        )
        assert quantity(master, "ONHAND") == original["ONHAND"] + stores
        assert quantity(master, "ONORDER") == original["ONORDER"] + on_order
        assert quantity(master, "AREA7QTY") == original["AREA7QTY"] + held
        assert quantity(master, "LASTPOCOST") == Decimal("2.45")
        line = next(
            r
            for r in rows(
                data, "purchase", "PONO PARTNO ITEMNO QTYREC ONORDER COMPLETE REJQTY"
            )
            if r["PONO"] == po and r["PARTNO"] == part["PARTNO"]
        )
        assert Decimal(line["QTYREC"]) == received and Decimal(line["ONORDER"]) == total
        assert Decimal(line["REJQTY"]) == rejected
        assert line["COMPLETE"] == ("Y" if complete else "N")
        receivers = [
            r
            for r in rows(
                data,
                "receive",
                "PONO ITEMNO QTYREC INTOAREA HOLD POSTED PAYDATE FREIGHT PACKLIST",
            )
            if r["PONO"] == po and r["ITEMNO"] == line["ITEMNO"]
        ]
        assert sum(quantity(r, "QTYREC") for r in receivers) == stores + held
        assert all(
            r["PAYDATE"] == (date.today() + timedelta(days=30)).strftime("%m/%d/%Y")
            for r in receivers
        )
        assert all(not r["POSTED"] and r["HOLD"] != "T" for r in receivers)
        for entry in receivers:
            expected_fee = (
                Decimal("3.50")
                if entry["PACKLIST"] == "B" and quantity(entry, "QTYREC") > 0
                else 0
            )
            assert quantity(entry, "FREIGHT") == expected_fee
        assert (
            sum(-quantity(r, "QTYREC") for r in receivers if quantity(r, "QTYREC") < 0)
            == rejected
        )
        if received > 0:
            stock = next(
                r
                for r in rows(
                    data,
                    "partmast",
                    "PARTNO ONHAND " + " ".join(f"AREA{i}QTY" for i in range(2, 21)),
                )
                if r["PARTNO"] == part["PARTNO"]
            )
            all_units = sum(quantity(stock, key) for key in stock if key != "PARTNO")
            # Recompute independently in event order. pc/MRP stores six places after each event.
            prior_units = all_units - stores - held

            def average(old_n, old_cost, change):
                return (
                    (old_n * old_cost + Decimal("2.45") * change) / (old_n + change)
                ).quantize(Decimal(".000001"), rounding=ROUND_HALF_UP)

            cost = average(prior_units, original["COST"], 3)
            if received > 3:
                cost = average(prior_units + 3, cost, received - 3)
            if rejected:
                cost = average(prior_units + received, cost, -rejected)
            assert cost == quantity(master, "COST")

    def send(operation, amount=None, area=None, receiver=None, slip="A"):
        nonlocal prior
        intent = {
            **deepcopy(issue),
            "po_number": po,
            "operation": operation,
            "operation_id": str(uuid4()),
            "revision": str(int(prior["revision"]) + 1),
            "previous_operation_id": prior["operation_id"],
        }
        if amount is not None:
            intent["receipt"] = {
                "line_id": issue["lines"][0]["line_id"],
                "stock_quantity": str(amount),
                "packing_slip": slip,
                "received_date": today,
                "area": area,
                "receiver_number": receiver,
            }
        if operation == "receive_po":
            intent["freight_allocation"] = {"assigned": "0.00", "charge": "0.00"}
            if area == "Hold":
                intent["freight_allocation"].update(charge="3.50", extra="3.50")
                intent["reason"] = "Authorized expedited delivery to inspection"
        answer = adapter.deliver(intent)
        if answer["status"] != "verified":
            # Reconcile read-only. Never post a second receipt for diagnostics.
            probe = command(intent, mode="verify", expected=None)
            raise AssertionError(
                (operation, answer["status"], probe["status"], probe.get("reason"))
            )
        assert answer == adapter.verify(intent)
        if operation == "receive_po":
            assert answer == adapter.deliver(intent)
        if receiver:
            assert answer["receiver_number"] == receiver
        if operation == "reject_receipt":
            debit = answer["evidence"]["debit_number"]
            assert debit != receiver and debit.isdigit()
            document = next(
                r
                for r in rows(data, "receive", "RECEIVENO QTYREC PONO INTOAREA")
                if r["RECEIVENO"] == debit
            )
            assert (
                document["PONO"] == po
                and quantity(document, "QTYREC") == -amount
                and document["INTOAREA"] == "QC HOLD"
            )
        if operation == "accept_receipt":
            movement = answer["evidence"]["transfer_number"]
            tx = next(
                r
                for r in rows(
                    data, "stocktra", "STKTRANO PARTNO RECEIVENO ACTION RETURNQTY"
                )
                if r["STKTRANO"] == movement
            )
            assert tx["RECEIVENO"] == receiver and tx["PARTNO"] == part["PARTNO"]
            assert tx["ACTION"] == "RECFB" and quantity(tx, "RETURNQTY") == amount
        prior = intent
        return answer.get("receiver_number")

    check(10, 0, 0, 0, 10, False)
    issue["lines"][0].update(stock_quantity="12", purchase_quantity="12")
    send("amend_po")
    # A stale reviewer cannot supersede the later amendment.
    command(
        {**prior, "operation_id": str(uuid4()), "revision": "5"}, expected="conflict"
    )
    check(12, 0, 0, 0, 12, False)
    stores = send("receive_po", 3, "Stores")
    first_delivery = prior
    check(9, 3, 0, 3, 12, False)
    hold = send("receive_po", 5, "Hold", slip="B")
    check(4, 3, 5, 8, 12, False)
    check_planning(
        data, po, {part["PARTNO"]: Decimal(4), parts[1]["PARTNO"]: Decimal(10)}
    )
    send("correct_receipt", 1, "Hold", hold, "B")
    check(5, 3, 4, 7, 12, False)
    send("accept_receipt", 2, "Stores", hold, "B")
    check(5, 5, 2, 7, 12, False)
    send("reject_receipt", 2, "Return", hold, "B")
    check(5, 5, 0, 7, 12, False, 2)
    send("cancel_po")
    check(0, 5, 0, 7, 12, True, 2)
    original_hashes = {member: digest(data / member) for member in MEMBERS}
    assert adapter.read_freight(first_delivery) == {stores: "0.00", hold: "3.50"}
    assert original_hashes == {member: digest(data / member) for member in MEMBERS}
    check_planning(data, po, {})
    purchase_pack_case(data, adapter, issue, today, command)
    overlapping_inspections(data, adapter, issue, today, command, journal)
    date_only_amendment(data, adapter, issue, today)
    freight_across_lines(data, issue, today, command)
    print(
        "Amendment, direct receipt, hold, correction, partial acceptance, rejection and cancellation passed"
    )


def qualify_isolated(scenario, existing=None):
    if not __debug__:
        raise RuntimeError("Qualification requires assertions")
    if not BIN.exists():
        raise RuntimeError("Build the practice purchase writer before testing")
    target = stage() if existing is None else checked_target(LAB / existing)
    try:
        scenario(target)
    finally:
        baseline = local_path(target / "baseline.json", file=True)
        assert json.loads(baseline.read_text(encoding="ascii")) == {
            m: digest(SOURCE / m) for m in MEMBERS
        }
        print("Original practice files unchanged", len(MEMBERS), flush=True)


if __name__ == "__main__":
    qualify_isolated(exercise, sys.argv[1] if len(sys.argv) > 1 else None)

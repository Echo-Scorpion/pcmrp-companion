"""Recount receipts must have independent, unambiguous per-line evidence."""

from copy import deepcopy
from decimal import Decimal
from itertools import permutations, product
from types import SimpleNamespace

from book_builder.service.count_position import count_position, receipt_changes


def line(item="0001", received="0"):
    return {
        "po_number": "000516",
        "item_number": item,
        "unit": "EA",
        "ordered": "8",
        "received": received,
        "supplier_id": "V1",
        "order_date": "2026-12-01",
    }


def position(*lines):
    return {"history_complete": True, "receipts": list(lines)}


def test_duplicated_line_on_either_side_never_explains_a_count_discrepancy():
    # A retained opening record can predate today's capture reader.
    for side, different in product(("opening", "current"), (False, True)):
        opening = [line(), line("0002")]
        current = [line(received="3"), line("0002", "1")]
        target = opening if side == "opening" else current
        extra = {**target[0], "supplier_id": "V2"} if different else target[0].copy()
        for order in permutations([*target, extra]):
            snapshots = (
                (position(*order), position(*current)) if side == "opening" else (position(*opening), position(*order))
            )
            before = deepcopy(snapshots)
            changes, complete = receipt_changes(*snapshots)
            assert not complete
            assert [(row["item_number"], row["change"]) for row in changes] == [("0002", "1")]
            assert before == snapshots


def test_capture_omits_po_lines_reused_by_other_parts_and_discloses_the_history_limit():
    """Integration-only synthetic SQLite projection. No source tables are read from disk."""
    import sqlite3
    from contextlib import closing

    capture = SimpleNamespace(part_records={"CLIP": {"ONHAND": -2, "AREA7QTY": 3}})
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.row_factory = sqlite3.Row
        assert count_position(connection, capture, "CLIP")["history_complete"] is False
        connection.execute(
            "CREATE TABLE source_purchase_history (po_number TEXT,item_number TEXT,part_number TEXT,unit TEXT,"
            "ordered TEXT,received TEXT,supplier_id TEXT,order_date TEXT)"
        )

        def add(part, item):
            connection.execute(
                "INSERT INTO source_purchase_history VALUES ('000516',?,?,'EA','8','2','V1','2026-12-01')",
                (item, part),
            )

        add("CLIP", "0001")
        add("CLIP", "0002")
        assert count_position(connection, capture, "CLIP")["history_complete"]
        for part in ("OTHER", None, "CLIP"):
            add(part, "0001")
            current = count_position(connection, capture, "CLIP")
            assert current["areas"] == {"STORES": "-2", "AREA7": "3"}
            assert current["receipts"] == [line("0002", "2")]
            assert not current["history_complete"]
            connection.execute("DELETE FROM source_purchase_history WHERE rowid>2")
        for number in range(3, 501):
            add("CLIP", str(number).zfill(4))
        assert count_position(connection, capture, "CLIP")["history_complete"]
        add("CLIP", "0501")
        over = count_position(connection, capture, "CLIP")
        assert not over["history_complete"] and not over["receipts"]


def test_each_source_slot_survives_missing_neighbors_and_signed_balances():
    # Missing history is a legitimate captured view. No database or file is opened.
    empty = SimpleNamespace(execute=lambda *_: SimpleNamespace(fetchone=lambda: None))
    slots = [("STORES", "ONHAND"), *((f"AREA{i}", f"AREA{i}QTY") for i in range(2, 21))]
    for (slot, field), amount in product(slots, ("-0.000001", "-0.0", "3.5", None)):
        source = {"AREA1QTY": 91, "AREA21QTY": 92, "ONORDER": 93, field: amount}
        capture = SimpleNamespace(part_records={"CLIP": source})
        result = count_position(empty, capture, "CLIP")
        assert result["areas"] == ({} if amount is None else {slot: "0" if amount == "-0.0" else amount})
        assert not result["history_complete"] and result["receipts"] == []


def test_receipt_differences_reverse_sign_and_require_each_stable_identity_field():
    for prior, latest in product(("0", "0.000001", "1.500000", "8"), repeat=2):
        opening = position(line(received=prior))
        current = position(line(received=latest))
        positive, complete = receipt_changes(opening, current)
        negative, reverse_complete = receipt_changes(current, opening)
        assert complete and reverse_complete
        if prior == latest:
            assert not positive and not negative
        else:
            assert len(positive) == len(negative) == 1
            assert Decimal(positive[0]["change"]) + Decimal(negative[0]["change"]) == 0
            assert Decimal(prior) + Decimal(positive[0]["change"]) == Decimal(latest)
        for field in ("ordered", "po_number", "item_number", "order_date", "unit", "supplier_id"):
            changed = deepcopy(current)
            changed["receipts"][0][field] += "1"
            assert receipt_changes(opening, changed) == ([], False)
    for length in (19, 20, 21):
        opening = position(*(line(str(n)) for n in range(length)))
        current = position(*(line(str(n), "2") for n in reversed(range(length))))
        changes, complete = receipt_changes(opening, current)
        assert len(changes) == min(length, 20)
        assert complete is (length <= 20)
        assert [item["item_number"] for item in changes] == [str(i) for i in reversed(range(length))][:20]

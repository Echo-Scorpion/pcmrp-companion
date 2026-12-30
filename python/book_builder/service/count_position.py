"""Read-only area and PO facts from a single enrolled Inventory view."""

from collections import Counter
from decimal import Decimal

from book_builder.production_catalog import PartNotFound

# A bounded comparison must disclose gaps instead of implying a complete movement history.
MAX_LINES = 500


def decimal_text(value):
    value = Decimal(str(value))
    if not value.is_finite():
        raise ValueError("Invalid stock quantity")
    return format(value.normalize(), "f") if value else "0"


def _unique_lines(lines, ambiguous=()):
    keys = Counter((row.get("po_number"), row.get("item_number")) for row in lines)
    return {
        key: row
        for row in lines
        if all(key := (row.get("po_number"), row.get("item_number")))
        and keys[key] == 1
        and key not in ambiguous
        and row.get("unit")
        and row.get("received") is not None
        and row.get("ordered") is not None
    }


def count_position(connection, capture, number):
    part = capture.part_records.get(number)
    if part is None:
        raise PartNotFound("Inventory part unavailable")
    fields = {"STORES": "ONHAND", **{f"AREA{i}": f"AREA{i}QTY" for i in range(2, 21)}}
    position = {
        "areas": {slot: decimal_text(part[key]) for slot, key in fields.items() if part.get(key) is not None},
        "history_complete": False,
        "receipts": [],
    }
    if not connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_purchase_history'"
    ).fetchone():
        return position
    rows = connection.execute(
        "SELECT po_number,item_number,unit,ordered,received,supplier_id,order_date FROM source_purchase_history "
        "WHERE part_number=? ORDER BY rowid DESC LIMIT ?",
        (number, MAX_LINES + 1),
    ).fetchall()
    if len(rows) > MAX_LINES:
        return position
    # PO and item identify the line across the capture. Look only for
    # collisions with these keys, without returning another part's details.
    ambiguous = set()
    if rows:
        ambiguous = {
            (row["po_number"], row["item_number"])
            for row in connection.execute(
                "SELECT DISTINCT po_number,item_number FROM source_purchase_history WHERE part_number IS NOT ? "
                "AND (po_number,item_number) IN ("
                "SELECT po_number,item_number FROM source_purchase_history WHERE part_number=?)",
                (number, number),
            )
        }
    candidates = [{name: value for name, value in dict(row).items() if value is not None} for row in rows]
    position["receipts"] = list(_unique_lines(candidates, ambiguous).values())
    position["history_complete"] = len(position["receipts"]) == len(rows)
    return position


def receipt_changes(opening, current):
    """Compare recorded PO quantities only. A receipt is not proof of the cause of an area change."""
    prior = _unique_lines(opening["receipts"])
    latest = _unique_lines(current["receipts"])
    changes = []
    complete = (
        opening["history_complete"]
        and current["history_complete"]
        and len(prior) == len(opening["receipts"])
        and len(latest) == len(current["receipts"])
    )
    for key, line in latest.items():
        earlier = prior.pop(key, None)
        if earlier is None or any(
            earlier.get(field) != line.get(field) for field in ("ordered", "unit", "supplier_id", "order_date")
        ):
            complete = False
            continue
        delta = Decimal(line["received"]) - Decimal(earlier["received"])
        if delta:
            changes.append(
                {
                    "po_number": line["po_number"],
                    "item_number": line["item_number"],
                    "unit": line["unit"],
                    "change": decimal_text(delta),
                }
            )
    return changes[:20], complete and not prior and len(changes) <= 20

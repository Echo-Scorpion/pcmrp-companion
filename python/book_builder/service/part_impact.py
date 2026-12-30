"""Read sealed quantities in their original units. These decisions never scale a posting."""

from decimal import Decimal, InvalidOperation

from pcmrp.purchase_sizing import PartOrderTerms

from .bom_editor import _digest


def _number(value):
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except InvalidOperation:
        return None


def _difference(ordered, received):
    left, right = _number(ordered), _number(received)
    return left - right if left is not None and right is not None else None


def _text(value):
    return format(value.normalize(), "f") if value is not None else None


def _row(kind, key, label, value, unit, gap="", stock=None):
    quantity = _number(value)
    if quantity is None:
        gap = "Missing quantity. Refresh the source balance or line."
    elif not unit.strip():
        gap = "Missing unit. Check the source record."
    return dict(
        id=_digest([kind, key]),
        kind=kind,
        label=label,
        quantity=_text(quantity),
        unit=unit,
        unresolved=gap,
        stock_quantity=_text(stock),
    )


def _balances(db, tables, number, unit):
    columns = {r[1] for r in db.execute("PRAGMA table_info(partmast)")}
    labels = {
        "onhand": "Stores on hand",
        "area2qty": "Paint",
        **{f"area{i}qty": f"Area {i}" for i in range(3, 21)},
        "onorder": "On order (master total)",
    }
    fields = [key for key in labels if key in columns]
    row = (
        db.execute("SELECT " + ",".join(fields) + " FROM partmast WHERE upper(trim(partno))=?", (number,)).fetchone()
        if fields
        else None
    )
    missing = (
        "source_missing_onhand" in tables
        and db.execute("SELECT 1 FROM source_missing_onhand WHERE part_number=?", (number,)).fetchone()
    )
    if not row or missing or "onhand" not in fields:
        yield _row("balance", "onhand", labels["onhand"], None, unit)
    if row:
        for key, value in zip(fields, row, strict=True):
            if key == "onhand" and missing:
                continue
            # Older captures replaced absent ONHAND values with zero. Only a
            # fresh source can establish whether a zero was actually recorded.
            if key == "onhand" and "source_missing_onhand" not in tables and _number(value) == 0:
                yield _row("balance", key, labels[key], None, unit)
                continue
            if _number(value) != 0:
                yield _row("balance", key, labels[key], value, unit)


def _supply(db, tables, number, unit, documents, purchasing):
    if "source_purchase_history" not in tables:
        # A compact plan has stock quantities only. Never infer original order units from them.
        if "source_purchase_supply" not in tables:
            yield _row("supply", "absent", "Open supply unavailable", None, unit)
            return
        for i, (key, ordered, received) in enumerate(
            db.execute(
                "SELECT supply_id,quantity_ordered,quantity_received FROM source_purchase_supply WHERE part_number=? ORDER BY supply_id",
                (number,),
            ),
            1,
        ):
            yield _row(
                "supply",
                key,
                f"Supply line {i} · stock only",
                _difference(ordered, received),
                unit,
                "Original purchase quantity and unit unavailable. Refresh the order history.",
            )
        return
    terms = PartOrderTerms.read_page(db, [number]).get(number)
    ratio = _number(terms.ratio) if terms else None
    records = db.execute(
        """SELECT po_number,item_number,unit,stock_unit,ordered,received,stock_open,due_date
             FROM source_purchase_history WHERE part_number=? AND status IN ('partial','open')
             ORDER BY po_number,item_number""",
        (number,),
    )
    for i, (po, item, original, stock, ordered, received, opened, due) in enumerate(records, 1):
        label = f"Supply line {i}" + (f" · due {due}" if due else "")
        remaining = _difference(ordered, received)
        gap = ""
        if (
            not terms
            or terms.unit_conflict
            or not unit
            or not stock
            or stock.upper() != unit.upper()
            or not original
            or original.upper() != terms.purchase_unit
            or terms.stock_unit != unit.upper()
            or not ratio
            or ratio < 0
            or remaining is None
            or remaining * ratio != _number(opened)
        ):
            gap = "Stock unit or purchase factor unavailable or inconsistent. Check the source terms."
        row = _row(
            "supply",
            [po, item, ordered, received, stock, _text(ratio)],
            label,
            remaining,
            original or "",
            gap,
            _number(opened),
        )
        if purchasing:
            documents[row["id"]] = f"PO {po} · item {item}"
        yield row


def _demand(db, number, unit):
    for i, (doc, ordered, filled, due) in enumerate(
        db.execute(
            """SELECT sono,qtyord,qtyfill,datereq FROM sales WHERE upper(trim(partno))=?
             AND coalesce(upper(complete),'')<>'Y' AND (qtyord IS NULL OR qtyfill IS NULL OR qtyord>qtyfill)
             ORDER BY sono,id""",
            (number,),
        ),
        1,
    ):
        label = f"Sales line {i} · {doc}" + (f" · required {due}" if due else "")
        yield _row("demand", [i, doc, ordered, filled], label, _difference(ordered, filled), unit)


def _usage_label(parent, revision, position, item, reference, start, end):
    values = [parent, revision, f"position {position}", f"item {item}" if item else "", reference]
    if start:
        values.append(f"from {start}")
    if end:
        values.append(f"to {end}")
    return " · ".join(v for v in values if v)


def _usages(reader, db, number, unit, drafts):
    # Include all effectivity windows. A Preliminary and the live use can disagree.
    ordering = "CAST(itemno AS INTEGER)" if reader.numeric_items else "itemno"
    sources = db.execute(
        f"""WITH positions AS (
             SELECT bomno,itemno,refdesmemo,effdte,effenddte,qtyper,partno,
                    row_number() OVER (PARTITION BY upper(trim(bomno)) ORDER BY {ordering},rowid) AS pos
               FROM bom WHERE bomno IN (SELECT bomno FROM bom WHERE upper(trim(partno))=?)
           )
           SELECT bomno,itemno,refdesmemo,effdte,effenddte,qtyper,pos FROM positions
           WHERE upper(trim(partno))=? ORDER BY upper(trim(bomno)),pos""",
        (number, number),
    )
    for parent, item, ref, start, end, qty, position in sources:
        parent = parent.strip().upper()
        master = reader.parts.get(parent)
        series = (master or {}).get("REV_LEVEL") or ""
        label = _usage_label(parent, series, position, item, ref, start, end)
        gap = "" if master else "Unknown parent. Review the source BOM."
        yield _row("parent", [parent, series, position, item], label, qty, unit, gap)
    for parent, draft in sorted(drafts.items()):
        for position, line in enumerate(draft["lines"], 1):
            if line["part_number"] != number:
                continue
            revision = draft["revision"]
            label = _usage_label(
                parent,
                f"Preliminary {revision}",
                position,
                line.get("item_number"),
                line.get("reference"),
                line.get("effective_from"),
                line.get("effective_to"),
            )
            original = line.get("unit", unit)
            gap = (
                ""
                if original and original.upper() == unit.upper()
                else "Saved unit differs from stock. Reconcile the Preliminary."
            )
            yield _row(
                "draft",
                [parent, draft["source_revision"], revision, line["line_id"]],
                label,
                line["quantity"],
                original or "",
                gap,
            )


def affected_quantities(reader, number, unit, drafts, *, purchasing):
    db = reader._reader.snapshot.conn
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    documents = {}
    return [
        *_balances(db, tables, number, unit),
        *_supply(db, tables, number, unit, documents, purchasing),
        *_demand(db, number, unit),
        *_usages(reader, db, number, unit, drafts),
    ], documents

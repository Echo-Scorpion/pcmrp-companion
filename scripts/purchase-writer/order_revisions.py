"""Read-only comparison of a partially delivered pack order and its revisions.

Accept the same closed table images as receipt_qualification.compare. Never
open a path, read a memo, call the writer or use its calculation as evidence.
"""

from collections.abc import Iterable, Sequence
from datetime import date
from decimal import Context, Decimal, Inexact, localcontext
from hashlib import sha256
from itertools import islice
from typing import NamedTuple

import receipt_qualification as rq
from receipt_tables import TABLES, QualificationError, _layout, check_readonly, require


class Change(NamedTuple):
    promised: date
    ordered: Decimal  # purchase units, including what has already arrived
    close: bool = False


_FIELDS = {
    "PURCHASE": {
        "DLRYDATE": b"C",
        "ORDATEREQ": b"D",
        "ORSHIPDATE": b"D",
        "COST": b"N",
        "ACCOUNTNO": b"C",
        "NOTES": b"M",
        "COMMENT": b"M",
    },
    "PARTMAST": {"AVAIL": b"N", "COST": b"N", "LASTPOCOST": b"N"},
}
_EDITABLE = {
    "PURCHASE": {"DLRYDATE", "ONORDER", "COMPLETE", "NOTES", "COMMENT"},
    "PARTMAST": {"AVAIL", "ONORDER"},
}


def _row(table, data, field, value):
    """Return only the counters/dates under test and a seal of everything else."""
    layout = _layout(data, table, extra=_FIELDS[table])
    key = layout.fields[field]
    match = value.encode("cp1252").upper()
    found = None
    for pos in range(layout.header, layout.header + layout.count * layout.width, layout.width):
        if bytes(data[pos + key.start : pos + key.stop]).strip().upper() == match:
            require(data[pos] == 32 and found is None, "ambiguous_revision")
            found = pos
    require(found is not None, "missing_revision")
    # The table's last-write day and the two PO memo pointers can change.
    # Seal all other bytes including other records, deletion flags, the
    # original dates, supplier, pricing, costs, stock areas and received qty.
    seal = sha256(data[:1])
    cursor = 4
    values = {}
    for column, span in layout.fields.items():
        if column not in _EDITABLE[table]:
            continue
        start = found + span.start
        seal.update(data[cursor:start])
        cursor = found + span.stop
        if column not in {"COMMENT", "NOTES"}:
            values[column] = bytes(data[start:cursor]).decode("ascii").strip()
    seal.update(data[cursor:])
    if table == "PURCHASE":
        for column in ("ORDATEREQ", "ORSHIPDATE"):
            span = layout.fields[column]
            values[column] = bytes(data[found + span.start : found + span.stop]).decode("ascii")
    return values, seal.digest()


def _position(cut, line, change, requested):
    require(set(cut.tables) == TABLES, "table_set")
    for image in cut.tables.values():
        check_readonly(image)
    with memoryview(cut.tables["PURCHASE"]) as po, memoryview(cut.tables["PARTMAST"]) as part:
        order, p = _row("PURCHASE", po, "PONO", line.po_number)
        master, m = _row("PARTMAST", part, "PARTNO", line.part_number)
    require(
        rq._day(order["DLRYDATE"]) == change.promised
        and order["ORDATEREQ"] == order["ORSHIPDATE"] == requested.strftime("%Y%m%d")
        and rq._number(order["ONORDER"]) == change.ordered
        and order["COMPLETE"] == ("Y" if change.close else "N"),
        "wrong_revision",
    )
    return rq._number(master["ONORDER"]), rq._number(master["AVAIL"]), (p, m)


def _compare(line, delivery, requested, edits, cuts):
    """One unchanged receiver, one outstanding line and no intervening transaction or MRP run."""
    require(type(requested) is date and edits, "missing_revision")
    require(delivery.operation == "receive_po" and delivery.area == "Stores", "stores_required")
    basis = Change(requested, line.ordered)
    previous = []

    def first_delivery():
        for cut in islice(cuts, 2):
            stock, available, protected = _position(cut, line, basis, requested)
            previous.append((stock, available, protected))
            yield cut
            if len(previous) == 2:
                for name in ("RECEIVE", "STOCKTRA"):
                    receipts[name] = sha256(cut.tables[name]).digest()

    receipts = {}
    delivered = rq.compare(line, [delivery], first_delivery())
    partial, available, protected = previous[1]
    require(delivered.on_order > 0 and available == previous[0][1], "unexpected_receipt")
    outstanding = []
    for change, cut in zip(edits, cuts, strict=True):
        require(
            isinstance(change, Change)
            and type(change.promised) is date
            and type(change.close) is bool
            and not basis.close
            and change != basis,
            "invalid_revision",
        )
        rq._amount(change.ordered)
        # The native line must represent the entire revised stock quantity. A delivery
        # can bring the outstanding balance below the limit while this still fails.
        revised = change.ordered * line.units_per_purchase
        rq._amount(revised)
        open_units = revised - delivery.stock_quantity
        rq._amount(open_units)
        if change.close:
            require(change == basis._replace(close=True), "close_changed_order")
            open_units = Decimal(0)
        on_order, current, seal = _position(cut, line, change, requested)
        require(seal == protected, "protected_fields_changed")
        for name, digest in receipts.items():
            require(sha256(cut.tables[name]).digest() == digest, "receipt_history_changed")
        delta = open_units - delivered.on_order
        require(on_order == partial + delta and current == available + delta, "unreconciled_supply")
        outstanding.append(open_units)
        basis = change
    return tuple(outstanding)


def check_revisions(
    line: rq.Line,
    delivery: rq.Event,
    requested: date,
    changes: Sequence[Change],
    captures: Iterable[rq.Capture],
) -> tuple[Decimal, ...]:
    """Return outstanding stock units for the selected PO after each verified change."""
    try:
        with localcontext(Context(prec=48)) as context:
            context.traps[Inexact] = True
            edits = tuple(changes)
            return _compare(line, delivery, requested, edits, rq.checked_captures(captures, len(edits) + 2))
    except QualificationError:
        raise
    except (ArithmeticError, AttributeError, BufferError, LookupError, TypeError, ValueError):
        raise QualificationError("invalid_or_incomplete_evidence") from None

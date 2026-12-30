"""Narrow reads from an already verified generation. Supply and the live plan are never mutated."""

from collections import defaultdict
from decimal import Decimal
from itertools import batched

from pcmrp.models import bom_path_segments
from pcmrp.purchase_sizing import PartOrderTerms

from .picking_domain import Item, PickConflict, pick_arithmetic, text
from .picking_values import PickComponent, PickJob


def _items(reader, numbers):
    db = reader.snapshot.conn
    items = {}
    for batch in batched(numbers, 400, strict=False):
        terms = PartOrderTerms.read_page(db, list(batch))
        marks = ",".join("?" for _ in batch)
        for row in db.execute(
            f"SELECT partno, descript, uom, locate, onhand, area2qty FROM partmast WHERE UPPER(partno) IN ({marks})",
            batch,
        ):
            key = row["partno"].strip().upper()
            if key in items:
                raise PickConflict("pick_unit")
            # UNIT is the inventory unit. A purchase pack or PO conversion never determines a pick.
            unit = terms[key].stock_unit if key in terms else row["uom"]
            items[key] = Item(
                description=(row["descript"] or "").strip(),
                unit=(unit or "").strip().upper(),
                bin=(row["locate"] or "").strip(),
                stores=Decimal(str(row["onhand"] or 0)),
                paint=Decimal(str(row["area2qty"] or 0)),
            )
    return items


def stock_items(reader, jobs):
    numbers = {j.part_number for j in jobs} | {c.part_number for j in jobs for c in j.components}
    return _items(reader, numbers)


@pick_arithmetic()
def _requirements(lines, quantity):
    # Net signed corrections within this one Work Order. Keep each surviving
    # positive occurrence's exact identity, even for duplicate item numbers.
    segments = bom_path_segments((row["ITEMNO"], row["PARTNO"]) for row in lines)
    credit = defaultdict(Decimal)
    positive = []
    for segment, row in zip(segments, lines, strict=True):
        number = row["PARTNO"].strip().upper()
        required = Decimal(str(row["QTYPER"] or 0)) * quantity
        if required < 0:
            credit[number] -= required
        elif required:
            positive.append((segment, number, required))
    # Finish the signed calculation before leaving the local decimal context.
    requirements = []
    for segment, number, required in positive:
        offset = min(credit[number], required)
        credit[number] -= offset
        if required > offset:
            requirements.append((segment, number, text(required - offset)))
    return requirements


def manual_jobs(reader, tickets, business_date):
    """Paper Work Orders supply a reference and quantity, never a release or issue authority."""
    roots = [ticket.part_number for ticket in tickets]
    masters = reader.get_parts_batch(roots)
    children = reader.get_bom_components_batch(roots, business_date.isoformat())
    stock = _items(reader, {row["PARTNO"].strip().upper() for lines in children.values() for row in lines})
    jobs = []
    for ticket in tickets:
        root = masters.get(ticket.part_number)
        if not root:
            raise PickConflict("pick_missing")
        components = tuple(
            PickComponent(
                line_id=segment,
                part_number=number,
                quantity=required,
                unit=stock[number].unit if number in stock else "",
            )
            for segment, number, required in _requirements(children.get(ticket.part_number, []), ticket.quantity)
        )
        jobs.append(
            PickJob(
                job_id=ticket.work_order,
                part_number=ticket.part_number,
                revision=root.get("REV_LEVEL"),
                quantity=str(ticket.quantity),
                required_on=None,
                released_at=None,
                completed_at=None,
                components=components,
            )
        )
    return jobs

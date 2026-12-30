"""Project only effective issues, returns and scrap for a verified release in its recorded stock units."""

import json
from collections import Counter, defaultdict
from datetime import UTC
from decimal import Decimal

from .work_order_evidence import MaterialEvidence, MaterialEvidenceLine, MaterialMovement

_HISTORY = """
SELECT revision,recorded_at,movement FROM companion_service.pick_journal
WHERE job_id=%s ORDER BY revision LIMIT 12001
"""
_ORIGIN = {
    "stage": ("gather",),
    "put_back": ("gather", "stage"),
    "issue": ("stage",),
    "return": ("issue",),
    "scrap": ("issue",),
}


def _stock_identity(move):
    return move.line_id, move.part_number, move.unit, move.area, move.bin, move.lot, move.serial


def _active(db, job, digest, released_at, now):
    from .picking_values import PickMovement

    history = db.execute(_HISTORY, (job.job_id,)).fetchall()
    if len(history) > 12000:
        raise ValueError("Incomplete job journal")
    active = {}
    previous = 0
    for entry in history:
        revision = entry["revision"]
        at = entry["recorded_at"]
        move = PickMovement.model_validate_json(json.dumps(entry["movement"]))
        if (
            move.job_id != job.job_id
            or move.job_digest != digest
            or revision <= previous
            or not released_at <= at <= now
        ):
            raise ValueError("Movement does not belong to the release")
        previous = revision
        if move.action != "reverse":
            active[str(revision)] = (move, at)
            continue
        # Picking can reverse only the newest active movement on this job.
        if not active or next(reversed(active)) != move.reference:
            raise ValueError("Unknown or out-of-order reversal")
        original, posted = active.pop(move.reference)
        if (
            posted > at
            or _stock_identity(move) != _stock_identity(original)
            or move.quantity != original.quantity
            or Decimal(move.stock_change) != -Decimal(original.stock_change)
        ):
            raise ValueError("Reversal differs from its original")
    return active


def _consume(open_amounts, reference, amount):
    if amount <= 0 or amount > open_amounts[reference]:
        raise ValueError("Unverified material reference or quantity")
    open_amounts[reference] -= amount


def _movements(job, active):
    lines = {line.line_id: line for line in job.components}
    selected = defaultdict(list)
    open_amounts = {}
    for revision, (move, at) in active.items():
        if move.action in ("charge", "output", "final"):
            if (
                move.line_id is not None
                or move.part_number != job.part_number
                or move.unit != job.released_unit
                or move.reference is not None
            ):
                raise ValueError("Output does not belong to this assembly")
            # Consumed issues still cover requirements, but cannot be returned a second time.
            for use in move.uses:
                original, posted = active[use.reference]
                if original.action == "charge" and Decimal(use.quantity) == 0:
                    continue
                if original.action != "issue" or posted > at:
                    raise ValueError("Invalid output consumption")
                _consume(open_amounts, use.reference, Decimal(use.quantity))
            continue
        line = lines[move.line_id]
        amount = Decimal(move.quantity)
        stock_effect = amount if move.action in ("put_back", "return") else -amount if move.action == "gather" else 0
        if (
            move.part_number != line.part_number
            or move.unit != line.unit
            or not move.area
            or amount <= 0
            or Decimal(move.stock_change) != stock_effect
        ):
            raise ValueError("Movement occurrence or unit differs from the release")
        if move.action == "gather":
            if move.reference is not None:
                raise ValueError("Unexpected gather reference")
        else:
            original, posted = active[move.reference]
            if (
                original.action not in _ORIGIN[move.action]
                or _stock_identity(move) != _stock_identity(original)
                or posted > at
            ):
                raise ValueError("Movement chain does not identify this occurrence")
            _consume(open_amounts, move.reference, amount)
        if move.action in ("gather", "stage", "issue"):
            open_amounts[revision] = amount
        if move.action in ("issue", "return", "scrap"):
            selected[move.line_id].append(
                MaterialMovement(
                    movement_id="#" + revision,
                    original_issue_id=None if move.action == "issue" else "#" + move.reference,
                    kind=move.action,
                    quantity=move.quantity,
                    posted_at=at,
                )
            )
    return selected


def _lines(source, root, moves):
    # The PDF retains item numbers but has no engineering occurrence ID. Do not match by position
    # or spread a movement across repeated indistinguishable requirements.
    children = [(c.item_number, c.part_number, Decimal(str(c.qty_per))) for c in root.children]
    counts = Counter(children)
    matching = defaultdict(list)
    for line in source.components:
        key = line.item_number, line.part_number, Decimal(line.per_assembly)
        matching[key].append(line)
    for number, key in enumerate(children, 1):
        if counts[key] != 1 or len(matching[key]) != 1:
            continue
        [line] = matching[key]
        # Some retained sheets omit UOM. Only the release's exact occurrence can supply a job unit.
        printed = root.children[number - 1].uom.strip().upper()
        if not line.unit.strip() or (printed and printed != line.unit):
            continue
        whole, _, fraction = line.quantity.partition(".")
        if len(whole) > 12 or len(fraction.rstrip("0")) > 6:
            continue
        yield MaterialEvidenceLine(
            component_number=number,
            item_number=line.item_number,
            part_number=line.part_number,
            uom=line.unit,
            required=line.quantity,
            movements=tuple(moves.get(line.line_id, ())),
        )


def read_materials(db, source, root, released_at, evidence):
    """Called after both employee guards, in the same snapshot as the assignment and release."""
    from .picking_domain import job_digest
    from .picking_values import PickJob

    # Recreate Picking's release identity without requesting other jobs or any inventory.
    # Its own job_digest intentionally excludes completed_at, which can change after a movement.
    job = PickJob(
        job_id=evidence["job_id"],
        part_number=source.part_number,
        revision=source.revision,
        quantity=source.quantity,
        required_on=source.required_on.isoformat(),
        released_at=released_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
        released_unit=source.unit,
        completed_at=None,
        components=tuple(
            {"line_id": c.line_id, "part_number": c.part_number, "quantity": c.quantity, "unit": c.unit}
            for c in source.components
        ),
    )
    active = _active(db, job, job_digest(job), released_at, evidence["observed_at"])
    lines = tuple(_lines(source, root, _movements(job, active)))
    return MaterialEvidence(**evidence, complete=True, lines=lines)

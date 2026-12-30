"""Structural BOM usage per aerial, independent of stock or selected demand."""

from collections import defaultdict
from typing import Any

from pcmrp.models import AERIAL_PREFIXES
from pcmrp.snapshot_reader import SnapshotReader


def get_aerials_using_part(snap_reader: SnapshotReader, part_number: str) -> list[dict[str, Any]]:
    """Sum component quantity along every path to each containing aerial.

    Repeated components and shared subassemblies are separate occurrences.
    A cycle or read failure is an error, never evidence of no usage.
    """
    pn = part_number.strip().upper()
    if not pn:
        return []
    totals: dict[str, float] = defaultdict(float)
    parents: dict[str, list[dict]] = {}
    pending = [(pn, 1.0, frozenset())]
    with snap_reader.planning_read():
        while pending:
            current, quantity, ancestors = pending.pop()
            if current in ancestors:
                raise ValueError(f"BOM cycle detected at {current}")
            if current not in parents:
                parents[current] = snap_reader.get_bom_parents(current)
            for row in parents[current]:
                parent = str(row["BOMNO"]).strip().upper()
                required = quantity * float(row["QTYPER"] or 0)
                if parent in ancestors or parent == current:
                    raise ValueError(f"BOM cycle detected at {parent}")
                if parent.startswith(AERIAL_PREFIXES):
                    totals[parent] += required
                else:
                    pending.append((parent, required, ancestors | {current}))
        parts = snap_reader.get_parts_batch(list(totals))
    return [
        {"aerial_id": aerial, "model": str(parts.get(aerial, {}).get("DESCRIPT", "")), "qty_required": quantity}
        for aerial, quantity in sorted(totals.items())
    ]

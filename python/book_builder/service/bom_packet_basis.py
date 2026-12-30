"""Preserve root identities that a flat Book tree may otherwise omit."""

from collections import Counter


def capture_book_basis(units, selections, snapshot):
    # The planner returns selections in caller order. Record only identities from
    # that exact capture. Existing preparations and print selection are unchanged.
    demands = {d.demand_id: d for d in snapshot.demands}
    counts = Counter(p.part_number for p in snapshot.parts)
    for unit, selected in zip(units, selections, strict=True):
        root = unit["part_number"].strip().upper()
        master = snapshot.part_records.get(root, {}) if counts[root] == 1 else {}
        revision = str(master.get("REV_LEVEL") or master.get("REVLEVEL") or "").strip()
        demand = demands.get(selected.get("demand_id"))
        if demand and (demand.root_part_number != root or demand.sales_order != unit.get("sales_order")):
            demand = None
        unit["bom_review"] = {
            "part_number": root,
            "revision": revision,
            "demand_id": demand.demand_id if demand else None,
            "need_by": demand.need_by_date if demand else None,
        }

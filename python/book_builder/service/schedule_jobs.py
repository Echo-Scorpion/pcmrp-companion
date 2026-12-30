"""Active released jobs are alternative scopes, never additional sales lines."""

from dataclasses import replace
from decimal import Decimal

from pcmrp.production_planning import BomLineSnapshot, DemandSnapshot, PartSnapshot

from .schedule_capacity import InvalidSchedule


def job_capture(catalog, job, terms, blockers, warnings):
    """Use the released component totals once, independently of the current BOM.

    The released quantity already represents work, so finished shelf units
    must not reduce it. A private one-batch root keeps ordinary stock claims
    on the real part separate and uses the planner for every component.
    """
    original = catalog.snapshot
    number = job.part_number
    record = original.part_records.get(number)
    if not record or len({c.line_id for c in job.components}) != len(job.components):
        raise InvalidSchedule("Missing job part or repeated job component")
    if not job.components:
        blockers.add("missing_job_materials")
    revision = str(record.get("REV_LEVEL") or "").strip()
    if not revision or not job.revision:
        blockers.add("missing_revision")
    elif job.revision != revision:
        blockers.add("revision_changed")
    key = "job:" + job.job_id
    batch = "SCHEDULE-BATCH:" + job.job_id
    if batch in original.part_records:
        raise InvalidSchedule("Job scope conflicts with a part number")
    lines = []
    for component in job.components:
        part = component.part_number
        part_row = original.part_records.get(part, {})
        stock = (terms[part].stock_unit if part in terms else None) or part_row.get("UNIT") or part_row.get("UOM")
        if not stock or not part_row or stock.strip().casefold() != component.unit.strip().casefold():
            raise InvalidSchedule("Job material and stock units must match")
        if part == number or Decimal(str(float(component.quantity))) != Decimal(component.quantity):
            raise InvalidSchedule("Invalid job component")
        lines.append(BomLineSnapshot(batch, part, Decimal(component.quantity), component.line_id))

    # The optional release interface supplies no sales allocation identity.
    # Drop possible overlap only in this separate simulation, identify what
    # was excluded and prohibit signing it off as a verified commitment.
    evidence = catalog.rows[number]["evidence"]
    overlapping = {r["planning_demand_id"] for r in evidence["demands"] if not r.get("kind")}
    if overlapping:
        blockers.add("job_overlap")
        warnings.append(
            f"Job-only comparison excludes {len(overlapping)} potentially overlapping captured orders. "
            "Verify the job's demand link before review."
        )
    warnings.append("Using the released job's total component quantities. Issued material and progress are unknown.")
    return replace(
        original,
        parts=original.parts + (PartSnapshot(batch, "A", "", 0),),
        part_records={**original.part_records, batch: {"PART_ASSY": "A", "RAW_PARTTYPE": "ASSEMBLY"}},
        bom_lines=original.bom_lines + tuple(lines),
        demands=tuple(d for d in original.demands if d.demand_id not in overlapping)
        + (DemandSnapshot(key, job.job_id, batch, 1, job.required_on),),
    )

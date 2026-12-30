"""Compare a proposed change with the single-level BOM actually captured on a Dispatch release."""

from datetime import datetime
from math import isfinite

from .bom_packet_occurrences import compare_instructions


def _overlap(query, job, closed):
    source = job["source"]
    serial = (source["demand"].get("serial") or "").strip()
    reasons = []
    if not (source.get("revision") or "").strip():
        reasons.append("The release has no confirmed source revision.")
    if query.serial_scope.strip() and serial.casefold() != query.serial_scope.strip().casefold():
        reasons.append("Confirm the serial against the released demand.")
    facts = ["Released serial " + serial] if serial else []
    if closed and closed < query.effective_date:
        return "earlier", [*facts, *reasons, "Production approved the completed job before the change takes effect."]
    if job["status"] == "correction_review":
        reasons.append("Production is checking a correction. Confirm the job status before proceeding.")
    elif job["status"] == "approved" and not closed:
        reasons.append("Completion timing could not be confirmed.")
    return ("uncertain" if reasons else "possible"), [
        *facts,
        *reasons,
        "Check the retained routing and work in progress with Production.",
    ]


def _component(line):
    # Dispatch stores both the ordered quantity and unrounded usage per assembly.
    # Only the latter is comparable to a BOM occurrence.
    quantity = float(line["per_assembly"])
    if not isfinite(quantity) or quantity <= 0:
        raise ValueError("Invalid retained usage")
    return dict(
        part_number=line["part_number"],
        item_number=line["item_number"],
        qty_per=quantity,
        refdesmemo=line["instruction"],
        uom=line.get("unit") or "",
    )


def released_match(job, query, correction):
    source = job["source"]
    parent = source["part_number"]
    if (
        parent != query.parent_part_number
        or not source["bom_fingerprint"]
        or not source["components"]
        or not job["route"]["revision"]
    ):
        raise ValueError("Dispatch snapshot does not identify the released design")
    released = job["released_at"].astimezone()
    approved = job["approved_at"] if job["status"] == "approved" else None
    closed = datetime.fromisoformat(approved).astimezone().date() if approved else None
    if closed and closed < released.date():
        raise ValueError("Approval predates the release")
    overlap, evidence = _overlap(query, job, closed)
    packet = source.get("packet")
    changes = compare_instructions([_component(line) for line in source["components"]], correction)
    if any(row["change"] == "review" for row in changes):
        evidence.append("Check repeated parts, changed item numbers and units before comparing quantities.")
    return dict(
        kind="dispatch",
        stage="released",
        preparation_id=packet["preparation_id"] if packet else None,
        generated_ids=[packet["job_id"]] if packet else [],
        release_id=job["job_id"],
        release_reference=(
            f"Dispatch · {job['status'].replace('_', ' ').capitalize()} · Route {job['route']['revision']}"
            f" · {source['quantity']} {source['unit']}"
        ),
        released_on=released.date().isoformat(),
        closed_on=closed.isoformat() if closed else None,
        generation_id=source["generation_id"],
        prepared_for=source["build_on"],
        recorded_at=released.isoformat(),
        packet=None,
        roots=[parent],
        path=[parent],
        positions=[],
        sales_order=source["demand"].get("sales_order") or "",
        need_by=source["required_on"],
        captured_revision=(source.get("revision") or "").strip() or None,
        overlap=overlap,
        evidence=evidence,
        changes=changes,
    )

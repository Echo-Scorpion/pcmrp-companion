"""Review retained production evidence before submission or from a selected correction."""

import json

from . import bom_dispatch_evidence
from .bom_analysis import effective, saved_analysis_line
from .bom_editor import source_structure
from .bom_job_instructions import job_instructions, routed_records
from .bom_packet_occurrences import compare_instructions, occurrences
from .bom_preparations import BAD_CAPTURE, PAGE_SIZE, matched_generations, preparation_capture, preparation_page
from .bom_released_review import released_match
from .bom_revision_history import RevisionLabels
from .bom_workspace import reject, revision
from .store import Forbidden


def _correction(db, reader, q):
    parent = q.parent_part_number
    source = source_structure(reader, parent, analysis_only=True)
    if (
        source is None
        or source[0]["source_revision"] != q.source_revision
        or source[0]["source_fingerprint"] != q.source_fingerprint
    ):
        reject()
    if q.revision:
        saved = revision(db, parent, q.source_revision, q.revision)
        if not saved:
            reject()
        lines = [saved_analysis_line(row) for row in saved["lines"]]
        label = RevisionLabels(db, [parent]).current(parent, q.source_revision, q.revision)
        version = ("Preliminary " if "." in label else "Revision ") + label
    else:
        lines = source[1]
        version = "pc/MRP " + (q.source_revision or "source")
    units = {} if q.revision else reader.stock_units([r.part_number for r in lines])
    return version, [
        dict(
            part_number=r.part_number,
            item_number=r.item_number,
            quantity=r.quantity,
            reference=r.reference,
            unit=r.saved_unit if q.revision else units.get(r.part_number) or "",
        )
        for r in lines
        if effective(r, q.effective_date)
    ]


def _overlap(q, match, job):
    reasons = []
    if not match.revision:
        reasons.append("The captured part has no confirmed revision.")
    serial = q.serial_scope.strip().upper()
    if serial and (serial not in match.roots or (len(match.roots) > 1 and match.path[0] != serial)):
        reasons.append("The serial scope could not be matched exactly to a retained unit.")
    if match.children is None:
        reasons.append("This packet does not isolate the direct BOM. Line comparison unavailable.")
    if job and job.closed_on and job.closed_on < q.effective_date:
        return "earlier", [*reasons, "The verified job closed before this change takes effect."]
    if job:
        timing = "Check the independently recorded Work Order Release with Production."
    elif match.need_by and match.need_by >= q.effective_date.isoformat():
        timing = "The captured sales need falls on or after the effective date."
    else:
        timing = (
            "The earlier sales need does not confirm completion."
            if match.need_by
            else "No captured sales need confirms the overlap."
        )
        reasons.append(timing)
        return "uncertain", reasons
    return ("uncertain" if reasons else "possible"), [*reasons, timing]


def _matched_rows(db, actor, q, entry, correction, provider):
    capture, payload = preparation_capture(db, actor, entry)
    if capture is None:
        return
    kind = "book" if capture["kind"] == "production_book" else "individual"
    generated = None
    for match in occurrences(capture, q.parent_part_number):
        if generated is None:
            generated, partial = matched_generations(db, actor, entry, payload, kind)
            releases = provider(db, actor, entry["job_id"]) if provider else []
        changes = compare_instructions(match.children, correction)
        selected = [
            job
            for job in releases
            if job.matches(entry, q.parent_part_number, match.packet, match.positions, match.revision)
        ]
        for job in [None, *selected]:
            overlap, evidence = _overlap(q, match, job)
            if partial:
                evidence.append("Some document generations could not be checked.")
            if any(
                r.parent_part_number == q.parent_part_number
                and r.packet == match.packet
                and r.positions == match.positions
                and r not in selected
                for r in releases
            ):
                evidence.append("A release record did not match the retained identity. Confirm separately.")
            if any(d["change"] == "review" for d in changes):
                evidence.append("Confirm the marked line matches and units before relying on these quantities.")
            yield dict(
                kind=kind,
                stage="released" if job else "generated" if generated else "prepared",
                preparation_id=entry["job_id"].hex,
                generated_ids=generated,
                release_id=job.job_id if job else None,
                release_reference=job.reference if job else None,
                released_on=job.released_on.isoformat() if job else None,
                closed_on=job.closed_on.isoformat() if job and job.closed_on else None,
                generation_id=entry["generation_id"],
                prepared_for=entry["business_date"].isoformat(),
                recorded_at=entry["created_at"].isoformat(),
                packet=match.packet,
                roots=match.roots,
                path=match.path,
                positions=match.positions,
                sales_order=match.sales_order,
                need_by=match.need_by,
                captured_revision=match.revision,
                overlap=overlap,
                evidence=evidence,
                changes=changes,
            )


def production_review(db, reader, actor, q, provider):
    if actor is None:
        raise Forbidden("A document owner is required")
    label, correction = _correction(db, reader, q)
    entries, next_offset = ([], None) if q.release_id else preparation_page(db, actor, q)
    rows = []
    unreadable = 0
    remaining = 8 * 1024 * 1024
    for entry in entries:
        accepted = []
        budget = remaining
        try:
            for row in _matched_rows(db, actor, q, entry, correction, provider):
                budget -= len(json.dumps(row, ensure_ascii=False).encode())
                if budget < 0 or len(rows) + len(accepted) >= 2000:
                    reject(400, "bom_analysis_limit")
                accepted.append(row)
        except BAD_CAPTURE:
            # Integrity or basis mismatch must never expose a record as a verified job.
            unreadable += 1
            continue
        remaining = budget
        rows.extend(accepted)
    # A Dispatch release may exist independently of any generated packet. Both
    # lists advance by the same page size, each under its own access checks.
    jobs = bom_dispatch_evidence.visible_jobs(
        db,
        actor,
        q.parent_part_number,
        offset=q.offset,
        limit=PAGE_SIZE + 1,
        preparation_id=q.preparation_id,
        job_ids=[q.release_id] if q.release_id else None,
    )
    if jobs and len(jobs) > PAGE_SIZE:
        next_offset = q.offset + PAGE_SIZE
    page = (jobs or [])[:PAGE_SIZE]
    records = routed_records(db, q.parent_part_number, page)
    known = {row["release_id"] for row in rows if row["release_id"]}
    for job in page:
        if job["job_id"] in known:
            continue
        try:
            row = released_match(job, q, correction)
            links, unresolved = job_instructions(job, records.get(job["job_id"], ()))
            row["operation_links"] = links
            if unresolved:
                row["evidence"].append("Some operation links could not be verified against this release.")
        except BAD_CAPTURE:
            unreadable += 1
            continue
        remaining -= len(json.dumps(row, ensure_ascii=False).encode())
        if remaining < 0 or len(rows) >= 2000:
            reject(400, "bom_analysis_limit")
        rows.append(row)
    return dict(
        action=q.action,
        correction=label,
        effective_date=q.effective_date.isoformat(),
        release_records_available=provider is not None or jobs is not None,
        scanned=len(entries),
        dispatch_scanned=len(page),
        unreadable=unreadable,
        next_offset=next_offset,
        rows=rows,
    )

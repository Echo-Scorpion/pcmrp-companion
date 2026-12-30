"""Reproduce the dated replacement scope in the same transaction as each decision."""

from pcmrp.source_dates import bom_line_effective

from .bom_active import ACTIVE_BOMS
from .bom_compare import raw
from .bom_editor import _digest, _source_occurrences, source_structure
from .bom_workspace_values import ReplacementReview


def _parents(db, reader, part):
    parents = set(reader.copy_parents.get(part, ()))
    drafts = {}
    for row in db.execute(
        f"""SELECT * FROM (
             SELECT DISTINCT ON(parent_part_number,source_revision) parent_part_number,source_revision,
                    source_fingerprint,revision,lines
             FROM {ACTIVE_BOMS}
             ORDER BY parent_part_number,source_revision,revision DESC
           ) d WHERE parent_part_number=ANY(%s) OR lines @> jsonb_build_array(jsonb_build_object('part_number',%s::text))""",
        (list(parents), part),
    ):
        number = row["parent_part_number"]
        if row["source_revision"] == ((reader.get_part(number) or {}).get("REV_LEVEL") or ""):
            drafts[number] = row
            parents.add(number)
    return sorted(parents), drafts


def replacement_comparison(db, reader, part, replacement, as_of):
    from .bom_workspace import reject

    if part == replacement or not reader.get_part(part) or not reader.get_part(replacement):
        reject(400, "invalid_bom_component")
    units = reader.stock_units([part, replacement])
    unit = units.get(part) or reader.get_part(part).get("UOM") or ""
    new_unit = units.get(replacement) or reader.get_part(replacement).get("UOM") or ""
    numbers, drafts = _parents(db, reader, part)

    def applies(line):
        return (
            line
            and line["part_number"] == part
            and bom_line_effective(line.get("effective_from"), line.get("effective_to"), as_of)
        )

    rows, bases = [], []
    for number in numbers:
        current = source_structure(reader, number, analysis_only=True)
        draft = drafts.get(number)
        header, source = current or ({}, ())
        if not current:
            # Retain even an orphaned occurrence under a stable, unselectable identity.
            _, source = _source_occurrences(reader, number, "")
        stale = "" if current else "Parent master missing or ambiguous. Compare again after repair."
        if draft and draft["source_fingerprint"] != header.get("source_fingerprint"):
            stale = "Parent source changed. Compare the Preliminary with pc/MRP again."
        original = {line.line_id: line.model_dump() for line in source}
        working = {line["line_id"]: line for line in draft["lines"]} if draft else original
        count = len(rows)
        for key in dict.fromkeys((*working, *original)):
            line = working.get(key)
            reason = stale
            if not applies(line):
                line = original.get(key)
                if not applies(line):
                    continue
                reason = "Occurrence removed or changed in the Preliminary. Compare again."
            elif line.get("unit", unit).strip().casefold() != unit.strip().casefold():
                reason = "Saved usage has a different stock unit. Check the Preliminary."
            rows.append(
                dict(
                    part_number=number,
                    source_revision=header.get("source_revision", ""),
                    preliminary_revision=draft["revision"] if draft else 0,
                    unit=unit,
                    stale_reason=reason,
                    **{k: v for k, v in raw(line).items() if k != "part_number"},
                )
            )
        if len(rows) > count:
            bases.append(header.get("source_fingerprint"))
    if len(rows) > 20000:
        reject(400, "bom_analysis_limit")
    comparison = _digest([part, replacement, new_unit, as_of.isoformat(), bases, rows])
    return dict(parents=rows, comparison=comparison, replacement_unit=new_unit, as_of=as_of.isoformat())


def replacement_dispositions(db, reader, command):
    from .bom_workspace import check_basis, reject, structure

    review = command.replacement_review
    pair = (review.from_part, review.to_part) if review else None
    selected = {}
    for candidate in command.parents:
        parent = candidate.parent_part_number
        header, _, latest = structure(reader, db, parent)
        check_basis(header, latest, candidate)
        before = latest["lines"] if latest else header["source_lines"]
        if len(candidate.lines) != len(before) or candidate.header_comment != (
            (latest["header_comment"] or "") if latest else header["source_comment"]
        ):
            reject()
        count = len(selected)
        for previous, proposed in zip(before, candidate.lines, strict=True):
            old = raw(previous)
            new = proposed.model_dump()
            if old == new:
                continue
            if pair is None:
                # A pre-review client can still stage a complete, unambiguous substitution.
                pair = old["part_number"], proposed.part_number
            if old["part_number"] != pair[0] or new != old | {
                "part_number": pair[1],
                "quantity": proposed.quantity,
            }:
                reject()
            selected[parent, proposed.line_id] = proposed.quantity
        if count == len(selected):
            reject()
    if not pair:
        reject()
    comparison = replacement_comparison(db, reader, *pair, command.effective_date)
    if not review:
        review = ReplacementReview(from_part=pair[0], to_part=pair[1], comparison=comparison["comparison"])
    if comparison["comparison"] != review.comparison:
        reject()
    result = []
    for row in comparison["parents"]:
        quantity = selected.pop((row["part_number"], row["line_id"]), None)
        if quantity is not None:
            if row["stale_reason"]:
                reject()
            decision, reason = "staged", command.reason
        elif row["stale_reason"]:
            decision, reason = "stale", row["stale_reason"]
        else:
            decision, reason = "skipped", review.skip_reason.strip()
            if not reason:
                reject(409, "bom_disposition_required")
        result.append(
            dict(
                **row,
                disposition=decision,
                reason=reason,
                from_part=review.from_part,
                to_part=review.to_part,
                replacement_quantity=quantity,
                replacement_unit=comparison["replacement_unit"],
            )
        )
    if selected:
        reject()
    return review, result

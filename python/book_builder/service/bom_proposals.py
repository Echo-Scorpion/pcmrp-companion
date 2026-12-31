"""Stage exact affected occurrences, then append checked Preliminary revisions atomically."""

import json
from datetime import date
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from .bom_bulk_review import replacement_comparison, replacement_dispositions
from .bom_compare import raw
from .bom_import_review import check_import_units, check_legacy_append, prepare_import
from .bom_workspace_values import CandidateLines


def changed_warnings(reader, before, candidate):
    warnings = []
    old = {row["line_id"]: row for row in before}
    seen = set()
    units = reader.stock_units(list({line.part_number for line in candidate.lines}))
    for row in candidate.lines:
        part = reader.get_part(row.part_number)
        if part is None:
            warnings.append(f"{candidate.parent_part_number} / {row.item_number}: unknown part {row.part_number}")
        if row.part_number in seen:
            warnings.append(f"{candidate.parent_part_number} / {row.item_number}: repeated {row.part_number}")
        seen.add(row.part_number)
        actual_category = reader.categories.get(row.part_number, "")
        actual_unit = units.get(row.part_number) or (part or {}).get("UOM") or ""
        for field, declared, actual in (
            ("unit", candidate.declared_units, actual_unit),
            ("category", candidate.declared_categories, actual_category),
        ):
            value = declared.get(row.line_id)
            if value and value.casefold() != actual.casefold():
                warnings.append(
                    f"{candidate.parent_part_number} / {row.item_number}: imported {field} {value} differs from master {actual}"
                )
        original = old.get(row.line_id)
        if not original or original["part_number"] == row.part_number or not part:
            continue
        category = reader.categories.get(row.part_number, "")
        unit = actual_unit
        if original.get("unit", "") != unit:
            warnings.append(
                f"{candidate.parent_part_number} / {row.item_number}: unit {original.get('unit', '')} → {unit}"
            )
        if original.get("part_category", "") != category:
            warnings.append(
                f"{candidate.parent_part_number} / {row.item_number}: category {original.get('part_category', '')} → {category}"
            )
    return warnings


def store_proposal(db, actor, key, state, proposal):
    db.execute(
        "INSERT INTO companion_service.bom_proposal_events(proposal_id,state,actor_sid,proposal) VALUES(%s,%s,%s,%s)",
        (key, state, actor.sid, Jsonb(proposal)),
    )


def change_proposal(db, reader, actor, q):
    from .bom_active import saved_through
    from .bom_workspace import append, check_basis, event, receipt, reject, structure

    if q.action == "stage":
        warnings = []
        originals = []
        source_revisions = {}
        decisions = []
        import_rows = []
        import_series = None
        if q.kind == "replacement":
            review, decisions = replacement_dispositions(db, reader, q)
            q = q.model_copy(update={"replacement_review": review})
        elif q.import_review:
            q, import_rows, import_series = prepare_import(db, reader, q)
        for candidate in q.parents:
            header, _, latest = structure(reader, db, candidate.parent_part_number)
            source_revisions[candidate.parent_part_number] = header["source_revision"]
            check_basis(header, latest, candidate)
            before = latest["lines"] if latest else header["source_lines"]
            if q.kind == "import" and not q.import_review:
                check_legacy_append(db, reader, candidate, header, before)
            warnings += changed_warnings(reader, before, candidate)
            originals.append(
                dict(
                    parent_part_number=candidate.parent_part_number,
                    source_fingerprint=header["source_fingerprint"],
                    expected_revision=saved_through(db, candidate.parent_part_number, header["source_revision"]) + 1,
                    lines=[raw(row) for row in before],
                    unit_confirmations={
                        row["line_id"]: dict(
                            from_unit=confirmation.to_unit,
                            to_unit=confirmation.from_unit,
                            quantity=row["quantity"],
                            ratio=1 / confirmation.ratio if confirmation.ratio else None,
                        )
                        for row in before
                        if (confirmation := candidate.unit_confirmations.get(row["line_id"]))
                    },
                    header_comment=(latest["header_comment"] or "") if latest else header["source_comment"],
                )
            )
        key = uuid4()
        proposal = q.model_dump(mode="json")
        proposal.update(
            warnings=warnings, originals=originals, dispositions=decisions, source_revisions=source_revisions
        )
        if import_rows:
            proposal.update(import_rows=import_rows, import_series=import_series)
        store_proposal(db, actor, key, "staged", proposal)
        return receipt(
            "stage", "staged", [p.parent_part_number for p in q.parents], proposal_id=str(key), warnings=warnings
        )
    key = UUID(q.proposal_id)
    previous = db.execute(
        "SELECT state,proposal FROM companion_service.bom_proposal_events WHERE proposal_id=%s ORDER BY saved_at DESC LIMIT 1",
        (key,),
    ).fetchone()
    expected = "staged" if q.action == "apply" else "applied"
    if previous is None or previous["state"] != expected:
        reject(409, "invalid_bom_transition")
    proposal = previous["proposal"]
    if q.action == "apply" and proposal["warnings"] and not q.accept_warnings:
        reject(409, "bom_warnings_unconfirmed")
    if q.action == "apply":
        if import_rows := proposal.get("import_rows"):
            check_import_units(reader, import_rows)
        if review := proposal.get("replacement_review"):
            current = replacement_comparison(
                db, reader, review["from_part"], review["to_part"], date.fromisoformat(proposal["effective_date"])
            )
            if current["comparison"] != review["comparison"]:
                reject(409, "stale_bom")
        current_warnings = []
        for item in proposal["parents"]:
            candidate = CandidateLines.model_validate_json(json.dumps(item))
            header, _, latest = structure(reader, db, candidate.parent_part_number)
            check_basis(header, latest, candidate)
            current_warnings.extend(
                changed_warnings(reader, latest["lines"] if latest else header["source_lines"], candidate)
            )
        if current_warnings != proposal["warnings"]:
            reject()
    items = proposal["parents"] if q.action == "apply" else proposal["originals"]
    for item in items:
        candidate = CandidateLines.model_validate_json(json.dumps(item))
        if q.action == "reverse":
            from .bom_direct_release import parent_lock
            from .bom_workspace import REVIEW, last_event

            number = candidate.parent_part_number
            if not parent_lock(db, number):
                reject(409, "invalid_bom_transition")
            series = (reader.get_part(number) or {}).get("REV_LEVEL") or ""
            prior = last_event(db, number, series, candidate.expected_revision, REVIEW)
            # A recalled or returned save can be Preliminary again. Recalling a
            # release never reopens its bulk undo, and a live question needs review.
            if prior and (
                prior["status"] != "preliminary"
                or prior["action"] == "return_bom"
                or last_event(db, number, series, candidate.expected_revision, ("verify",))
            ):
                reject(409, "invalid_bom_transition")
        header, row = append(db, reader, actor, candidate)
        event(
            db,
            actor,
            candidate.parent_part_number,
            header["source_revision"],
            row["revision"],
            q.action,
            "preliminary",
            dict(reason=q.reason, effective_date=proposal["effective_date"], proposal_id=str(key)),
        )
    state = "applied" if q.action == "apply" else "reversed"
    store_proposal(db, actor, key, state, proposal | {"decision_reason": q.reason.strip()})
    return receipt(q.action, state, [p["parent_part_number"] for p in items], proposal_id=str(key))

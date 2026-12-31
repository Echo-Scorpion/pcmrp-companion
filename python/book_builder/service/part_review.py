"""Review possible duplicates and existing quantities against the signed command's source."""

import json
import re
import unicodedata

from .bom_editor import _digest
from .bom_workspace import reject
from .part_impact import affected_quantities
from .store import Forbidden
from .users import authorize_permission


def description_key(value):
    return tuple(sorted(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold())))


def reference_key(value):
    if not value:
        return None
    normalized = "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())
    return _digest(["supplier reference", normalized]) if normalized else None


def _similar(target, other):
    if not target:
        return None
    if target == other:
        return "description"
    if len(target) < 2 or len(other) < 2:
        return None
    if len(set(target) & set(other)) >= 2 and len(set(target) & set(other)) * 5 >= len(set(target) | set(other)) * 4:
        if [t for t in target if any(c.isdigit() for c in t)] == [t for t in other if any(c.isdigit() for c in t)]:
            return "similar"
    return None


def _vendor_matches(reader, key):
    db = reader._reader.snapshot.conn
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='source_supplier_terms' AND type='table'").fetchone():
        return set()
    return {
        number
        for number, terms in db.execute("SELECT part_number,terms FROM source_supplier_terms")
        if any(
            o.get("selectable") and reference_key(o.get("vendor_part_number")) == key
            for o in json.loads(terms).get("options", ())
        )
    }


def candidates(reader, number, description, key, drafts):
    from .part_ecn import resolve_master_spelling

    base = getattr(reader, "base", reader)
    target = description_key(description)
    suppliers = _vendor_matches(base, key) if key else set()
    matches = []
    for draft in drafts:
        part = draft["part_number"]
        if part == number:
            continue
        # The verified native master may not be in Inventory yet. Once the same
        # identity is captured, show it once and retain the authorized reference match.
        if draft["status"] == "verified" and (captured := base.parts.get(part)):
            unit = base.master_units.get(part, captured.get("UOM") or "")
            same_unit = draft["unit"] == unit or (
                part in getattr(base, "normalized_master_units", ())
                and resolve_master_spelling({"unit": unit}, {"unit": draft["unit"]}) is not None
            )
            if draft["description"] == (captured.get("DESCRIPT") or "") and same_unit:
                if key and key == draft.get("supplier_match"):
                    suppliers.add(part)
                continue
        reason = (
            "reference"
            if key and key == draft.get("supplier_match")
            else _similar(target, description_key(draft["description"]))
        )
        if reason:
            matches.append(
                dict(
                    part_number=part,
                    status=draft["status"],
                    unit=draft["unit"],
                    description=draft["description"],
                    match=reason,
                )
            )
    for part in reader.parts:
        if part == number or not reader.parts.get(part):
            continue
        row = reader.parts[part]
        label = row.get("DESCRIPT") or ""
        words = base.description_keys.get(part)
        reason = (
            "reference"
            if part in suppliers
            else _similar(target, words if words is not None else description_key(label))
        )
        if reason:
            matches.append(
                dict(
                    part_number=part,
                    status="released" if words is not None else "design",
                    unit=base.master_units.get(part, row.get("UOM") or ""),
                    description=label,
                    match=reason,
                )
            )
    priority = {"reference": 0, "description": 1, "similar": 2}
    return sorted(matches, key=lambda m: (priority[m["match"]], m["status"] == "released", m["part_number"]))


def _drafts(db):
    return db.execute(
        """WITH latest AS (
            SELECT DISTINCT ON(parent_part_number) details->'ecn' AS ecn
            FROM companion_service.bom_workspace_events WHERE left(action,9)='part_ecn_'
            ORDER BY parent_part_number,revision DESC,saved_at DESC,event_id DESC
        )
        SELECT ecn->>'part_number' AS part_number, ecn->>'status' AS status,
               ecn->'proposed'->>'description' AS description, ecn->'proposed'->>'unit' AS unit,
               saved.details->>'supplier_match' AS supplier_match
        FROM latest
        LEFT JOIN companion_service.bom_workspace_events saved
          ON saved.action='part_ecn_save' AND saved.parent_part_number=ecn->>'part_number'
          AND saved.details->'ecn'->>'proposal_id'=ecn->>'proposal_id'
        WHERE ecn->>'status' IN ('preliminary','submitted','approved','verified')"""
    )


def _supplier_key(db, number):
    row = db.execute(
        """SELECT details->>'supplier_match' AS key FROM companion_service.bom_workspace_events
           WHERE action IN ('part_ecn_save','part_ecn_decline') AND parent_part_number=%s
           ORDER BY revision DESC,saved_at DESC,event_id DESC LIMIT 1""",
        (number,),
    ).fetchone()
    return row["key"] if row else None


def _quantities(db, reader, number, before, fields, *, purchasing):
    if not before or (before["unit"] == fields["unit"] and before["part_kind"] == fields["part_kind"]):
        return [], {}
    from .bom_bulk_review import _parents

    _, drafts = _parents(db, reader, number)
    return affected_quantities(reader, number, before["unit"], drafts, purchasing=purchasing)


def review_result(payload, matches, impacts):
    return dict(
        digest=_digest([payload, matches, impacts]),
        matches=matches[:12],
        total_matches=len(matches),
        impacts=impacts,
        complete=not matches and not impacts,
        distinction="",
        resolution="",
        confirmed=[],
    )


def public_review(review):
    # Candidate identities and units are visible in Engineering. Do not persist how a reference matched.
    matches = [m | {"match": "candidate"} if m.get("match") == "reference" else m for m in review["matches"]]
    return review | {"matches": matches}


def record_decision(review, decision):
    if decision and decision.digest != review["digest"]:
        reject(409, "part_review_changed")
    distinction = decision.distinction.strip() if decision else ""
    if review["matches"] and not distinction:
        reject(409, "part_review_required")
    reason = decision.resolution.strip() if decision else ""
    confirmed = list(decision.confirmed) if decision else []
    known = {q["id"] for q in review["impacts"] if not q["unresolved"]}
    if len(set(confirmed)) != len(confirmed) or not set(confirmed) <= known:
        reject(409, "part_review_changed")
    return public_review(review) | dict(
        confirmed=confirmed,
        resolution=reason,
        distinction=distinction,
        complete=not review["impacts"] or bool(len(confirmed) == len(review["impacts"]) and reason),
    )


def _identity(number, mode, before, fields, key):
    return dict(part_number=number, mode=mode, before=before, proposed=fields, reference=key)


def creation_review(db, reader, ecn, key):
    """Recheck a reserved number, including any reference inherited from its original proposal."""
    number, fields = ecn["part_number"], ecn["proposed"]
    matches = candidates(reader, number, fields["description"], key, _drafts(db))
    return review_result(_identity(number, ecn["mode"], None, fields, key), matches, [])


def _compare(db, reader, actor, q, fields, before):
    number = q.part_number
    try:
        authorize_permission(db, actor, "purchasing")
        purchasing = True
    except Forbidden:
        if q.supplier_reference is not None:
            raise
        purchasing = False
    if q.supplier_reference is None:
        key = _supplier_key(db, number)
    else:
        key = reference_key(q.supplier_reference)
        if q.supplier_reference.strip() and not key:
            reject(400, "invalid_design_identity")
    matches = []
    if q.mode != "edit" or not before or before["description"] != fields["description"] or q.supplier_reference:
        matches = candidates(reader, number, fields["description"], key if purchasing else None, _drafts(db))
    quantities, documents = _quantities(db, reader, number, before, fields, purchasing=purchasing)
    identity = _identity(number, q.mode, before, fields, key)
    if q.mode == "edit":
        from .part_ecn import source_master

        # A source revision can change while the five displayed master fields stay the same.
        identity["source_fingerprint"] = source_master(reader, number)[1]
    return review_result(identity, matches, quantities), documents, key


def part_review(db, reader, actor, q):
    from .part_ecn import source_master

    before = source_master(reader, q.part_number)[0] if q.mode == "edit" else None
    review, documents, key = _compare(db, reader, actor, q, q.fields.model_dump(), before)
    available = False
    if key:
        try:
            authorize_permission(db, actor, "purchasing")
            available = bool(
                reader._reader.snapshot.conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='source_supplier_terms'"
                ).fetchone()
            )
        except Forbidden:
            pass
    return dict(
        action=q.action, part_number=q.part_number, review=review, documents=documents, reference_available=available
    )


def save_review(db, reader, actor, q, fields, before):
    review, _, key = _compare(db, reader, actor, q, fields, before)
    decision = record_decision(review, q.decision)
    return decision if q.rebase_from or decision["matches"] or decision["impacts"] else None, key


def require_resolved(db, reader, ecn):
    from .bom_design import with_design_parts

    before, fields = ecn["before"], ecn["proposed"]
    if before and before["unit"] == fields["unit"] and before["part_kind"] == fields["part_kind"]:
        return
    if not hasattr(reader, "base"):
        reader = with_design_parts(reader, db)
    saved = ecn.get("review") or {}
    if not before:
        current = creation_review(db, reader, ecn, _supplier_key(db, ecn["part_number"]))
        if current["total_matches"]:
            if not saved.get("distinction", "").strip():
                reject(409, "part_review_required")
            if saved.get("digest") != current["digest"]:
                reject(409, "part_review_changed")
        return
    rows, _ = _quantities(db, reader, ecn["part_number"], before, fields, purchasing=False)
    if saved.get("impacts", []) != rows:
        reject(409, "part_review_changed")
    if rows and not saved.get("complete"):
        reject(409, "part_review_required")

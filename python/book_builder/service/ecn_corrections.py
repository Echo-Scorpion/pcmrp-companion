"""Retain the exact question on the original submission through edits and later review."""

from uuid import uuid4

from .bom_workspace import REVIEW, event, is_superseded, last_event, receipt, reject, revision
from .part_ecn import actor_time, latest_part_ecn, record

PART_FIELDS = {"description", "unit", "location", "part_kind", "part_type"}
LINE_FIELDS = {"part_number", "item_number", "unit", "quantity", "reference", "effective_from", "effective_to"}


def _value(value):
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return "" if value is None else str(value)


def occurrences(saved):
    return [
        dict(
            line_id=line["line_id"],
            part_number=line["part_number"],
            position=i,
            item_number=line.get("item_number") or "",
            quantity=_value(line.get("quantity")),
            reference=line.get("reference") or "",
        )
        for i, line in enumerate(saved["lines"], 1)
    ]


def _point(saved, field, line_id):
    if "proposed" in saved:
        if line_id or field not in PART_FIELDS:
            reject(400, "invalid_ecn_correction")
        return dict(part_number=saved["part_number"], value=_value(saved["proposed"].get(field)))
    if not line_id:
        if field != "header_comment":
            reject(400, "invalid_ecn_correction")
        return dict(part_number=saved["parent_part_number"], value=_value(saved.get(field)))
    if field not in LINE_FIELDS:
        reject(400, "invalid_ecn_correction")
    for position, line in enumerate(saved["lines"], 1):
        if line["line_id"] == line_id:
            return dict(
                part_number=line["part_number"],
                item_number=line.get("item_number") or "",
                position=position,
                value=_value(line.get(field)),
            )
    return None


def requested(saved, items, proposal_id, actor, now):
    rows = []
    seen = set()
    for item in items:
        original = _point(saved, item.field, item.line_id)
        target = item.line_id, item.field
        if not original or target in seen or "\x00" in item.note:
            reject(400, "invalid_ecn_correction")
        seen.add(target)
        rows.append(
            dict(
                id=str(uuid4()),
                field=item.field,
                note=item.note.strip(),
                line_id=item.line_id,
                original_parent=saved.get("parent_part_number") or saved["part_number"],
                source_revision=saved.get("source_revision", ""),
                revision=saved["revision"],
                proposal_id=proposal_id,
                original=original,
                current=original,
                change="unchanged",
                open=True,
                requested_by=actor,
                requested_at=now,
                decisions=[],
            )
        )
    return rows


def _change(original, current):
    if not current:
        return "deleted"
    if original["part_number"] != current["part_number"]:
        return "replaced"
    if original.get("position") != current.get("position"):
        return "moved"
    return "changed" if original != current else "unchanged"


def track(saved, rows):
    tracked = []
    for row in rows:
        now = _point(saved, row["field"], row["line_id"])
        outcomes = row["decisions"]
        tracked.append(
            row
            | dict(current=now, change=_change(row["original"], now), open=not outcomes or outcomes[-1]["point"] != now)
        )
    return tracked


def resolve(rows, key, reason, actor, now, proposal_id):
    item = next((row for row in rows if row["id"] == key), None)
    if not item or not item["open"]:
        reject(409, "ecn_correction_changed")
    decision = dict(reason=reason.strip(), actor=actor, at=now, proposal_id=proposal_id, point=item["current"])
    return item | dict(open=False, decisions=[*item["decisions"], decision])


def bom_corrections(db, saved):
    if not saved:
        return []
    rows = {}
    for item in db.execute(
        """SELECT action,revision,details->'corrections' AS corrections
             FROM companion_service.bom_workspace_events
            WHERE parent_part_number=%s AND source_revision=%s AND revision<=%s
              AND action IN ('return_bom','resolve_correction','approve','decline_bom')
            ORDER BY saved_at,event_id""",
        (saved["parent_part_number"], saved["source_revision"], saved["revision"]),
    ):
        if item["action"] in {"approve", "decline_bom"}:
            # An older pending submission can be approved after a newer one was returned.
            # Its approval has no bearing on questions first raised on later saves.
            rows = {key: row for key, row in rows.items() if row["revision"] > item["revision"]}
            if item["revision"] != saved["revision"]:
                continue
        for row in item["corrections"] or ():
            rows[row["id"]] = row
    return track(saved, rows.values())


def require_closed(rows):
    if any(row["open"] for row in rows):
        reject(409, "ecn_correction_open")


def return_bom(db, actor, q):
    from .bom_direct_release import parent_lock

    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision
    if not parent_lock(db, number) or is_superseded(db, number, series, version):
        reject()
    latest = last_event(db, number, series, version, REVIEW)
    saved = revision(db, number, series, version)
    if (
        not latest
        or latest["action"] != "submit"
        or str(latest["event_id"]) != q.submission_id
        or not saved
        or q.source_fingerprint != saved["source_fingerprint"]
    ):
        reject(409, "ecn_correction_changed")
    rows = requested(saved, q.corrections, q.submission_id, *actor_time(db, actor))
    event(
        db,
        actor,
        number,
        series,
        version,
        "return_bom",
        "preliminary",
        dict(
            reason=q.reason.strip(),
            submission_id=q.submission_id,
            corrections=rows,
            change_summary="Returned for correction",
            change_details=[r["note"] for r in rows],
        ),
    )
    return receipt(q.action, "preliminary", [number], revision=version, proposal_id=q.submission_id)


def resolve_correction(db, actor, q):
    from .bom_direct_release import parent_lock

    number, series, version = q.part_number, q.source_revision, q.expected_revision
    if not parent_lock(db, number):
        reject()
    name, now = actor_time(db, actor)
    if q.kind == "part":
        ecn = latest_part_ecn(db, number)
        if (
            series
            or not ecn
            or ecn["status"] != "submitted"
            or ecn["proposal_id"] != q.proposal_id
            or ecn["revision"] != version
        ):
            reject(409, "ecn_correction_changed")
        rows = ecn.get("corrections", [])
        updated = resolve(rows, q.correction_id, q.reason, name, now, q.proposal_id)
        record(
            db,
            actor,
            "part_ecn_resolve",
            ecn | dict(corrections=[updated if r["id"] == updated["id"] else r for r in rows]),
        )
    else:
        latest = last_event(db, number, series, version, REVIEW)
        if (
            not latest
            or latest["action"] != "submit"
            or str(latest["event_id"]) != q.proposal_id
            or is_superseded(db, number, series, version)
        ):
            reject(409, "ecn_correction_changed")
        rows = bom_corrections(db, revision(db, number, series, version))
        updated = resolve(rows, q.correction_id, q.reason, name, now, q.proposal_id)
        event(
            db,
            actor,
            number,
            series,
            version,
            "resolve_correction",
            "submitted",
            dict(
                reason=q.reason.strip(),
                submission_id=q.proposal_id,
                corrections=[updated],
                change_summary="Resolved correction",
                change_details=[updated["note"]],
            ),
        )
    return receipt(q.action, "submitted", [number], revision=version, proposal_id=q.proposal_id)

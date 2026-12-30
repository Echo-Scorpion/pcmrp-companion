"""Reviewed alternatives are evidence only. They never enter BOM lines or planning stock."""

from uuid import uuid4

from .bom_editor import _digest
from .bom_workspace import IDENTITY, last_event, reject


def _master(db, reader, number):
    source = getattr(reader, "base", reader)
    master = source.get_part(number)
    if not master or (last_event(db, number, "", 0, IDENTITY) or {}).get("status") == "retired":
        return None
    unit = source.stock_units([number]).get(number) or master.get("UOM") or ""
    if not unit.strip():
        return None
    return dict(
        description=master.get("DESCRIPT") or "",
        unit=unit,
        fingerprint=_digest([number, master.get("REV_LEVEL"), master.get("PART_ASSY"), master.get("DESCRIPT"), unit]),
    )


def _would_recurse(reader, number, path):
    """An alternative cannot itself contain the parent or another assembly on this path."""
    frontier = set(path[:-1])
    visited = set()
    while frontier:
        parent = frontier.pop()
        if number == parent:
            return True
        visited.add(parent)
        frontier.update(set(reader.copy_parents.get(parent, ())).difference(visited))
    return False


def _latest(events):
    return {r["alternative"]["proposal_id"]: r["alternative"] for r in events if "alternative" in r}


def _current(db, reader, occurrence, item):
    master = _master(db, reader, item["substitute"])
    return (
        master
        and master["fingerprint"] == item["fingerprint"]
        and not _would_recurse(reader, item["substitute"], occurrence.path)
    )


def substitute_rows(db, reader, occurrence, events, as_of):
    day = as_of.isoformat()
    for item in _latest(events).values():
        issue = ""
        if item["status"] in {"proposed", "approved"}:
            if not _current(db, reader, occurrence, item):
                issue = "Alternative changed or unavailable. Review again."
            elif not occurrence.applies(as_of) or not item["effective_from"] <= day <= (
                item["effective_to"] or "9999-12-31"
            ):
                issue = "Outside the effective dates."
        row = {k: v for k, v in item.items() if k != "fingerprint"}
        yield row | {"applies": item["status"] == "approved" and not issue, "unavailable": issue}


def _propose(db, reader, occurrence, q, name, now):
    if q.substitute in occurrence.path or _would_recurse(reader, q.substitute, occurrence.path):
        reject(409, "invalid_bom_component")
    master = _master(db, reader, q.substitute)
    if not master:
        reject(409, "invalid_bom_component")
    if not occurrence.unit or q.unit.strip().casefold() != master["unit"].strip().casefold():
        reject(409, "bom_unit_confirmation")
    if q.quantity == 0 or occurrence.line.quantity == 0 or (q.quantity < 0) != (occurrence.line.quantity < 0):
        reject(400, "invalid_bom_component")
    start = q.effective_from.isoformat()
    end = q.effective_to.isoformat() if q.effective_to else None
    if (
        (end and start > end)
        or (occurrence.first and start < occurrence.first)
        or (occurrence.last and (not end or end > occurrence.last))
    ):
        reject(409, "invalid_bom_transition")
    return dict(
        **master,
        proposal_id=str(uuid4()),
        status="proposed",
        substitute=q.substitute,
        quantity=q.quantity,
        effective_from=start,
        effective_to=end,
        proposed_by=name,
        proposed_at=now,
        reason=q.reason.strip(),
        reviewed_by=None,
        reviewed_at=None,
        review_reason=None,
    )


def _overlaps(left, right):
    return (
        left["substitute"] == right["substitute"]
        and left["effective_from"] <= (right["effective_to"] or "9999-12-31")
        and right["effective_from"] <= (left["effective_to"] or "9999-12-31")
    )


def substitute_decision(db, reader, occurrence, q, events, name, now):
    latest = _latest(events)
    if q.action == "propose_substitute":
        item = _propose(db, reader, occurrence, q, name, now)
    else:
        item = latest.get(q.proposal_id)
        expected, target = {
            "approve_substitute": ("proposed", "approved"),
            "decline_substitute": ("proposed", "declined"),
            "withdraw_substitute": ("approved", "withdrawn"),
        }[q.action]
        if not item or item["status"] != expected:
            reject(409, "invalid_bom_transition")
        if target == "approved":
            if not _current(db, reader, occurrence, item):
                reject()
            if any(r["status"] == "approved" and _overlaps(r, item) for r in latest.values()):
                reject(409, "invalid_bom_transition")
        item = item | dict(status=target, reviewed_by=name, reviewed_at=now, review_reason=q.reason.strip())
    description = (
        f"{item['status'].capitalize()} {item['substitute']} · {item['quantity']:g} {item['unit']} per parent "
        f"· {item['effective_from']} – {item['effective_to'] or 'ongoing'}"
    )
    return item["proposal_id"], description, {"alternative": item}

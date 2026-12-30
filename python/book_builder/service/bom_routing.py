"""Native parent routing comments, kept separately from revision notes and component references."""

import json

from pcmrp.routing_comments import EMPTY_SLOTS


def slots(source):
    if not source or source["state"] != "available":
        return None
    return source["records"][0] if source["records"] else list(EMPTY_SLOTS)


def saved_details(db, number, series, version):
    row = db.execute(
        "SELECT details FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
        "AND source_revision=%s AND revision<=%s AND action='routing_comments' "
        "ORDER BY revision DESC,saved_at DESC,event_id DESC LIMIT 1",
        (number, series, version),
    ).fetchone()
    return row["details"] if row else {}


def saved_edit(db, number, series, version):
    return saved_details(db, number, series, version).get("routing_edit")


def historical_slots(db, number, series, row):
    edit = saved_edit(db, number, series, row["revision"])
    return edit["slots"] if edit else slots(row["source"].get("source_routing"))


def merge_slots(base, mine, theirs, conflicts):
    merged = []
    for n, (old, ours, current) in enumerate(zip(base, mine, theirs, strict=True), 1):
        if ours != old and current != old and ours != current:
            conflicts.append(
                dict(
                    line_id="routing",
                    field=f"COMMENT{n}",
                    base=json.dumps(old),
                    mine=json.dumps(ours),
                    theirs=json.dumps(current),
                )
            )
        merged.append(current if ours == old else ours)
    return merged


def merge_routing(db, query, header, latest, conflicts):
    from .bom_workspace import reject

    number, series = query.parent_part_number, query.source_revision
    source = header["source_routing"]
    current = slots(source)
    previous = saved_details(db, number, series, latest["revision"]) if latest else {}
    saved = previous.get("routing_edit")
    ours = query.routing_edit
    if not ours and "routing_edit" not in query.model_fields_set:
        return saved
    if not ours:
        return None
    if current is None:
        reject(409, "stale_bom")
    base = query.base_routing
    saved_base = previous.get("base_slots")
    if base is None:
        if ours.expected_fingerprint != source["fingerprint"]:
            reject(409, "stale_bom")
        base = current
    other = saved["slots"] if saved else current
    merged = merge_slots(base, ours.slots, other, conflicts)
    if saved and saved["expected_fingerprint"] != source["fingerprint"] and saved_base is not None:
        merged = merge_slots(saved_base, merged, current, conflicts)
    return {"expected_fingerprint": source["fingerprint"], "slots": merged}


def expected_routing(source, edit):
    if not edit:
        return source if source and source["state"] != "unavailable" else None
    from .bom_workspace import reject

    if not source or source["state"] != "available" or source["fingerprint"] != edit["expected_fingerprint"]:
        reject(409, "stale_bom")
    return {"state": "available", "records": [edit["slots"]]}


def routing_discrepancies(expected, actual):
    if not expected:
        return ()
    if actual["state"] == "unavailable":
        return ("routing.unavailable",)
    records = expected["records"]
    if records == actual["records"]:
        return ()
    if actual["state"] == "ambiguous" or len(records) > 1:
        return ("routing.ambiguous",)
    if len(records) != len(actual["records"]):
        return ("routing.record",)
    return tuple(
        f"routing.COMMENT{i}"
        for i, (left, right) in enumerate(zip(records[0], actual["records"][0], strict=True), 1)
        if left != right
    )

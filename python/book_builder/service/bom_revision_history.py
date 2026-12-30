"""Operator-visible revision numbers and audit descriptions derived from retained BOM snapshots."""

from collections import Counter, defaultdict
from functools import lru_cache
from time import monotonic

from . import account_directory
from .bom_compare import differences
from .users import current_account_name


class RevisionLabels:
    """Replay saves and approvals per part in time order. Storage keys stay opaque and immutable."""

    def __init__(self, db, parents):
        self._drafts = {}
        self._approvals = defaultdict(list)
        parents = sorted(set(parents))
        if not parents:
            return
        rows = db.execute(
            """
            SELECT parent_part_number,source_revision,revision,saved_at,false AS approval,NULL::uuid AS event_id
            FROM companion_service.preliminary_bom_revisions WHERE parent_part_number=ANY(%s)
            UNION ALL
            SELECT parent_part_number,source_revision,revision,saved_at,true,event_id
            FROM companion_service.bom_workspace_events WHERE parent_part_number=ANY(%s) AND action='approve'
            ORDER BY parent_part_number,saved_at,approval,source_revision,revision,event_id
            """,
            (parents, parents),
        )
        previous_parent = None
        for row in rows:
            parent = row["parent_part_number"]
            if parent != previous_parent:
                major = minor = 0
                previous_parent = parent
            key = parent, row["source_revision"], row["revision"]
            if row["approval"]:
                major += 1
                minor = 0
                self._approvals[key].append((row["saved_at"], str(major)))
            else:
                minor += 1
                self._drafts[key] = f"{major}.{minor}"

    def current(self, parent, series, revision):
        return self.at(parent, series, revision, None)

    def at(self, parent, series, revision, when):
        key = parent, series, revision
        for approved_at, label in reversed(self._approvals.get(key, ())):
            if when is None or approved_at <= when:
                return label
        return self._drafts.get(key, "")


def actor_display_name(sid, account_name=None, role=None):
    # A read-only Windows lookup may span a domain. Repeated history rows should share it.
    return _account_label(sid, account_name, int(monotonic() // 300))


@lru_cache(maxsize=256)
def _account_label(sid, stored_name, _period):
    account = current_account_name(sid, allow_unavailable=True)
    if account:
        full = account_directory.employee_display_name(sid, account)
        if full and not full.upper().startswith("S-1-"):
            return full
    account = account or stored_name or ""
    name = account.rsplit("\\", 1)[-1].strip()
    if name and name != sid and not name.upper().startswith("S-1-"):
        return name
    return "Account name unavailable"


def _brief(value):
    if value is None or value == "":
        return "none"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    value = str(value)
    return value if len(value) <= 100 else value[:99] + "…"


_FIELDS = {
    "part_number": "part",
    "quantity": "quantity",
    "item_number": "item number",
    "reference": "instructions",
    "effective_from": "effective from",
    "effective_to": "effective through",
}


def summarize_changes(before, after, before_comment, after_comment):
    """Summarize retained occurrence changes; cap examples so catalog-sized edits remain readable."""
    changes = differences(before, after)
    counts = Counter(r["change"] for r in changes)
    summary = [f"{counts[k]} {k}" for k in ("added", "removed", "modified", "moved") if counts[k]]
    details = []
    for row in changes[:12]:
        old, new = row["before"], row["after"]
        line = new or old
        item = line["item_number"]
        subject = line["part_number"] + (f" (item {item})" if item else "")
        if old is None or new is None:
            details.append(f"{row['change'].capitalize()} {subject}, quantity {_brief(line['quantity'])}")
            continue
        edits = []
        for field in row["fields"]:
            if field == "position":
                edits.append(f"position {row['before_index'] + 1} → {row['after_index'] + 1}")
            elif field in _FIELDS:
                edits.append(f"{_FIELDS[field]} {_brief(old[field])} → {_brief(new[field])}")
        details.append(f"{subject} · " + ", ".join(edits))
    if len(changes) > len(details):
        details.append(f"{len(changes) - len(details)} more component changes")
    if (before_comment or "") != (after_comment or ""):
        summary.append("revision note changed")
        details.append(f"Revision note changed from {_brief(before_comment)} to {_brief(after_comment)}")
    return ", ".join(summary) or "Component list and revision note unchanged", tuple(details)


def saved_changes(current, previous):
    base = current["source"]
    summary, details = summarize_changes(
        previous["lines"] if previous else base["source_lines"],
        current["lines"],
        previous["header_comment"] if previous else base.get("source_comment"),
        current["header_comment"],
    )
    if base.get("new_design") and previous:
        prior = previous.get("source", {}).get("description")
        if prior is not None and prior != base.get("description"):
            summary = (summary + ", " if details else "") + "assembly description changed"
            details += (f"Assembly description changed from {_brief(prior)} to {_brief(base['description'])}",)
    return summary, details


def historical_save_changes(db, parent, keys):
    """Old snapshots predate annotations. Only load the saved rows requested on this history page."""
    if not keys:
        return {}
    series, versions = zip(*keys, strict=True)
    rows = db.execute(
        """
        SELECT r.source_revision,r.revision,r.source,r.lines,r.header_comment,
               p.lines AS previous_lines,p.header_comment AS previous_comment,p.source->>'description' AS previous_description
        FROM unnest(%s::text[],%s::integer[]) k(source_revision,revision)
        JOIN companion_service.preliminary_bom_revisions r USING(source_revision,revision)
        LEFT JOIN companion_service.preliminary_bom_revisions p ON p.parent_part_number=r.parent_part_number
            AND p.source_revision=r.source_revision AND p.revision=r.revision-1
        WHERE r.parent_part_number=%s
        """,
        (list(series), list(versions), parent),
    )
    return {
        (r["source_revision"], r["revision"]): saved_changes(
            r,
            {
                "lines": r["previous_lines"],
                "header_comment": r["previous_comment"],
                "source": {"description": r["previous_description"]},
            }
            if r["previous_lines"] is not None
            else None,
        )
        for r in rows
    }


_ACTIONS = {
    "submit": "Submitted the saved BOM for review",
    "approve": "Approved the proposed BOM",
    "verify": "Verified the approved BOM against pc/MRP",
    "retire_bom": "Retired the BOM revision",
    "recall_bom": "Returned the retired BOM revision to Preliminary",
    "readback_mismatch": "The pc/MRP readback differed from the approved revision",
    "retire_part": "Retired the part number",
    "request_part": "Requested a new part number",
    "recall_part": "Restored the part number",
    "apply": "Applied the reviewed bulk change",
    "reverse": "Reversed the bulk change",
    "release_queued": "Requested a direct release to pc/MRP",
}


def describe_event(action, data):
    if action == "create_bom":
        return "Created a new assembly BOM", [data["description"]] if data.get("description") else []
    if action == "create_first_bom":
        return "Started the first BOM for an existing inventory item", (
            ["Approval will change the item from Part to Assembly"] if data["before"]["part_kind"] == "P" else []
        )
    if action == "routing_comments":
        changed = data.get("changed_slots") or []
        return (
            f"Changed {len(changed)} pc/MRP comment fields" if changed else "Saved pc/MRP comments",
            ["Changed comment fields " + ", ".join(map(str, changed))] if changed else [],
        )
    if action in ("clone", "link_variant", "duplicate"):
        verb = {"clone": "Copied branch", "link_variant": "Replaced branch", "duplicate": "Duplicated assembly"}[action]
        return f"{verb} {data.get('from_part', '')} → {data.get('variant', '')}", []
    if action == "describe_design":
        return "Changed the new assembly description", [data["description"]] if data.get("description") else []
    if action == "copy" and (origin := data.get("copy_origin")):
        return f"Copied {len(origin['selected_line_ids'])} components from {origin['source_part_number']}", []
    if action == "release_result":
        return "pc/MRP release " + str(data.get("outcome") or "checked").replace("_", " "), []
    return _ACTIONS.get(action, action.replace("_", " ").capitalize()), []

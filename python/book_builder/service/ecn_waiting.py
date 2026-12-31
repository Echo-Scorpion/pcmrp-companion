"""Queue only outstanding component dependencies. Never manufacture a submission or approval."""

from datetime import datetime

from .bom_active import ACTIVE_BOMS
from .bom_component_ecns import _part_requests, current_requirements
from .bom_revision_history import RevisionLabels


def waiting_role(item):
    if item["status"] in {"verified", "declined"}:
        return None
    labels = []
    for blocker in item.get("dependencies", ()):
        if blocker["requirement"] == "changed" or blocker.get("status") == "preliminary":
            label = "Engineering editor"
        elif blocker["requirement"] == "capture":
            label = "Source capture"
        elif blocker.get("status") == "approved":
            label = "Release operator"
        else:
            label = "Engineering approver"
        if label not in labels:
            labels.append(label)
    if labels:
        return " / ".join(labels)
    return "Engineering approver" if item["status"] == "submitted" else "Release operator"


def order_queue(items, stage, order):
    def key(item):
        waiting = order == "actionable" and bool(item.get("dependencies"))
        when = item.get("declined_at") or item.get("verified_at") or item.get("waiting_since") or item["submitted_at"]
        if not order and not item.get("verified_at") and not item.get("declined_at"):
            when = item["submitted_at"]
        return waiting, datetime.fromisoformat(when), item["proposal_id"], item.get("part_number", "")

    items.sort(key=key, reverse=stage in {"verified", "declined"} or order == "newest")


def child_bom_index(items):
    """Reuse the queue's active submissions and approvals before filtering or pagination."""
    children = {}
    for item in items:
        if item["kind"] != "bom" or item["status"] not in ("submitted", "approved", "verified"):
            continue
        key = (item["part_number"], item["source_revision"], "capture" if item["status"] == "verified" else "approval")
        # A newer unapproved edit doesn't supersede a release-ready revision.
        rank = item["status"] == "approved", item["revision"]
        if key not in children or rank > children[key][0]:
            children[key] = rank, item
    return {key: row for key, (_, row) in children.items()}


def child_bom_dependency(index, child, series, requirement):
    dependency = dict(part_number=child, kind="bom", requirement=requirement, proposal_id=None, status=None)
    if requirement == "changed":
        return dependency
    item = index.get((child, series, requirement))
    if item is None:
        dependency["status"] = "verified" if requirement == "capture" else "preliminary"
        return dependency
    return dependency | dict(
        status=item["status"],
        proposal_id=item["proposal_id"],
        bom_target=dict(parent_part_number=child, source_revision=series, revision=item["revision"]),
    )


def waiting_boms(db, reader, queue_items):
    from .bom_workspace import REVIEW

    boms = child_bom_index(queue_items)
    pending = db.execute(
        f"""WITH latest AS (
              SELECT DISTINCT ON(parent_part_number,source_revision)
                     parent_part_number,source_revision,revision,saved_at,lines,source->>'description' AS description
                FROM {ACTIVE_BOMS}
               ORDER BY parent_part_number,source_revision,revision DESC
           )
           SELECT d.* FROM latest d
           LEFT JOIN LATERAL (
             SELECT status FROM companion_service.bom_workspace_events
              WHERE (parent_part_number,source_revision,revision)=(d.parent_part_number,d.source_revision,d.revision)
                AND action=ANY(%s)
              ORDER BY saved_at DESC,event_id DESC LIMIT 1
           ) lifecycle ON true
           WHERE coalesce(lifecycle.status,'preliminary')='preliminary'
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) l WHERE l->'component_request'->>'kind' IN ('part','bom'))""",
        (list(REVIEW),),
    ).fetchall()
    labels = RevisionLabels(db, [row["parent_part_number"] for row in pending])
    children = {
        line["part_number"]
        for row in pending
        for line in row["lines"]
        if (line.get("component_request") or {}).get("kind") == "part"
    }
    parts = _part_requests(db, sorted(children))
    for row in pending:
        number, series, version = row["parent_part_number"], row["source_revision"], row["revision"]
        if series != ((reader.get_part(number) or {}).get("REV_LEVEL") or ""):
            continue
        requests = {
            line["part_number"]: line["component_request"] for line in row["lines"] if line.get("component_request")
        }
        dependencies = []
        for child, requirement in current_requirements(db, reader, row["lines"]).items():
            if not requirement:
                continue
            ref = requests[child]
            if ref["kind"] == "bom":
                child_series = (reader.get_part(child) or {}).get("REV_LEVEL") or ""
                dependencies.append(child_bom_dependency(boms, child, child_series, requirement))
                continue
            ecn = parts.get(child, {})
            status = ecn.get("status") if ref.get("proposal_id") == ecn.get("proposal_id") else None
            dependencies.append(
                dict(
                    part_number=child,
                    kind=ref["kind"],
                    proposal_id=ref.get("proposal_id"),
                    requirement=requirement,
                    status=status,
                )
            )
        if dependencies:
            yield dict(
                kind="bom",
                part_number=number,
                source_revision=series,
                revision=version,
                revision_label=labels.current(number, series, version),
                description=row["description"] or "",
                status="preliminary",
                proposal_id="",
                reason="",
                submitted_by="",
                submitted_at="",
                waiting_since=row["saved_at"].isoformat(),
                dependencies=dependencies,
            )

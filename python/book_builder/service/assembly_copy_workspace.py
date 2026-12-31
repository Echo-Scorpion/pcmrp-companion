"""One append-only copy proposal and one review, separate from single-parent release events."""

import json
from uuid import uuid4

from pcmrp.search import SearchQuery

from .assembly_copy import approval_hash, copy_source, current_candidates, plan_copy
from .assembly_copy_values import CopyBranch, SaveCopy
from .bom_direct_release import parent_lock
from .bom_workspace import BomProblem, event, receipt, reject
from .part_ecn import actor_time, number_conflicts, validate_text
from .store import StoreConflict

# Leave room in the 17 MiB desktop response for status, review notes and the signed context.
MAX_COPY_BYTES = 16 * 1024 * 1024


def _reopenable(document):
    # Match bounded_http's compact ASCII JSON without allocating a second full copy.
    remaining = MAX_COPY_BYTES
    for chunk in json.JSONEncoder(separators=(",", ":"), allow_nan=False).iterencode(document):
        remaining -= len(chunk)
        if remaining < 0:
            reject(409, "bom_analysis_limit")
    return document


# The state row serializes new reservations with other Engineering commands.
# Number checks must consider the current version only, so renumbering frees an old choice.
_CURRENT = """
 SELECT DISTINCT ON (details->'summary'->>'proposal_id')
        details->'summary' AS summary, details->'numbers' AS numbers
   FROM companion_service.bom_workspace_events
  WHERE left(action,5)='copy_'
  ORDER BY details->'summary'->>'proposal_id', (details->>'sequence')::int DESC
"""


def summaries(db, matcher=None):
    for row in db.execute(_CURRENT):
        summary = row["summary"]
        if summary["status"] in {"discarded", "declined"}:
            continue
        if matcher is None or matcher.matches(
            *row["numbers"],
            summary["description"],
            summary["source_part_number"],
            summary["saved_by"],
            summary["status"],
        ):
            yield summary


def load_copy(db, proposal_id):
    row = db.execute(
        """SELECT details FROM companion_service.bom_workspace_events
           WHERE left(action,5)='copy_' AND details->'summary'->>'proposal_id'=%s
           ORDER BY (details->>'sequence')::int DESC LIMIT 1""",
        (proposal_id,),
    ).fetchone()
    if not row or row["details"]["summary"]["status"] in {"discarded", "declined"}:
        reject(404, "not_found")
    record = row["details"]
    if "plan" not in record:
        # An approval references its immutable save. Do not store another complete family at each transition.
        saved = db.execute(
            """SELECT details->'plan' AS plan FROM companion_service.bom_workspace_events
               WHERE parent_part_number=%s AND revision=%s AND action='copy_save'
                 AND details->'summary'->>'proposal_id'=%s""",
            (record["summary"]["root_part_number"], record["summary"]["revision"], proposal_id),
        ).fetchone()
        record["plan"] = saved["plan"]
    return record


def read_copy(db, reader, q):
    if q.action == "copy_source":
        return _reopenable(copy_source(reader, q.source_part_number))
    if q.action == "copy_numbers":
        return dict(action=q.action, conflicts=number_conflicts_for_bom(db, reader, list(q.numbers), q.proposal_id))
    if q.action == "copy_detail":
        record = load_copy(db, q.proposal_id)
        result = record["summary"] | record["plan"] | {"serial_link": record.get("serial_link")}
        try:
            current = copy_source(reader, result["source_part_number"])
            current_candidates(reader, ((e["replacement"], e["replacement_fingerprint"]) for e in result["changes"]))
            changed = (
                current["source_fingerprint"] != result["source"]["source_fingerprint"]
                or approval_hash(reader, result["mode"], result["serial_number"], record["plan"])
                != result["content_hash"]
            )
        except (BomProblem, StoreConflict):
            changed = True
        conflicts = (
            []
            if result["status"] == "approved"
            else number_conflicts_for_bom(db, reader, record["numbers"], q.proposal_id)
        )
        return dict(action=q.action, proposal=result, source_changed=changed, conflicts=conflicts)
    matches = list(summaries(db, SearchQuery(q.query)))
    matches.sort(key=lambda item: (item["saved_at"], item["proposal_id"]), reverse=True)
    return dict(action=q.action, total=len(matches), rows=matches[q.offset : q.offset + q.limit])


def reserved_numbers(db, numbers, except_id=None):
    """Exclude only the current draft's own reservations while it is being revised."""
    held = set()
    for row in db.execute(
        f"SELECT numbers FROM ({_CURRENT}) c WHERE numbers ?| %s AND summary->>'status' NOT IN ('discarded','declined') "
        "AND (summary->>'proposal_id') IS DISTINCT FROM %s",
        (list(numbers), except_id),
    ):
        held.update(row["numbers"])
    return held.intersection(numbers)


def number_conflicts_for_bom(db, reader, numbers, proposal_id=None, *, accepted_offer=None):
    """Check manual destinations against retained references, designs and other requests."""
    for number in numbers:
        validate_text(number, 31, True)
    taken = number_conflicts(db, reader, numbers, proposal_id=proposal_id, accepted_offer=accepted_offer)
    # A missing PARTMAST does not free an existing BOM reference or a routing header.
    return [n for n in numbers if n in taken or n in reader.copy_parents or reader.routing(n)["records"]]


def _reserve(db, reader, numbers, proposal_id):
    for number in sorted(numbers):
        if not parent_lock(db, number):
            reject()
    if number_conflicts_for_bom(db, reader, numbers, proposal_id):
        reject(409, "bom_number_exists")


def _record(db, actor, action, details):
    summary = details["summary"]
    event(
        db,
        actor,
        summary["root_part_number"],
        "",
        summary["revision"],
        "copy_" + action.removesuffix("_copy"),
        summary["status"],
        details,
    )
    return receipt(
        action, summary["status"], details["numbers"], revision=summary["revision"], proposal_id=summary["proposal_id"]
    )


def save_copy(db, reader, actor, q):
    previous = load_copy(db, q.proposal_id) if q.proposal_id else None
    last = previous["summary"] if previous else None
    if q.expected_revision != (last["revision"] if last else 0):
        reject()
    if last and last["status"] != "preliminary":
        reject(409, "invalid_bom_transition")
    if q.action == "discard_copy":
        return _record(
            db,
            actor,
            q.action,
            dict(
                sequence=previous["sequence"] + 1,
                summary=last | {"status": "discarded"},
                numbers=previous["numbers"],
                reason=q.reason,
            ),
        )
    if last and (last["mode"] != q.mode or last["source_part_number"] != q.source_part_number):
        reject(409, "invalid_bom_transition")
    plan = _reopenable(plan_copy(db, reader, actor, q))
    numbers = [branch["new_part_number"] for branch in plan["branches"]]
    _reserve(db, reader, numbers, q.proposal_id)
    name, now = actor_time(db, actor)
    summary = dict(
        proposal_id=q.proposal_id or str(uuid4()),
        status="preliminary",
        revision=q.expected_revision + 1,
        content_hash=approval_hash(reader, q.mode, q.serial_number, plan),
        source_revision=plan["source"]["assemblies"][0]["revision"],
        source_part_number=q.source_part_number,
        mode=q.mode,
        serial_number=q.serial_number,
        root_part_number=numbers[-1],
        description=plan["branches"][-1]["description"],
        branch_count=len(numbers),
        saved_by=name,
        saved_at=now,
    )
    record = dict(sequence=previous["sequence"] + 1 if previous else 1, summary=summary, numbers=numbers, plan=plan)
    return _record(db, actor, q.action, record)


def validate_plan(db, reader, actor, summary, plan):
    command = dict(
        action="save_copy",
        expected_revision=summary["revision"],
        proposal_id=summary["proposal_id"],
        source_part_number=summary["source_part_number"],
        source_fingerprint=plan["source"]["source_fingerprint"],
        mode=summary["mode"],
        serial_number=summary["serial_number"],
        branches=[{field: b[field] for field in CopyBranch.model_fields} for b in plan["branches"]],
        changes=plan["changes"],
    )
    current = plan_copy(db, reader, actor, SaveCopy.model_validate_json(json.dumps(command)))
    if (
        current != plan
        or approval_hash(reader, summary["mode"], summary["serial_number"], current) != summary["content_hash"]
    ):
        reject()


def review_copy(db, reader, actor, q):
    record = load_copy(db, q.proposal_id)
    summary = record["summary"]
    submitting = q.action == "submit_copy"
    if (
        q.expected_revision != summary["revision"]
        or q.content_hash != summary["content_hash"]
        or summary["status"] != ("preliminary" if submitting else "submitted")
        or not submitting
        and q.submission_id != summary["submission_id"]
    ):
        reject()
    plan = record.pop("plan")
    record["sequence"] += 1
    name, now = actor_time(db, actor)
    if q.action == "decline_copy":
        from .ecn_declines import decline_copy

        return decline_copy(db, actor, q, record, name, now)
    if q.action == "return_copy":
        # Returning for correction is still possible after a collision or a new capture.
        summary.update(
            status="preliminary",
            review_note=q.reason,
            reviewed_at=now,
            reviewed_by=name,
            submission_id=None,
            submitted_by=None,
            submitted_at=None,
        )
        return _record(db, actor, q.action, record)

    validate_plan(db, reader, actor, summary, plan)
    _reserve(db, reader, record["numbers"], q.proposal_id)
    serial = summary["serial_number"]
    if serial and any(
        item["proposal_id"] != q.proposal_id
        and item["serial_number"] == serial
        and item["status"] in ("submitted", "approved")
        for item in summaries(db)
    ):
        reject(409, "bom_in_use")
    if submitting:
        summary.update(
            status="submitted",
            submission_id=str(uuid4()),
            submitted_by=name,
            submitted_at=now,
            reason=q.reason,
            review_note="",
            reviewed_at=None,
            reviewed_by=None,
        )
    else:
        summary.update(status="approved", review_note=q.reason, reviewed_at=now, reviewed_by=name)
        if serial:
            # Companion Engineering only. This is neither a native assignment nor a delivery request.
            record["serial_link"] = dict(serial_number=serial, root_part_number=summary["root_part_number"])
    return _record(db, actor, q.action, record)

"""Shared Engineering item master proposals. Every saved version and transition is immutable."""

from datetime import UTC, datetime
from uuid import UUID, uuid4, uuid5

from pcmrp.search import SearchQuery

from .bom_active import ACTIVE_BOMS, part_saved_through, reusable_design_numbers
from .bom_editor import _digest
from .bom_revision_history import actor_display_name
from .bom_workspace import event, receipt, reject
from .policy import Classification, ClassifyParts, PolicyService
from .users import authorize_permission

EVENT_TABLE = "companion_service.bom_workspace_events"


def latest_part_ecn(db, number, proposal_id=None):
    args = [number]
    guard = ""
    if proposal_id is not None:
        guard = " AND details->'ecn'->>'proposal_id'=%s"
        args.append(str(proposal_id))
    row = db.execute(
        f"SELECT details->'ecn' AS ecn FROM {EVENT_TABLE} WHERE parent_part_number=%s AND left(action,9)='part_ecn_'"
        + guard
        + " ORDER BY revision DESC,saved_at DESC,event_id DESC LIMIT 1",
        args,
    ).fetchone()
    if not row or (proposal_id is None and row["ecn"]["status"] == "declined"):
        return None
    return row["ecn"]


def list_part_ecns(db, q):
    if q.stage == "verified":
        rows = db.execute(f"SELECT details->'ecn' AS ecn FROM {EVENT_TABLE} WHERE action='part_ecn_verify'")
    else:
        rows = db.execute(
            f"SELECT DISTINCT ON (parent_part_number) details->'ecn' AS ecn FROM {EVENT_TABLE} "
            "WHERE left(action,9)='part_ecn_' ORDER BY parent_part_number,revision DESC,saved_at DESC,event_id DESC"
        )
    matcher = SearchQuery(q.query)
    items = [
        row["ecn"]
        for row in rows
        if row["ecn"]["status"] != "declined"
        and (not q.stage or row["ecn"]["status"] == q.stage)
        and matcher.matches(row["ecn"]["part_number"], row["ecn"]["proposed"]["description"], row["ecn"]["reason"])
    ]
    items.sort(key=lambda e: (e["submitted_at"] or e["saved_at"], e["part_number"]), reverse=True)
    return dict(action="part_ecns", rows=items[q.offset : q.offset + q.limit], total=len(items))


def validate_text(value, width, required=False):
    try:
        if (required and not value.strip()) or any(ord(c) < 32 or 127 <= ord(c) < 160 for c in value):
            raise ValueError()
        if len(value.encode("cp1252")) > width:
            raise ValueError()
    except (ValueError, UnicodeError):
        reject(400, "invalid_design_identity")
    return value.strip()


def source_master(reader, number):
    base = getattr(reader, "base", reader)
    row = base.get_part(number)
    if not row:
        return None, _digest([number, None])
    fields = dict(
        description=(row.get("DESCRIPT") or "").rstrip(),
        location=(row.get("LOCATE") or "").rstrip(),
        unit=base.master_units.get(number, (row.get("UOM") or "").rstrip()),
        part_kind=(row.get("PART_ASSY") or "").strip(),
        part_type=base.categories.get(number) or "",
    )
    if fields["part_kind"] not in ("P", "A"):
        reject(409, "invalid_design_identity")
    return fields, _digest([number, row.get("REV_LEVEL") or "", fields])


def category_change(before, fields):
    return fields["part_type"] != ((before or {}).get("part_type") or "")


def check_category(db, reader, actor, before, fields):
    if not category_change(before, fields):
        return
    name = fields["part_type"]
    authorize_permission(db, actor, "assign_part_types")
    if not name or name not in {row.name for row in reader.policy.part_types}:
        reject(400, "invalid_design_identity")


def publish_category(db, state, actor, operation, number, before, fields):
    if not category_change(before, fields):
        return
    command = ClassifyParts(
        command_id=uuid5(UUID(str(operation)), "assign-part-type"),
        expected_revision=state["policy_revision"],
        parts=(Classification(part_number=number, ticket_type=fields["part_type"]),),
    )
    result = PolicyService.commit_change(db, state, actor, "classify_parts", command)
    if result.status != "applied":
        reject(409, "invalid_bom_transition")


def actor_time(db, actor):
    row = db.execute(
        "SELECT account_name,clock_timestamp() AS at FROM companion_service.principals WHERE sid=%s", (actor.sid,)
    ).fetchone()
    return actor_display_name(actor.sid, row["account_name"]), row["at"].isoformat()


def part_receipt(action, ecn):
    return receipt(
        action,
        ecn["release_outcome"] if action == "release_part" else ecn["status"],
        [ecn["part_number"]],
        revision=ecn["revision"],
        proposal_id=ecn["proposal_id"],
        operation_id=ecn["operation_id"],
    )


def record(db, actor, action, ecn, **details):
    event(db, actor, ecn["part_number"], "", ecn["revision"], action, ecn["status"], {"ecn": ecn, **details})


def part_base_matches(reader, ecn):
    number = ecn["part_number"]
    current, fingerprint = source_master(reader, number)
    if current != ecn["before"]:
        return False
    if ecn["source_part_number"] and ecn["source_part_number"] != number:
        _, fingerprint = source_master(reader, ecn["source_part_number"])
    return fingerprint == ecn["source_fingerprint"]


def check_part_base(reader, ecn):
    if not part_base_matches(reader, ecn):
        reject()


def number_conflicts(db, reader, numbers, *, resuming=False, proposal_id=None, accepted_offer=None):
    from .assembly_copy_workspace import reserved_numbers

    used = {n for n in numbers if n in reader.parts}
    used.update(reader.parents_with_components(numbers))
    used.update(reserved_numbers(db, numbers, proposal_id))
    released = reusable_design_numbers(db, numbers)
    for row in db.execute(
        f"SELECT parent_part_number FROM {EVENT_TABLE} e WHERE parent_part_number=ANY(%s) AND left(action,5)<>'copy_' "
        "AND NOT (e.parent_part_number=ANY(%s) AND e.source_revision='' "
        "AND action IN ('create_bom','duplicate','describe_design','save_annotation','routing_comments',"
        "'copy','submit','return_bom','resolve_correction','decline_bom')) "
        "AND (left(action,9)<>'part_ecn_' OR NOT EXISTS ("
        f"SELECT 1 FROM {EVENT_TABLE} closed WHERE closed.parent_part_number=e.parent_part_number "
        "AND closed.action='part_ecn_decline' AND closed.revision>=e.revision "
        "AND closed.details->'ecn'->>'mode' IN ('create','duplicate'))) "
        "AND (%s=false OR left(action,9)<>'part_ecn_') "
        "AND (action <> 'number_offer' OR ((details->>'expires_at')::timestamptz > clock_timestamp() "
        "AND (details->>'offer_id') IS DISTINCT FROM %s)) "
        f"UNION SELECT parent_part_number FROM {ACTIVE_BOMS} WHERE parent_part_number=ANY(%s)",
        (numbers, released, resuming, accepted_offer, numbers),
    ):
        used.add(row["parent_part_number"])
    return used


def check_available_number(db, reader, number, *, resuming=False):
    if number_conflicts(db, reader, [number], resuming=resuming):
        reject(409, "bom_number_exists")


def check_proposal_source(previous, q, fingerprint):
    if (q.mode != "create" or q.source_fingerprint) and q.source_fingerprint != fingerprint:
        reject()
    stale = previous and previous["status"] == "preliminary" and previous["source_fingerprint"] != fingerprint
    if stale:
        if q.mode != "edit" or q.rebase_from != previous["proposal_id"]:
            reject()
        if not q.decision:
            reject(409, "part_review_required")
    elif q.rebase_from:
        reject()


def change_part(db, reader, actor, q):
    from .assembly_copy_reservations import copy_in_flight
    from .bom_direct_release import parent_lock

    if not parent_lock(db, q.part_number) or copy_in_flight(db, [q.part_number]):
        reject()
    previous = latest_part_ecn(db, q.part_number)
    if (previous or {}).get("revision", 0) != q.expected_revision:
        reject()
    if q.action == "return_part":
        return return_part(db, reader, actor, q, previous)
    if q.action != "save_part":
        return advance_part(db, reader, actor, q, previous)

    number = validate_text(q.part_number, 31, True)
    previous_status = (previous or {}).get("status")
    if previous_status in ("submitted", "approved"):
        reject(409, "invalid_bom_transition")
    if previous_status == "preliminary" and (
        previous["mode"] != q.mode or previous["source_part_number"] != q.source_part_number
    ):
        reject()
    before, fingerprint = source_master(reader, number)
    if previous_status == "verified" and official_fields(before) != official_fields(previous["proposed"]):
        snapshot = db.execute(
            "SELECT g.captured_at FROM companion_service.state s JOIN companion_service.source_generations g "
            "ON g.generation_id=s.active_generation WHERE s.singleton"
        ).fetchone()
        captured = datetime.fromisoformat(snapshot["captured_at"]) if snapshot else None
        if not captured or not datetime.fromisoformat(previous["verified_at"]) < captured <= datetime.now(UTC):
            reject(409, "bom_capture_pending")
    if q.mode == "edit":
        if not before or q.source_part_number not in (None, number):
            reject(400, "invalid_design_identity")
        from .bom_workspace import IDENTITY, last_event

        if (last_event(db, number, "", 0, IDENTITY) or {}).get("status") == "retired":
            reject(409, "invalid_bom_transition")
    else:
        check_available_number(db, reader, number, resuming=previous_status == "preliminary")
    if q.mode == "duplicate":
        if not q.source_part_number or number == q.source_part_number:
            reject(400, "invalid_design_identity")
        original, fingerprint = source_master(reader, q.source_part_number)
        if not original:
            reject(404, "not_found")
    if q.mode == "create" and q.source_part_number:
        reject(400, "invalid_design_identity")
    check_proposal_source(previous, q, fingerprint)
    fields = q.fields.model_dump()
    for key, width in (("description", 90), ("unit", 6), ("location", 6)):
        if not before or fields[key] != before[key] or key == "description" and not fields[key].strip():
            fields[key] = validate_text(fields[key], width, key == "description")
    check_category(db, reader, actor, before, fields)
    if before == fields:
        reject(400, "invalid_bom_transition")
    from .part_review import save_review

    review, supplier_match = save_review(db, reader, actor, q, fields, before)
    name, now = actor_time(db, actor)
    high = part_saved_through(db, number)
    ecn = dict(
        part_number=number,
        mode=q.mode,
        source_part_number=q.source_part_number,
        source_fingerprint=fingerprint,
        revision=high + 1,
        status="preliminary",
        proposal_id=str(uuid4()),
        reason="",
        actor_name=name,
        saved_at=now,
        before=before,
        proposed=fields,
        submitted_by=None,
        submitted_at=None,
        approved_by=None,
        approved_at=None,
        verified_at=None,
        operation_id=None,
        release_outcome=None,
    )
    if review:
        ecn["review"] = review
    if previous_status == "preliminary" and (q.rebase_from or previous.get("rebased_from")):
        ecn["rebased_from"] = q.rebase_from or previous["rebased_from"]
    if previous_status == "preliminary" and previous.get("corrections"):
        from .ecn_corrections import track

        ecn["corrections"] = track(ecn, previous["corrections"])
    record(db, actor, "part_ecn_save", ecn, supplier_match=supplier_match)
    result = part_receipt(q.action, ecn)
    if high > q.expected_revision:
        result["declined_through"] = high
    return result


def advance_part(db, reader, actor, q, previous):
    if not previous or q.action not in ("submit_part", "approve_part"):
        reject(409, "invalid_bom_transition")
    if (q.action == "approve_part" or q.proposal_id) and q.proposal_id != previous["proposal_id"]:
        reject()
    if previous["status"] != {"submit_part": "preliminary", "approve_part": "submitted"}[q.action]:
        reject(409, "invalid_bom_transition")
    unchanged = part_base_matches(reader, previous)
    if not unchanged and (q.action == "approve_part" or previous["mode"] == "edit"):
        reject()
    if q.action == "approve_part":
        from .ecn_corrections import require_closed

        require_closed(previous.get("corrections", ()))
    if previous["before"] == previous["proposed"]:
        reject(409, "invalid_bom_transition")
    from .part_review import require_resolved

    require_resolved(db, reader, previous)
    name, now = actor_time(db, actor)
    if q.action == "submit_part":
        updated = previous | dict(status="submitted", reason=q.reason.strip(), submitted_by=name, submitted_at=now)
        action = "part_ecn_submit"
    else:
        updated = previous | dict(status="approved", approved_by=name, approved_at=now)
        action = "part_ecn_approve"
    record(db, actor, action, updated)
    receipt = part_receipt(q.action, updated)
    if not unchanged:
        receipt["warnings"] = ["The source changed. Return this ECN to preliminary to review the current values."]
    return receipt


def return_part(db, reader, actor, q, prior):
    if not prior or prior["proposal_id"] != q.proposal_id or prior["status"] not in ("submitted", "approved"):
        reject(409, "invalid_bom_transition")
    if prior["release_outcome"] not in (None, "conflict", "retryable"):
        reject(409, "bom_capture_pending")
    current, fingerprint = source_master(reader, q.part_number)
    if q.source_fingerprint != fingerprint:
        reject()
    new_number = q.replacement_part_number or q.part_number
    if q.replacement_part_number:
        from .bom_direct_release import parent_lock

        if prior["mode"] == "edit" or not current or new_number == q.part_number:
            reject(400, "invalid_design_identity")
        validate_text(new_number, 31, True)
        if not parent_lock(db, new_number):
            reject()
        check_available_number(db, reader, new_number)
    elif prior["mode"] != "edit" and current:
        reject(409, "bom_number_exists")
    if prior["mode"] == "edit" and not current:
        reject(404, "not_found")
    before, digest = source_master(reader, new_number)
    if prior["source_part_number"]:
        original, digest = source_master(reader, prior["source_part_number"])
        if not original:
            reject(404, "not_found")
    fields = prior["proposed"].copy()
    warnings = []
    if before:
        for name, value in before.items():
            old = prior["before"][name]
            if value == old or fields[name] == value:
                continue
            if fields[name] != old:
                warnings.append(f"Review {name.replace('_', ' ')}. The new preliminary keeps the current value.")
            fields[name] = value
    name, now = actor_time(db, actor)
    returned = prior | {"status": "returned"}
    from .ecn_corrections import requested, track

    requests = [*prior.get("corrections", []), *requested(prior, q.corrections, q.proposal_id, name, now)]
    if requests:
        returned["corrections"] = requests
    event(
        db,
        actor,
        q.part_number,
        "",
        prior["revision"],
        "part_ecn_return",
        "returned",
        {"ecn": returned, "reason": q.reason.strip(), "returned_by": name, "returned_at": now},
    )
    prior_revision = prior["revision"] if new_number == q.part_number else part_saved_through(db, new_number)
    draft = dict(
        part_number=new_number,
        mode=prior["mode"],
        source_part_number=prior["source_part_number"],
        source_fingerprint=digest,
        revision=prior_revision + 1,
        status="preliminary",
        proposal_id=str(uuid4()),
        reason=q.reason.strip(),
        actor_name=name,
        saved_at=now,
        before=before,
        proposed=fields,
        submitted_by=None,
        submitted_at=None,
        approved_by=None,
        approved_at=None,
        verified_at=None,
        operation_id=None,
        release_outcome=None,
    )
    from .part_review import _supplier_key, creation_review, public_review

    supplier_match = _supplier_key(db, q.part_number)
    if requests:
        draft["corrections"] = track(draft, requests)
    if prior.get("rebased_from"):
        draft["rebased_from"] = prior["rebased_from"]
    if new_number != q.part_number:
        fresh = creation_review(db, reader, draft, supplier_match)
        if fresh["total_matches"]:
            draft["review"] = public_review(fresh)
            warnings.append("Check the matches for the new number and explain why this is a distinct part.")
    elif prior.get("review") and fields == prior["proposed"] and before == prior["before"]:
        draft["review"] = prior["review"]
    event(
        db,
        actor,
        new_number,
        "",
        draft["revision"],
        "part_ecn_save",
        "preliminary",
        {
            "ecn": draft,
            "previous_proposal_id": prior["proposal_id"],
            "reason": q.reason.strip(),
            "supplier_match": supplier_match,
        },
    )
    result = part_receipt(q.action, draft) | {"warnings": warnings}
    if new_number != q.part_number and prior_revision:
        result["declined_through"] = prior_revision
    return result


def official_fields(fields):
    if fields is None:
        return None
    return dict(
        description=fields["description"], location=fields["location"], unit=fields["unit"], kind=fields["part_kind"]
    )


def resolve_master_spelling(expected, observed):
    """Recover native ASCII letter case only for a stock unit known from normalized source terms."""
    if not isinstance(observed, dict) or not isinstance(observed.get("unit"), str):
        return None
    actual, baseline = observed["unit"], expected["unit"]
    if observed | {"unit": baseline} != expected:
        return None
    return (
        observed
        if actual == baseline or actual.isascii() and baseline.isascii() and actual.upper() == baseline.upper()
        else None
    )


def master_session(writer, number, proposal):
    from .bom_production_transport import ReleaseUnavailable

    if not hasattr(writer, "for_master"):
        raise ReleaseUnavailable("No pc/MRP destination is available for part changes.")
    before = proposal["before"]
    if before and any(before[k] != proposal["proposed"][k] for k in ("part_kind", "unit")):
        return writer.for_master(number, creating=False, identity_change=True)
    return writer.for_master(number, creating=before is None)


def part_detail(db, reader, actor, q, destination):
    from .assembly_copy import copy_candidate
    from .bom_production_transport import ReleaseUnavailable
    from .store import Forbidden

    current, digest = (copy_candidate if q.for_copy else source_master)(reader, q.part_number)
    has_draft = (
        db.execute(
            f"SELECT 1 FROM {ACTIVE_BOMS} WHERE parent_part_number=%s LIMIT 1",
            (q.part_number,),
        ).fetchone()
        is not None
    )
    proposal = None if q.for_copy else latest_part_ecn(db, q.part_number, q.proposal_id)
    if q.proposal_id and not proposal:
        reject(404, "not_found")
    result = dict(
        action=q.action,
        has_bom=bool(reader.parents_with_components([q.part_number])),
        has_bom_draft=has_draft,
        part_number=q.part_number,
        current=current,
        draft=proposal,
        source_fingerprint=digest,
        release_available=False,
        release_target=None,
        release_notice=None,
    )
    if not proposal or proposal["status"] not in ("submitted", "approved"):
        return result
    if not proposal["operation_id"] and not part_base_matches(reader, proposal):
        return result | dict(
            release_notice="The source has changed. Return this ECN to preliminary to review current values."
        )
    try:
        authorize_permission(db, actor, "release_boms")
        if category_change(proposal["before"], proposal["proposed"]):
            authorize_permission(db, actor, "assign_part_types")
        probe_id, session = destination
        if probe_id != proposal["proposal_id"] or not session:
            raise ReleaseUnavailable("Refresh this ECN to check its release destination.")
        if isinstance(session, ReleaseUnavailable):
            raise session
        return result | dict(release_available=True, release_target=session.label)
    except ReleaseUnavailable as exc:
        return result | dict(release_target=exc.label, release_notice=str(exc))
    except Forbidden:
        return result | dict(release_notice="A user with permission to release this change can send it to pc/MRP.")

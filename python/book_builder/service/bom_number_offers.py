"""Temporary, actor-bound offers under the same state lock as other Engineering requests."""

from dataclasses import asdict
from datetime import UTC, timedelta
from itertools import islice
from uuid import uuid4

from pydantic import TypeAdapter, ValidationError

from .assembly_copy_workspace import number_conflicts_for_bom
from .bom_direct_release import parent_lock
from .bom_number_rule import NumberScope
from .bom_workspace import BomProblem, event, receipt, reject
from .bom_workspace_values import BomNumberOffer
from .part_ecn import validate_text
from .policy_values import PartNumber

NUMBER = TypeAdapter(PartNumber)


def read_rule(q, rule):
    active = rule and q.origin_role in rule.roles
    return dict(
        action=q.action,
        reference=rule.reference if active else None,
        reservation_seconds=rule.reservation_seconds if active else None,
    )


def _unavailable():
    reject(409, "bom_number_offer_unavailable")


def _scope(q, rule):
    if not rule or q.origin_role not in rule.roles:
        _unavailable()
    if q.origin_role != "parent" and not q.origin_parent:
        _unavailable()
    if q.origin_role == "variant" and not q.origin_line_id:
        _unavailable()
    return NumberScope(q.origin_role, q.origin_parent, q.origin_line_id)


def _receipt(offer):
    return receipt("offer_number", "reserved", [offer.part_number], number_offer=offer.model_dump())


def offer_number(db, reader, actor, q, rule):
    scope = _scope(q, rule)
    if q.rule_reference != rule.reference:
        _unavailable()

    # Reopening a form must not allocate another number for the same active request.
    existing = db.execute(
        "SELECT details FROM companion_service.bom_workspace_events "
        "WHERE action='number_offer' AND actor_sid=%s AND details->>'rule_reference'=%s "
        "AND (details->>'expires_at')::timestamptz > clock_timestamp() ORDER BY saved_at DESC",
        (actor.sid, rule.reference),
    )
    for row in existing:
        details = row["details"]
        if details["scope"] == asdict(scope) and parent_lock(db, details["part_number"]):
            if not number_conflicts_for_bom(db, reader, [details["part_number"]], accepted_offer=details["offer_id"]):
                return _receipt(BomNumberOffer(**{field: details[field] for field in BomNumberOffer.model_fields}))

    # Bound work while holding the service write lock, even for an unbounded series.
    candidates = []
    for raw in islice(rule.candidates(scope), 100):
        try:
            candidate = NUMBER.validate_python(raw, strict=True)
            validate_text(candidate, 31, True)
        except (ValidationError, BomProblem):
            continue
        candidates.append(candidate)
    if not candidates:
        _unavailable()
    conflicts = set(number_conflicts_for_bom(db, reader, candidates))
    for number in candidates:
        if number in conflicts or not parent_lock(db, number):
            continue
        now = db.execute("SELECT clock_timestamp() AS at").fetchone()["at"]
        offer = BomNumberOffer(
            offer_id=str(uuid4()),
            part_number=number,
            rule_reference=rule.reference,
            expires_at=(now.astimezone(UTC) + timedelta(seconds=rule.reservation_seconds)).isoformat(),
        )
        event(db, actor, number, "", 0, "number_offer", "reserved", offer.model_dump() | {"scope": asdict(scope)})
        return _receipt(offer)
    _unavailable()


def check_request(db, reader, actor, q, rule):
    if not parent_lock(db, q.part_number):
        reject(409, "bom_number_exists")
    evidence = {}
    if q.number_offer_id:
        scope = _scope(q, rule)
        row = db.execute(
            "SELECT details FROM companion_service.bom_workspace_events "
            "WHERE action='number_offer' AND parent_part_number=%s AND actor_sid=%s AND details->>'offer_id'=%s "
            "AND (details->>'expires_at')::timestamptz > clock_timestamp()",
            (q.part_number, actor.sid, q.number_offer_id),
        ).fetchone()
        if not row or row["details"]["scope"] != asdict(scope) or row["details"]["rule_reference"] != rule.reference:
            _unavailable()
        evidence = {"number_offer_id": q.number_offer_id, "rule_reference": rule.reference}
    if number_conflicts_for_bom(db, reader, [q.part_number], accepted_offer=q.number_offer_id):
        reject(409, "bom_number_exists")
    return evidence

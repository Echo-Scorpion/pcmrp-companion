"""Personal exception snapshots and shared, optimistic follow-ups for the active plan."""

import hashlib
import json
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import Field, model_validator

from pcmrp.production_planning import planning_as_of_date, quantity_total

from .api_contract import ContextChanged, Digest, Revision, ServiceContext, parse_body
from .plan_review import (
    MAX_PARTS,
    MAX_TEAM_LINKS,
    FollowUp,
    Handoff,
    NeedLink,
    PartFacts,
    PlanChange,
    PlanEvidence,
    PlanEvidenceQuery,
    PlanStamp,
    changes_since,
    follow_up_state,
)
from .policy_values import Model, PartNumber
from .store import StoreConflict, authorize


class SavedPlan(Model):
    stamp: PlanStamp
    items: Annotated[tuple[PartFacts, ...], Field(max_length=MAX_PARTS)]


class ReviewedPlan(Model):
    revision: Revision
    saved_at: datetime
    stamp: PlanStamp


class PlanIndexRow(Model):
    part_number: str
    unit: str | None
    prior_unit: str | None
    previous_gap: float | None
    previous_risk: float | None
    gap: float | None
    risk: float | None
    changed: bool
    pending: int
    next_check: datetime | None


class PendingReview(Model):
    revision: Revision
    state: Literal["open", "stale", "expired", "changed"]
    details: FollowUp


class PartReview(Model):
    part_number: str
    prior: PartFacts | None
    current: PartFacts | None
    change: PlanChange
    links: tuple[NeedLink, ...]
    link_count: int
    pending: tuple[PendingReview, ...]


class PlanReviewResult(Model):
    stamp: PlanStamp
    reviewed: ReviewedPlan | None
    index: tuple[PlanIndexRow, ...]
    total: int
    complete: bool
    focus: PartReview | None


class PlanAction(Model):
    expected_context: ServiceContext
    stamp: PlanStamp
    action: Literal["review", "assign", "resolve"]
    expected_revision: Revision | None
    part_number: PartNumber | None = None
    link_key: Digest | None = None
    handoff: Handoff | None = None

    @model_validator(mode="after")
    def valid_target(self):
        personal = self.action == "review"
        if (self.part_number is None) != personal or (self.link_key is None) != personal:
            raise ValueError("Choose a single follow-up or the current plan")
        if (self.handoff is not None) != (self.action == "assign"):
            raise ValueError("Provide a role and check time when assigning a follow-up")
        if self.action == "resolve" and self.expected_revision is None:
            raise ValueError("Resolve a specific follow-up revision")
        return self


class PlanActionResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


def _stored(model, data):
    return model.model_validate_json(json.dumps(data))


def _risk(part):
    if not part:
        return None
    return quantity_total([part.after_need, part.overdue, part.unknown_date])


def _index(connection, prior, evidence, policy_changed):
    active = {
        row["part_number"]: row
        for row in connection.execute(
            "SELECT part_number,count(*) AS pending,min((details->>'next_check')::timestamptz) AS next_check "
            "FROM companion_service.plan_handoffs GROUP BY part_number"
        ).fetchall()
    }
    current = {row.part_number: row for row in evidence.items}
    for number in sorted(prior.keys() | current.keys() | active.keys()):
        row = current.get(number)
        before = prior.get(number)
        pending = active.get(number, {})
        yield PlanIndexRow(
            part_number=number,
            unit=row.stock_unit if row else None,
            prior_unit=before.stock_unit if before else None,
            previous_gap=before.gap if before else None,
            previous_risk=_risk(before),
            gap=row.gap if row else None,
            risk=_risk(row),
            changed=policy_changed or row != before,
            pending=pending.get("pending", 0),
            next_check=pending.get("next_check"),
        )


def _pending(connection, number, stamp, evidence, tracked):
    now = datetime.now(UTC)
    known = set(tracked)
    for row in connection.execute(
        "SELECT revision,details FROM companion_service.plan_handoffs WHERE part_number=%s ORDER BY revision DESC",
        (number,),
    ).fetchall():
        stored = _stored(FollowUp, row["details"])
        if evidence.link_count > len(evidence.links) and stored.link.key not in known:
            # A teammate added a link while the worker was reading. A truncated
            # selection cannot establish that this new assignment is stale.
            raise StoreConflict("Follow-ups changed during review")
        yield PendingReview(
            revision=str(row["revision"]),
            state=follow_up_state(stored, stamp, evidence, now),
            details=stored,
        )


def _review_result(connection, actor, number, stamp, evidence, tracked):
    baseline = connection.execute(
        "SELECT p.revision, p.evidence, c.recorded_at FROM companion_service.plan_baselines p "
        "JOIN companion_service.plan_review_commands c USING (revision) WHERE p.actor_sid=%s",
        (actor.sid,),
    ).fetchone()
    reviewed, prior = None, {}
    if baseline:
        saved = _stored(SavedPlan, baseline["evidence"])
        prior = {row.part_number: row for row in saved.items}
        reviewed = ReviewedPlan(
            stamp=saved.stamp, revision=str(baseline["revision"]), saved_at=baseline["recorded_at"]
        )
    focus, index = None, ()
    if number:
        current = evidence.items[0] if evidence.items else None
        focus = PartReview(
            part_number=number,
            prior=prior.get(number),
            current=current,
            change=changes_since(reviewed and reviewed.stamp, prior.get(number), stamp, current),
            links=evidence.links,
            link_count=evidence.link_count,
            pending=tuple(_pending(connection, number, stamp, evidence, tracked)),
        )
    else:
        changed = reviewed is not None and (
            reviewed.stamp.policy_revision != stamp.policy_revision
            or reviewed.stamp.policy_version != stamp.policy_version
        )
        index = tuple(_index(connection, prior, evidence, changed))
    return PlanReviewResult(
        stamp=stamp,
        reviewed=reviewed,
        index=index,
        total=evidence.total,
        complete=evidence.total == len(evidence.items),
        focus=focus,
    )


def _check_revision(connection, actor, command):
    if command.action == "review":
        current = connection.execute(
            "SELECT revision FROM companion_service.plan_baselines WHERE actor_sid=%s", (actor.sid,)
        ).fetchone()
    else:
        current = connection.execute(
            "SELECT revision,details FROM companion_service.plan_handoffs WHERE part_number=%s AND link_key=%s",
            (command.part_number, command.link_key),
        ).fetchone()
        if current and command.action == "assign":
            existing = _stored(FollowUp, current["details"])
            if existing.link.ambiguous_order_line and existing.stamp != command.stamp:
                return False
    return (str(current["revision"]) if current else None) == command.expected_revision


def _record(connection, actor, command_id, digest, command, evidence):
    if evidence.total != len(evidence.items) or not _check_revision(connection, actor, command):
        return None
    pending = None
    if command.action == "assign":
        link = next((row for row in evidence.links if row.key == command.link_key), None)
        if not link or command.handoff.next_check <= datetime.now(UTC):
            return None
        if not command.expected_revision:
            count = connection.execute("SELECT count(*) AS n FROM companion_service.plan_handoffs").fetchone()
            if count["n"] >= MAX_TEAM_LINKS:
                return None
        part = evidence.items[0]
        pending = FollowUp(
            **command.handoff.model_dump(), stamp=command.stamp, link=link, gap=part.gap, stock_unit=part.stock_unit
        )
    revision = connection.execute(
        "INSERT INTO companion_service.plan_review_commands (actor_sid,command_id,action,input_sha256) "
        "VALUES (%s,%s,%s,%s) RETURNING revision",
        (actor.sid, command_id, command.action, digest),
    ).fetchone()["revision"]
    if command.action == "review":
        saved = SavedPlan(stamp=command.stamp, items=evidence.items)
        connection.execute(
            "INSERT INTO companion_service.plan_baselines (actor_sid,revision,evidence) VALUES (%s,%s,%s) "
            "ON CONFLICT (actor_sid) DO UPDATE SET revision=EXCLUDED.revision,evidence=EXCLUDED.evidence",
            (actor.sid, revision, Jsonb(saved.model_dump(mode="json"))),
        )
    elif pending:
        connection.execute(
            "INSERT INTO companion_service.plan_handoffs (part_number,link_key,revision,details) "
            "VALUES (%s,%s,%s,%s) "
            "ON CONFLICT (part_number,link_key) DO UPDATE SET revision=EXCLUDED.revision,details=EXCLUDED.details",
            (command.part_number, command.link_key, revision, Jsonb(pending.model_dump(mode="json"))),
        )
    else:
        connection.execute(
            "DELETE FROM companion_service.plan_handoffs WHERE part_number=%s AND link_key=%s",
            (command.part_number, command.link_key),
        )
    return str(revision)


def _matches(state, stamp):
    return (
        state["active_generation"] == stamp.generation_id
        and str(state["policy_revision"]) == stamp.policy_revision
        and stamp.as_of_date.isoformat() == planning_as_of_date()
    )


class PlanReviews:
    def __init__(self, inventory, store):
        self.inventory = inventory
        self.store = store

    def _evidence(self, actor, query):
        page = self.inventory.review_evidence(actor, query)
        facts = _stored(PlanEvidence, page.pop("result"))
        stamp = PlanStamp(
            generation_id=page["generation_id"],
            policy_revision=page["policy_revision"],
            snapshot_id=facts.snapshot_id,
            policy_version=facts.policy_version,
            as_of_date=facts.as_of_date,
        )
        return page, stamp, facts

    def read(self, actor, query):
        # Keep the 500-row display bound without losing a match beyond it.
        # The worker gets only lookup keys, never notes or the operator's identity.
        tracked = ()
        if query.part_number:
            with self.store.transaction() as connection:
                authorize(connection, actor)
                rows = connection.execute(
                    "SELECT link_key FROM companion_service.plan_handoffs WHERE part_number=%s ORDER BY link_key",
                    (query.part_number,),
                ).fetchall()
                tracked = tuple(row["link_key"] for row in rows)
        selection = PlanEvidenceQuery(part_number=query.part_number, tracked=tracked)
        page, stamp, facts = self._evidence(actor, selection)
        with self.store.transaction() as connection:
            state, role = self.store.authorized_state(connection, actor)
            if role != page["role"] or not _matches(state, stamp):
                raise StoreConflict("Plan changed during review")
            result = _review_result(connection, actor, query.part_number, stamp, facts, tracked)
        return page | {"result": result.model_dump(mode="json")}

    def write(self, actor, context, request):
        command = parse_body(request.body, PlanAction)
        if command.expected_context != context:
            raise ContextChanged
        revision = self._save(actor, UUID(request.command_id), command)
        if not revision:
            return 409, {"error": "review_conflict"}
        return 200, PlanActionResponse(
            contract="companion-v1", context=context, revision=revision
        ).model_dump(mode="json")

    def _save(self, actor, command_id, command):
        digest = hashlib.sha256(command.model_dump_json().encode()).hexdigest()
        # Never hold the writer lock while the isolated worker computes facts.
        selection = PlanEvidenceQuery(
            part_number=command.part_number, tracked=(command.link_key,) if command.link_key else ()
        )
        page, stamp, evidence = self._evidence(actor, selection)
        with self.store.transaction(write=True) as connection:
            state = self.store.state(connection, lock=True)
            role = authorize(connection, actor)
            prior = connection.execute(
                "SELECT revision,input_sha256 FROM companion_service.plan_review_commands "
                "WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, command_id),
            ).fetchone()
            if prior:
                return str(prior["revision"]) if prior["input_sha256"] == digest else None
            if role != page["role"] or stamp != command.stamp or not _matches(state, stamp):
                return None
            return _record(connection, actor, command_id, digest, command, evidence)

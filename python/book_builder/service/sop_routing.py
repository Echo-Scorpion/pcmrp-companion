"""Resolve one or two required signers using the draft and all prior approved locations."""

import json
from hashlib import sha256
from itertools import combinations
from typing import Literal

from pydantic import Field, model_validator

from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, stored
from .policy_values import Identity, Model
from .sop_scope import normalized, path, selectors, subject_keys
from .sop_site_values import root
from .sop_sites import Sites, administrators
from .sop_values import SopDigest, SopLink


class SopApprovalRule(Model):
    name: LeanLabel
    site: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    folders: tuple[LeanLabel, ...] = Field(default=(), max_length=20)
    tags: tuple[LeanLabel, ...] = Field(default=(), max_length=20)
    required: tuple[Identity, ...] = Field(default=(), max_length=8)
    mode: Literal["all", "any"] = Field(default="all", exclude_if=lambda value: value == "all")
    independent: bool = True

    @model_validator(mode="after")
    def valid(self):
        if not self.folders and not self.tags:
            raise ValueError("Choose at least one folder or tag")
        if any(not path(f) for f in self.folders) or len(self.keys()) != len(self.folders) + len(self.tags):
            raise ValueError("Check the folder and tag names")
        if len(set(self.required)) != len(self.required) or (not self.independent and not self.required):
            raise ValueError("Choose distinct reviewers or require an independent signature")
        if self.mode == "any" and len(self.required) < 2:
            raise ValueError("Name at least two alternate reviewers")
        if self.mode == "all" and len(self.required) > 2:
            raise ValueError("Require at most two signatures")
        return self

    def keys(self):
        return selectors(self.tags, self.folders)


class SopRouteScope(Model):
    copy_from: SopLink | None = Field(default=None, exclude_if=lambda value: value is None)
    procedure_id: LeanId | None = None
    tags: tuple[LeanLabel, ...] = Field(default=(), max_length=8)
    folder: LeanLabel | None = None
    signoffs: Literal[1, 2] = Field(default=1, exclude_if=lambda value: value == 1)


class SopReviewersQuery(LeanBody):
    scope: SopRouteScope | None = None


class SopApprovalPool(Model):
    name: LeanLabel
    members: tuple[Identity, ...] = Field(min_length=2, max_length=8)


class SopApprovalPlan(Model):
    authors: tuple[Identity, ...] = Field(default=(), exclude_if=lambda value: not value)
    rules: tuple[LeanLabel, ...]
    independent: bool
    required: tuple[Identity, ...]
    unavailable: tuple[Identity, ...]
    pools: tuple[SopApprovalPool, ...] = Field(default=(), exclude_if=lambda value: not value)
    candidates: tuple[Identity, ...] = Field(default=(), exclude_if=lambda value: not value)
    pool_preview: SopDigest | None = Field(default=None, exclude_if=lambda value: value is None)
    missing_tag: bool = Field(default=False, exclude_if=lambda value: not value)
    hold_unassigned: bool = Field(default=False, exclude_if=lambda value: not value)


def viable(signoffs, people, required, pools, signed=()):
    """Next reviewers for whom there is a complete, distinct set of signatures."""
    prior = set(signed)
    eligible_now = set(people)
    if len(prior) != len(signed) or len(prior) >= signoffs or not prior <= eligible_now:
        return ()
    fixed = set(required)
    if len(fixed | prior) > signoffs or not fixed <= eligible_now:
        return ()
    outstanding = [set(pool.members) for pool in pools if prior.isdisjoint(pool.members)]
    choices = set()
    for rest in combinations(eligible_now - prior, signoffs - len(prior)):
        final = prior.union(rest)
        if fixed <= final and all(not final.isdisjoint(group) for group in outstanding):
            choices.update(rest)
    return tuple(sorted(choices))


def eligible(connection):
    rows = connection.execute(
        "WITH s AS (SELECT mode,supervisors FROM companion_service.system_changes WHERE system_id='procedures' "
        "ORDER BY revision DESC LIMIT 1) SELECT p.sid FROM companion_service.principals p CROSS JOIN s "
        "WHERE p.enabled AND s.mode<>'off' AND (p.role='Administrator' OR p.sid=ANY(s.supervisors)) ORDER BY p.sid"
    )
    return tuple(row["sid"] for row in rows)


def _match(routes, scope, prior):
    keys = set(subject_keys(scope.tags, scope.folder)) | set(prior)
    return [
        rule
        for rule in routes
        if (not rule.site or normalized(rule.site) == root(scope.folder)) and keys.intersection(rule.keys())
    ]


def _rules(db, routes, scope):
    if not routes:
        return []
    prior = (
        db.execute(
            "SELECT DISTINCT unnest(selectors) AS key FROM companion_service.sop_read_subjects WHERE procedure_id=%s",
            (scope.procedure_id,),
        )
        if scope.procedure_id
        else ()
    )
    return _match(routes, scope, (row["key"] for row in prior))


def _authors(db, key):
    rows = db.execute(
        "SELECT DISTINCT actor_sid FROM companion_service.lean_procedures WHERE procedure_id=%s "
        "AND revision>coalesce((SELECT max(revision) FROM companion_service.lean_reviews "
        "WHERE procedure_id=%s AND outcome='approved'),0) ORDER BY actor_sid",
        (key, key),
    )
    return tuple(row["actor_sid"] for row in rows)


def snapshot(db, key, revision):
    row = db.execute(
        "SELECT summary->'_approval' AS plan FROM companion_service.lean_procedures WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()
    return stored(SopApprovalPlan, row["plan"]) if row and row["plan"] else None


def _pending_copy(db, key):
    # A later edit, withdrawal or disabling sites does not cancel destination review.
    return (
        db is not None
        and key
        and any(
            db.execute(
                "SELECT 1 FROM companion_service.lean_procedures p WHERE p.procedure_id=%s AND p.revision=1 "
                "AND p.summary ? '_site_copy' AND NOT EXISTS (SELECT 1 FROM companion_service.lean_reviews r "
                "WHERE r.procedure_id=p.procedure_id AND r.outcome='approved')",
                (key,),
            )
        )
    )


def _eligible(db, policy, folder, available=None):
    people = set(eligible(db)) if available is None else available
    if not policy.sites:
        return people
    return people.intersection(Sites(policy, administrators(db), ()).signers(folder))


def plan(db, policy, scope, author, *, saved=None, assigned=None, signed=(), available=None, transfer=False):
    """Preview a proposed revision or intersect its frozen requirements with the current policy."""
    if saved is None and (transfer or getattr(scope, "copy_from", None) or _pending_copy(db, scope.procedure_id)):
        saved = SopApprovalPlan(
            rules=("Independent destination review",), required=(), unavailable=(), independent=True
        )
    matches = _rules(db, policy.routes, scope)
    independent = any(rule.independent for rule in matches) or bool(saved and saved.independent)
    authors = _authors(db, scope.procedure_id) if independent and scope.procedure_id else ()
    if available is None:
        available = _eligible(db, policy, scope.folder) if matches or saved or assigned or signed else set()
    return _resolve(policy, scope, author, matches, authors, available, saved, assigned, signed)


def _resolve(policy, scope, author, matches, authors, eligible_now, saved, assigned, signed):
    missing_tag = policy.require_tags and not scope.tags
    hold = policy.hold_unassigned or bool(saved and saved.hold_unassigned)
    # An optional alternate may leave, but a fixed signer or earlier
    # signature on a pending revision still needs current approval access.
    mandatory = set(signed)
    if assigned and not (saved and saved.pool_preview):
        mandatory.update(assigned)
    missing = mandatory - eligible_now
    if not (matches or missing_tag or hold or saved or missing):
        return None
    required = {member for rule in matches if rule.mode == "all" for member in rule.required}
    pools = [SopApprovalPool(name=r.name, members=r.required) for r in matches if r.mode == "any"]
    names = [rule.name for rule in matches]
    independent = any(rule.independent for rule in matches)
    if saved:
        required.update(saved.required)
        pools.extend(pool for pool in saved.pools if pool not in pools)
        names.extend(name for name in saved.rules if name not in names)
        independent |= saved.independent
    candidates = ()
    if pools:
        possible = eligible_now.difference({author, *authors}) if independent else eligible_now
        roster = assigned if assigned is not None else required.union(*(p.members for p in pools))
        candidates = viable(scope.signoffs, possible.intersection(roster), required, pools, signed)
    result = SopApprovalPlan(
        authors=authors if independent else (),
        rules=tuple(names),
        independent=independent,
        required=tuple(sorted(required)),
        unavailable=tuple(sorted(missing | (required - eligible_now))),
        pools=tuple(pools),
        candidates=candidates,
        missing_tag=missing_tag,
        hold_unassigned=hold,
    )
    if assigned is None and candidates:
        # The author explicitly accepts this exact set of alternatives. A changed pool
        # must never fall back to an unrestricted review or silently add a colleague.
        subject = [scope.procedure_id, scope.folder, scope.tags, scope.signoffs, author]
        payload = json.dumps([subject, result.model_dump(mode="json")], sort_keys=True, separators=(",", ":"))
        digest = sha256(payload.encode()).hexdigest()
        result = result.model_copy(update={"pool_preview": digest})
    return result


def pending(db, policy, prior):
    routes = policy.routes
    if not (
        routes
        or prior.routes
        or policy.require_tags
        or policy.hold_unassigned
        or prior.require_tags
        or prior.hold_unassigned
    ):
        return []
    # Only the latest unfinished revision can be submitted or withdrawn.
    rows = db.execute(
        "WITH recent AS (SELECT DISTINCT ON (procedure_id) procedure_id, revision,summary FROM "
        "companion_service.lean_procedures ORDER BY procedure_id,revision DESC) "
        "SELECT p.procedure_id,p.revision,p.summary->>'folder' AS folder,p.summary->'tags' AS tags, "
        "EXISTS(SELECT 1 FROM companion_service.sop_reviewers a WHERE a.procedure_id=p.procedure_id AND a.revision=p.revision) AS assigned, "
        "ARRAY(SELECT DISTINCT unnest(s.selectors) FROM companion_service.sop_read_subjects s "
        "WHERE s.procedure_id=p.procedure_id) AS prior FROM recent p "
        "WHERE NOT EXISTS(SELECT 1 FROM companion_service.lean_reviews r WHERE r.procedure_id=p.procedure_id "
        "AND r.revision=p.revision AND r.outcome<>'reviewing') ORDER BY p.procedure_id"
    )
    affected = []
    for row in rows:
        scope = SopRouteScope(procedure_id=row["procedure_id"], folder=row["folder"], tags=tuple(row["tags"] or ()))
        if (
            _match(routes, scope, row["prior"])
            or _match([rule for rule in prior.routes if rule.mode == "any"], scope, row["prior"])
            or (not scope.tags and (policy.require_tags or prior.require_tags))
            or (not row["assigned"] and (policy.hold_unassigned or prior.hold_unassigned))
        ):
            affected.append((row["procedure_id"], int(row["revision"])))
    return affected


def _check(eligible_now, route, content, assigned, author, signers=(), *, pooled=False):
    if (not pooled and not set(assigned).issubset(eligible_now)) or not set(signers).issubset(eligible_now):
        raise LeanConflict("sop_approver")
    if not route:
        return
    if route.missing_tag:
        raise LeanConflict("sop_tags")
    if signers and not assigned and route.hold_unassigned:
        raise LeanConflict("sop_unassigned")
    if not set(route.required).issubset(assigned):
        raise LeanConflict("sop_route")
    authors = {author, *route.authors}
    if route.independent and ((not pooled and authors.intersection(assigned)) or authors.intersection(signers)):
        raise LeanConflict("sop_author")
    available = eligible_now - authors if route.independent else eligible_now
    if route.unavailable or (route.rules and len(available) < content.signoffs):
        raise LeanConflict("sop_approver")
    if route.pools:
        if signers:
            if signers[-1] not in route.candidates:
                raise LeanConflict("sop_route")
        elif not viable(content.signoffs, set(assigned) & available, route.required, route.pools):
            raise LeanConflict("sop_route")


def for_save(db, policy, content, command, author):
    eligible_now = _eligible(db, policy, content.folder)
    route = plan(db, policy, content, author, available=eligible_now, transfer=bool(command.site_copy))
    assigned = command.approvers
    if command.pool_preview:
        if not route or route.pool_preview != command.pool_preview:
            raise LeanConflict("sop_route")
        assigned = route.candidates
    _check(eligible_now, route, content, assigned, author)
    # Keep these requirements with the immutable draft. Removing or editing a
    # company rule must not loosen an outstanding pool or release a held draft.
    frozen = None
    if route and (
        route.pools
        or (route.hold_unassigned and not assigned)
        or command.site_copy
        or _pending_copy(db, content.procedure_id)
    ):
        frozen = route.model_copy(update={"candidates": (), "pool_preview": command.pool_preview})
    return assigned, frozen


def enforce(db, policy, content, revision, assigned, author, signers):
    saved = snapshot(db, content.procedure_id, revision)
    eligible_now = _eligible(db, policy, content.folder)
    route = plan(
        db, policy, content, author, saved=saved, assigned=assigned, signed=signers[:-1], available=eligible_now
    )
    _check(eligible_now, route, content, assigned, author, signers, pooled=bool(saved and saved.pool_preview))


def ready_for_review(policy, eligible_now, sid, row):
    """Apply the release rules to the queue's small projection instead of reading media per draft."""
    assigned = tuple(row["assigned"])
    signed = (row["first_signer"],) if row["first_signer"] else ()
    if (assigned and sid not in assigned) or sid in signed:
        return False
    scope = SopRouteScope(
        procedure_id=row["procedure_id"], folder=row["folder"], tags=tuple(row["tags"] or ()), signoffs=row["signoffs"]
    )
    matches = _match(policy.routes, scope, row["prior"])
    saved = stored(SopApprovalPlan, row["saved"]) if row["saved"] else None
    route = _resolve(
        policy, scope, row["author"], matches, tuple(row["authors"]), eligible_now, saved, assigned, signed
    )
    try:
        _check(
            eligible_now,
            route,
            scope,
            assigned,
            row["author"],
            (*signed, sid),
            pooled=bool(saved and saved.pool_preview),
        )
    except LeanConflict:
        return False
    return True

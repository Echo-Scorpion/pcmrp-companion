"""Signed, opt-in reading groups. Apply before search, detail, export and command recovery."""

import json
from hashlib import sha256

from psycopg.types.json import Jsonb
from pydantic import Field, model_validator

from . import shared_tags, sop_link_pause, sop_site_setup, sop_sites
from .api_contract import Cursor
from .company_catalog import require_tags
from .history_names import history_names
from .lean_values import LeanBody, LeanConflict, LeanId, LeanLabel, LeanResponse, LeanText, stored
from .policy_values import Identity, Model
from .sop_routing import SopApprovalRule, eligible, pending
from .sop_scope import normalized, path, selectors
from .sop_site_values import SopSite, SopSiteInventory, root
from .sop_values import SopDigest, SopPerson
from .store import Forbidden, authorize
from .systems import employee_systems

# Supervisor reports, evidence and issue commands use the same current Dispatch
# assignment. A record on an external job needs no Dispatch grant.
RECORD_VISIBLE = """
    ((r.details->>'operation_id' IS NULL AND coalesce(upper(r.job),'') !~ '^WO-[0-9A-F]{16}$')
     OR (%(dispatch)s AND EXISTS (
        SELECT 1 FROM companion_service.dispatch_current j WHERE j.job_id=upper(r.job)
        AND (%(dispatch_supervisor)s OR (%(sid)s=ANY(j.assigned_sids)
            AND (r.details->>'operation_id' IS NULL OR
                 j.progress->'operations'->((r.details->>'operation_id')::int-1)->'worker_sids' ? %(sid)s)))
    )))
"""


def dispatch_scope(actor, access):
    return {
        "sid": actor.sid,
        "dispatch": "dispatch" in access.enabled,
        "dispatch_supervisor": "dispatch" in access.supervised,
    }


def require_visible_record(db, actor, role, request):
    """Check the saved record itself, including before replaying a command receipt."""
    row = db.execute(
        "SELECT r.details FROM companion_service.lean_records r WHERE r.procedure_id=%(key)s "
        "AND r.revision=%(revision)s AND r.record_id=%(record)s AND " + RECORD_VISIBLE,
        dispatch_scope(actor, employee_systems(db, actor, role))
        | {"key": request.procedure_id, "revision": int(request.revision), "record": request.record_id},
    ).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    return row["details"]


class SopReadGroup(Model):
    name: LeanLabel
    site: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    folders: tuple[LeanLabel, ...] = Field(default=(), max_length=20)
    tags: tuple[LeanLabel, ...] = Field(default=(), max_length=20)
    members: tuple[Identity, ...] = Field(default=(), max_length=500)
    # Separate snapshots prevent a later system grant from silently expanding a reader list.
    kanban: bool = Field(default=False, exclude_if=lambda value: not value)
    kanban_members: tuple[Identity, ...] = Field(default=(), max_length=500, exclude_if=lambda value: not value)

    @model_validator(mode="after")
    def unambiguous(self):
        if self.site and self.kanban:
            raise ValueError("A site-specific procedure group cannot grant Kanban access")
        if self.kanban and (not self.tags or any(len(tag) > 28 or "," in tag for tag in self.tags)):
            raise ValueError("Shared tags must fit a Kanban card")
        if (self.kanban_members and not self.kanban) or len(self.kanban_members) != len(set(self.kanban_members)):
            raise ValueError("Select each Kanban reader once in a shared group")
        if not self.folders and not self.tags:
            raise ValueError("Choose a tag or folder for each group")
        if any(not path(value) for value in self.folders):
            raise ValueError("Specify a folder name")
        if len(self.keys()) != len(self.folders) + len(self.tags) or len(self.members) != len(set(self.members)):
            raise ValueError("Choose each folder, tag or person only once")
        return self

    def keys(self):
        return selectors(self.tags, self.folders)


class SopReadPolicy(Model):
    sites: tuple[SopSite, ...] = Field(default=(), max_length=24, exclude_if=lambda value: not value)
    routes: tuple[SopApprovalRule, ...] = Field(default=(), max_length=24, exclude_if=lambda value: not value)
    require_tags: bool = Field(default=False, exclude_if=lambda value: not value)
    hold_unassigned: bool = Field(default=False, exclude_if=lambda value: not value)
    pause_changed_links: bool = Field(default=False, exclude_if=lambda value: not value)
    reader_print: bool = True
    groups: tuple[SopReadGroup, ...] = Field(default=(), max_length=24)

    @model_validator(mode="after")
    def named(self):
        names = {normalized(site.name) for site in self.sites}
        if (
            len(names) != len(self.sites)
            or sum(len(site.reader_slots) + len(site.supervisors) for site in self.sites) > 2000
        ):
            raise ValueError("Use distinct site names and up to 2,000 site memberships")
        for item in (*self.groups, *self.routes):
            if item.site and (
                normalized(item.site) not in names
                or any(root(folder) != normalized(item.site) for folder in item.folders)
            ):
                raise ValueError("Choose a configured site and folders within it")
        if len({normalized(rule.name) for rule in self.routes}) != len(self.routes):
            raise ValueError("Use distinct approval rule names")
        if len({normalized(group.name) for group in self.groups}) != len(self.groups):
            raise ValueError("Use distinct group names")
        if sum(len(group.members) + len(group.kanban_members) for group in self.groups) > 2000:
            raise ValueError("Review up to 2000 memberships at a time")
        return self


class SopAccessQuery(LeanBody):
    proposed: SopReadPolicy | None = None


class SopAccessChange(LeanBody):
    expected_revision: Cursor
    reviewed: SopDigest
    proposed: SopReadPolicy
    reason: LeanText
    reviewed_kanban: bool = Field(default=False, exclude_if=lambda value: not value)
    reviewed_approval: bool = Field(default=False, exclude_if=lambda value: not value)
    reviewed_links: bool = Field(default=False, exclude_if=lambda value: not value)
    reviewed_sites: bool = Field(default=False, exclude_if=lambda value: not value)


class SopAccessPreview(Model):
    link_pause_changed: bool = Field(default=False, exclude_if=lambda value: not value)
    link_revisions: int = Field(default=0, exclude_if=lambda value: not value)
    linked_tasks: int = Field(default=0, exclude_if=lambda value: not value)
    linked_starts: int = Field(default=0, exclude_if=lambda value: not value)
    sites_changed: bool = Field(default=False, exclude_if=lambda value: not value)
    site_inventory: SopSiteInventory | None = Field(default=None, exclude_if=lambda value: value is None)
    pending_review: int = 0
    approval_changed: bool = Field(default=False, exclude_if=lambda value: not value)
    digest: SopDigest
    restricted: int
    examples: tuple[LeanId, ...]
    linked: int
    outstanding: int
    unmatched: tuple[LeanLabel, ...]
    kanban_cards: int = Field(default=0, exclude_if=lambda value: not value)
    kanban_open: int = Field(default=0, exclude_if=lambda value: not value)
    kanban_removed: int = Field(default=0, exclude_if=lambda value: not value)
    kanban_changed: bool = Field(default=False, exclude_if=lambda value: not value)
    kanban_examples: tuple[LeanId, ...] = Field(default=(), max_length=12, exclude_if=lambda value: not value)
    kanban_removed_examples: tuple[LeanId, ...] = Field(default=(), max_length=12, exclude_if=lambda value: not value)
    kanban_private_tags: tuple[LeanLabel, ...] = Field(default=(), max_length=8, exclude_if=lambda value: not value)
    kanban_supervisor_only: int = Field(default=0, exclude_if=lambda value: not value)


class SopAccessReport(LeanResponse):
    site_inventory: SopSiteInventory | None = Field(default=None, exclude_if=lambda value: value is None)
    site_admins: tuple[Identity, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    reviewers: tuple[SopPerson, ...]
    revision: Cursor
    policy: SopReadPolicy
    people: tuple[SopPerson, ...]
    tags: tuple[LeanLabel, ...]
    folders: tuple[LeanLabel, ...]
    reason: LeanText | None
    changed_by: str | None
    changed_at: str | None
    preview: SopAccessPreview | None
    kanban_people: tuple[SopPerson, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    kanban_tags: tuple[LeanLabel, ...] = Field(default=(), exclude_if=lambda value: not value)


def current(db):
    return db.execute(
        "SELECT revision,policy,actor_sid,reason,changed_at FROM companion_service.sop_read_rules "
        "ORDER BY revision DESC LIMIT 1"
    ).fetchone()


def _policy(row):
    return stored(SopReadPolicy, row["policy"]) if row else SopReadPolicy()


def approval_policy(db):
    return _policy(current(db))


def tag_policy(db):
    row = current(db)
    return (row["revision"] if row else 0), _policy(row)


def _active_access(db, sids=None, *, system="procedures"):
    rows = db.execute(
        "WITH s AS (SELECT mode,members,supervisors FROM companion_service.system_changes "
        "WHERE system_id=%(system)s ORDER BY revision DESC LIMIT 1) "
        "SELECT p.sid,(p.role='Administrator' OR p.sid=ANY(s.supervisors)) AS supervisor "
        "FROM companion_service.principals p CROSS JOIN s WHERE p.enabled AND s.mode<>'off' "
        "AND (p.role='Administrator' OR s.mode='everyone' OR p.sid=ANY(s.members)) "
        "AND (%(sids)s::text[] IS NULL OR p.sid=ANY(%(sids)s::text[])) ORDER BY p.sid",
        {"system": system, "sids": list(sids) if sids is not None else None},
    )
    return {row["sid"]: row["supervisor"] for row in rows}


def _readers(db):
    return [sid for sid, supervisor in _active_access(db).items() if not supervisor]


def _card_readers(db):
    active = _active_access(db, system="kanban")
    # An enabled area always includes the administrator managing these rules.
    return [sid for sid, supervisor in active.items() if not supervisor] if active else None


def _restricted_keys(policy, sid):
    # Overlap requires membership in every matching group.
    return frozenset(key for group in policy.groups if sid not in group.members for key in group.keys())


def _blocked(db, keys):
    if not keys:
        return []
    # All released revisions count. Changing a label or following a linked parent
    # must not uncover an older copy. UNION also terminates on legacy cycles.
    return db.execute(
        "WITH RECURSIVE direct AS (SELECT DISTINCT procedure_id FROM companion_service.sop_read_subjects "
        "WHERE selectors && %s::text[]), hidden(id) AS ("
        "SELECT procedure_id FROM direct UNION SELECT s.procedure_id "
        "FROM companion_service.sop_read_subjects s JOIN hidden h ON s.children @> ARRAY[h.id]) "
        "SELECT id,d.procedure_id IS NULL AS linked FROM hidden LEFT JOIN direct d ON d.procedure_id=id ORDER BY id",
        (sorted(keys),),
    ).fetchall()


def blocked_ids(db, sid, supervisor):
    policy = _policy(current(db))
    sites = sop_sites.load(db, policy)
    if sites:
        return sorted(sites.blocked(sid, supervisor))
    if supervisor:
        return []
    keys = _restricted_keys(policy, sid)
    return [row["id"] for row in _blocked(db, keys)]


def missing_permissions(db, keys, sids):
    """Check the actual workers independently of the supervisor viewing their work."""
    if not keys or not sids:
        return {}
    policy = _policy(current(db))
    denied = dict.fromkeys(sids, keys)
    by_group = {}
    sites = sop_sites.load(db, policy)
    for sid, supervisor in _active_access(db, sids).items():
        if sites:
            hidden = keys.intersection(sites.blocked(sid, supervisor))
            if hidden:
                denied[sid] = hidden
            else:
                del denied[sid]
            continue
        restricted = frozenset() if supervisor else _restricted_keys(policy, sid)
        if restricted not in by_group:
            by_group[restricted] = keys.intersection(row["id"] for row in _blocked(db, restricted))
        if by_group[restricted]:
            denied[sid] = by_group[restricted]
        else:
            del denied[sid]
    return denied


def visibility(db, sid, supervisor=False):
    """Invalidate a reader's open copies without disclosing a list of restricted subjects.

    Rules are append-only. Within one policy, the union of approvals can only grow.
    A change to that union or the rule revision therefore invalidates an affected visit.
    """
    row = current(db)
    if not row:
        return None
    policy = _policy(row)
    if policy.sites:
        # A new protected release can withdraw access without a policy edit.
        # Ignore changes belonging exclusively to other sites.
        restricted = 0
        if not supervisor and (policy.groups or any(site.reader_tags for site in policy.sites)):
            layout = sop_sites.load(db, policy)
            allowed = layout.allowed(sid, False)
            restricted = sum(layout.site(key) in allowed for key in layout.blocked(sid, False))
        return sha256(f"{row['revision']}:sites:{supervisor}:{restricted}".encode()).hexdigest()
    if supervisor:
        return None
    keys = _restricted_keys(policy, sid)
    count = len(_blocked(db, keys))
    if not count and policy.reader_print:
        return None
    return sha256(f"{row['revision']}:{count}".encode()).hexdigest()


def reader_print(db, supervisor):
    return supervisor or _policy(current(db)).reader_print


def require_reader(db, actor, role, procedure_id, *, output=False):
    if role == "Administrator":
        return
    supervisor = "procedures" in employee_systems(db, actor, role).supervised
    if procedure_id in blocked_ids(db, actor.sid, supervisor):
        raise LeanConflict("lean_missing")
    if output and not reader_print(db, supervisor):
        raise LeanConflict("sop_print")


def check_assignment(db, sid, procedure_id):
    if missing_permissions(db, {procedure_id}, {sid}):
        raise LeanConflict("task_employee")


def _labels(db):
    rows = db.execute(
        "SELECT DISTINCT p.summary->>'folder' AS folder,p.summary->'tags' AS tags "
        "FROM companion_service.sop_read_subjects a JOIN companion_service.lean_procedures p USING(procedure_id,revision)"
    )
    tags, folders = {}, {}
    for row in rows:
        for value in row["tags"] or ():
            tags[normalized(value)] = value
        parts = [part.strip() for part in (row["folder"] or "").split("/") if part.strip()]
        for n in range(1, len(parts) + 1):
            label = " / ".join(parts[:n])
            if len(label) > 96:
                label = "/".join(parts[:n])
            folders[path(label)] = label
    return (tuple(tags[k] for k in sorted(tags)), tuple(folders[k] for k in sorted(folders)))


def open_tasks(db, ids):
    return (
        db.execute(
            "SELECT p.task_id,d.due_on,coalesce(e.worker_sid,p.worker_sid) AS worker,p.procedure_id "
            "FROM companion_service.lean_task_plans p JOIN companion_service.lean_task_dates d USING(task_id) "
            "LEFT JOIN LATERAL (SELECT action,worker_sid FROM companion_service.lean_task_events "
            "WHERE task_id=p.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1) e ON true "
            "WHERE p.procedure_id=ANY(%s::text[]) AND coalesce(e.action,'') NOT IN ('done','cancelled') "
            "ORDER BY p.task_id,d.due_on",
            (ids,),
        ).fetchall()
        if ids
        else []
    )


def _preview(db, policy, readers, *, prior, card_readers):
    if any(not set(g.members).issubset(readers) for g in policy.groups):
        raise LeanConflict("sop_members")
    cards, snapshot, matched_tags = shared_tags.impact(db, prior, policy, card_readers)
    matched = _blocked(db, {key for g in policy.groups for key in g.keys()})
    ids = [item["id"] for item in matched]
    known = {
        row["key"]
        for row in db.execute("SELECT DISTINCT unnest(selectors) AS key FROM companion_service.sop_read_subjects")
    }
    signers = eligible(db) if policy.routes or policy.sites or prior.sites else ()
    sites, site_snapshot, layout = sop_site_setup.review(db, prior, policy, readers, signers)
    if layout:
        ids = sorted(layout.released)
    if any(not set(rule.required).issubset(signers) for rule in policy.routes):
        raise LeanConflict("sop_approver")
    waiting = pending(db, policy, prior)
    approval_changed = (policy.hold_unassigned, policy.require_tags) != (
        prior.hold_unassigned,
        prior.require_tags,
    ) or tuple(rule for rule in policy.routes if rule.mode == "any") != tuple(
        rule for rule in prior.routes if rule.mode == "any"
    )
    unused = tuple(
        g.name
        for g in (*policy.groups, *policy.routes)
        if not set(g.keys()) & known
        and not (isinstance(g, SopReadGroup) and g.kanban and any(normalized(t) in matched_tags for t in g.tags))
    )
    # Include tasks that are still assigned, even when an operator would no longer see them.
    tasks = open_tasks(db, ids)
    disabled = {}
    affected = []
    for task in tasks:
        sid = task["worker"]
        if layout:
            if sid not in disabled:
                disabled[sid] = layout.blocked(sid, sid in signers)
            if task["procedure_id"] in disabled[sid]:
                affected.append((task["task_id"], task["due_on"].isoformat(), sid))
            continue
        if sid not in readers:
            continue
        if sid not in disabled:
            keys = _restricted_keys(policy, sid)
            disabled[sid] = {r["id"] for r in _blocked(db, keys)}
        if task["procedure_id"] in disabled[sid]:
            affected.append((task["task_id"], task["due_on"].isoformat(), sid))
    payload = [policy.model_dump(mode="json"), readers, matched, affected, unused, signers, waiting]
    if snapshot is not None:
        payload.append(snapshot)
    if site_snapshot is not None:
        payload.append(site_snapshot)
    changed = policy.pause_changed_links != prior.pause_changed_links
    counts = {}
    if changed:
        counts, link_snapshot = sop_link_pause.impact(db)
        payload.append(link_snapshot)
    digest = sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return SopAccessPreview(
        **counts,
        link_pause_changed=changed,
        **cards,
        **sites,
        approval_changed=approval_changed,
        pending_review=len(waiting),
        restricted=len(ids),
        linked=sum(row["linked"] for row in matched),
        outstanding=len(affected),
        examples=tuple(ids[:12]),
        unmatched=unused,
        digest=digest,
    )


def report(db, _actor, query, role):
    if role != "Administrator":
        raise Forbidden("Only an administrator can configure procedure access")
    row = current(db)
    readers = _readers(db)
    card_readers = _card_readers(db)
    prior = _policy(row)
    reviewers = eligible(db)
    names = history_names(db, [*readers, *(card_readers or ()), *reviewers, *([row["actor_sid"]] if row else [])])
    tags, folders = _labels(db)
    return {
        **sop_site_setup.details(db, prior),
        "revision": str(row["revision"]) if row else "0",
        "policy": prior,
        "kanban_people": tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in card_readers)
        if card_readers is not None
        else None,
        "kanban_tags": shared_tags.existing_labels(db) if card_readers is not None else (),
        "reviewers": tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in reviewers),
        "people": tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in readers),
        "tags": tags,
        "folders": folders,
        "reason": row["reason"] if row else None,
        "changed_at": row["changed_at"].isoformat() if row else None,
        "changed_by": names.get(row["actor_sid"]) if row else None,
        "preview": _preview(db, query.proposed, readers, prior=prior, card_readers=card_readers)
        if query.proposed
        else None,
    }


def configure(db, actor, command):
    row = current(db)
    revision = str(row["revision"]) if row else "0"
    if revision != command.expected_revision:
        raise LeanConflict("sop_access_changed")
    preview = _preview(db, command.proposed, _readers(db), prior=_policy(row), card_readers=_card_readers(db))
    if (
        command.reviewed != preview.digest
        or (preview.kanban_changed and not command.reviewed_kanban)
        or (preview.approval_changed and not command.reviewed_approval)
        or (preview.link_pause_changed and not command.reviewed_links)
        or (preview.sites_changed and not command.reviewed_sites)
    ):
        raise LeanConflict("sop_access_changed")
    if command.proposed.sites and not _policy(row).sites:
        sop_site_setup.retire_posts(db, actor)
    version = int(revision) + 1
    append_policy(db, actor, version, command.proposed, command.reason)
    return "sop_configured", version, "Procedures"


def append_policy(db, actor, version, policy, reason):
    """Append after either the central review or the narrower site-team review under the same state lock."""
    append_reviewed_policy(db, actor.sid, version, policy, reason)


def _policy_tags(policy):
    for group in (*policy.groups, *policy.sites, *policy.routes):
        yield from group.tags


def append_reviewed_policy(db, actor_sid, version, policy, reason):
    """Attribute deferred activation to the manager whose authority was rechecked."""
    require_tags(db, _policy_tags(policy), _policy_tags(approval_policy(db)))
    db.execute(
        "INSERT INTO companion_service.sop_read_rules(revision,policy,actor_sid,reason) VALUES (%s,%s,%s,%s)",
        (version, Jsonb(policy.model_dump(mode="json")), actor_sid, reason),
    )


def require_manager(db, actor):
    # Check again for replays, before looking up any receipt stored under this account.
    authorize(db, actor, write=True)

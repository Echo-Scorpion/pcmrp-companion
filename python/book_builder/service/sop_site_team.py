"""Local reader and display-tag changes within a centrally delegated Procedures site."""

import json
from hashlib import sha256
from typing import Literal

from pydantic import Field, model_validator

from . import sop_access, sop_sites
from .api_contract import Cursor
from .history_names import history_names
from .lean_values import LeanBody, LeanConflict, LeanLabel, LeanResponse, LeanText
from .policy_values import Identity, Model
from .sop_scope import normalized
from .sop_site_schema import has_sop_sites
from .sop_values import SopDigest, SopPerson


class SopSiteSelection(Model):
    # These are active nominees only. The server retains every centrally fixed member.
    members: tuple[Identity, ...] = Field(max_length=500)
    tags: tuple[LeanLabel, ...] = Field(max_length=20)

    @model_validator(mode="after")
    def distinct(self):
        if len(set(self.members)) != len(self.members):
            raise ValueError("Select a reader once")
        if len({normalized(tag) for tag in self.tags}) != len(self.tags) or any("," in tag for tag in self.tags):
            raise ValueError("Use distinct individual site tags")
        return self


class SopSiteTeamQuery(LeanBody):
    site: LeanLabel
    proposed: SopSiteSelection | None = None


class SopSiteTeamChange(LeanBody):
    site: LeanLabel
    expected_revision: Cursor
    proposed: SopSiteSelection
    reviewed: SopDigest
    confirmed: Literal[True]
    reason: LeanText


class SopSiteTeamPreview(Model):
    added: int
    removed: int
    instructions: int
    outstanding: int
    digest: SopDigest


class SopSiteTeam(LeanResponse):
    site: LeanLabel
    revision: Cursor
    candidates: tuple[SopPerson, ...]
    current: SopSiteSelection
    protected: tuple[Identity, ...]
    fixed_readers: int
    preview: SopSiteTeamPreview | None


def _delegation(db, actor, body):
    version, policy = sop_access.tag_policy(db)
    site = next((item for item in policy.sites if item.name == body.site and actor.sid in item.managers), None)
    if not site or not has_sop_sites(db):
        raise LeanConflict("lean_missing")
    pool = set(site.eligible_readers)
    # No directory search. Only explicitly nominated, currently active ordinary readers qualify.
    active = sop_access._active_access(db, pool) if pool else {}
    if active.keys() != pool or any(active.values()):
        raise LeanConflict("sop_site")
    if body.proposed and not set(body.proposed.members) <= pool:
        raise LeanConflict("sop_site")
    return version, policy, site


def authorize(db, actor, body):
    """Check before looking up any prior immutable command receipt."""
    if isinstance(body, SopSiteTeamChange):
        _delegation(db, actor, body)


def _current(site, policy):
    pool = set(site.eligible_readers)
    active = set(site.members)
    protected = set()
    protected.update(entry.sid for entry in (site.reader_tags or ()) if entry.sid in pool)
    for group in policy.groups:
        if group.site and normalized(group.site) == normalized(site.name):
            protected.update(pool.intersection(group.members))
    current = SopSiteSelection(members=tuple(sid for sid in site.eligible_readers if sid in active), tags=site.tags)
    return current, tuple(sorted(protected))


def _with_selection(policy, site, selection):
    current, protected = _current(site, policy)
    if any(not set(entry.tags) <= set(selection.tags) for entry in site.reader_tags or ()):
        raise LeanConflict("sop_site")
    chosen = set(selection.members)
    if not set(protected) <= chosen or not chosen <= set(site.eligible_readers):
        raise LeanConflict("sop_site")
    if set(current.members) == chosen and current.tags == selection.tags:
        raise LeanConflict("sop_access_changed")
    # Retain order for unchanged readers. New readers follow the centrally nominated ordering.
    keep = set(site.members) - set(current.members)
    members = tuple(sid for sid in site.members if sid in keep or sid in chosen)
    members += tuple(sid for sid in site.eligible_readers if sid in chosen and sid not in current.members)
    changed = site.model_copy(update={"members": members, "tags": selection.tags})
    return policy.model_copy(
        update={"sites": tuple(changed if item.name == site.name else item for item in policy.sites)}
    )


def _effect(before, after, site, actor_sid):
    owner = normalized(site.name)
    local = {key for key in before.roots if before.site(key) == owner}
    visible = local.difference(before.blocked(actor_sid, True))
    old = set(site.members)
    new = set(after.sites[owner].members)
    lost = {}
    affected = set()
    for sid in sorted(old ^ new):
        prior = before.blocked(sid, False)
        current = after.blocked(sid, False)
        # Legacy parent links may cross a boundary. Only central administrators can change those grants.
        changed = prior ^ current
        if not changed <= visible:
            raise LeanConflict("sop_site")
        affected.update(changed.intersection(before.released))
        if sid in old:
            lost[sid] = current - prior
    return len(new - old), len(old - new), sorted(affected), lost


def _tasks(db, lost, keys):
    if not lost or not keys:
        return []
    rows = sop_access.open_tasks(db, keys)
    return [
        (row["task_id"], row["due_on"].isoformat(), row["worker"])
        for row in rows
        if row["procedure_id"] in lost.get(row["worker"], ())
    ]


def _review(db, actor, request, version, policy, site, people):
    proposed = _with_selection(policy, site, request.proposed)
    rows = tuple(sop_sites.rows(db))
    admins = sop_sites.administrators(db)
    before = sop_sites.Sites(policy, admins, rows)
    after = sop_sites.Sites(proposed, admins, rows)
    added, removed, affected, lost = _effect(before, after, site, actor.sid)
    tasks = _tasks(db, lost, affected)
    snapshot = [
        actor.sid,
        version,
        site.name,
        request.proposed.model_dump(mode="json"),
        [person.model_dump(mode="json") for person in people],
        [(key, before.latest[key]) for key in affected],
        tasks,
    ]
    digest = sha256(json.dumps(snapshot, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return proposed, SopSiteTeamPreview(
        added=added, removed=removed, instructions=len(affected), outstanding=len(tasks), digest=digest
    )


def _people(db, site):
    names = history_names(db, site.eligible_readers) if site.eligible_readers else {}
    return tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in site.eligible_readers)


def report(db, actor, query, _role):
    version, policy, site = _delegation(db, actor, query)
    people = _people(db, site)
    current, protected = _current(site, policy)
    return {
        "site": site.name,
        "revision": str(version),
        "candidates": people,
        "current": current,
        "fixed_readers": len(site.members) - len(current.members),
        "protected": protected,
        "preview": _review(db, actor, query, version, policy, site, people)[1] if query.proposed else None,
    }


def configure(db, actor, command):
    version, policy, site = _delegation(db, actor, command)
    if str(version) != command.expected_revision:
        raise LeanConflict("sop_access_changed")
    proposed, preview = _review(db, actor, command, version, policy, site, _people(db, site))
    if command.reviewed != preview.digest:
        raise LeanConflict("sop_access_changed")
    sop_access.append_policy(db, actor, version + 1, proposed, command.reason)
    return "sop_configured", version + 1, "Site team"

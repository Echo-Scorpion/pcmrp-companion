"""Manager-reviewed, site-limited Procedures enrollment. No claims come from the public form."""

from dataclasses import dataclass
from hashlib import sha256
from json import dumps
from typing import NamedTuple

from pydantic import ValidationError

from . import sop_access, systems
from .employee_entry import WorkProcedureOption
from .sop_scope import normalized
from .sop_site_schema import has_sop_sites
from .sop_site_values import SopReaderTags, SopSite


class ScopeChanged(Exception):
    """Roll back the new principal and every associated grant together."""


class Target(NamedTuple):
    site: SopSite
    option: WorkProcedureOption


@dataclass(frozen=True)
class Choices:
    revision: int
    policy: sop_access.SopReadPolicy
    system_revision: str
    system: dict
    targets: tuple[Target, ...]


def _selection(db, sid):
    if not has_sop_sites(db):
        return None
    manager = db.execute(
        "SELECT role,access_revision FROM companion_service.principals "
        "WHERE sid=%s AND enabled AND NOT removed AND (role='Administrator' OR manage_users)",
        (sid,),
    ).fetchone()
    rules = systems._latest(db)
    system = next((r for r in rules if r["system_id"] == "procedures"), None)
    if not manager or not system or not systems._allowed(system, sid, manager["role"], supervise=True):
        return None
    admin = manager["role"] == "Administrator"
    pilot = system["mode"] == "pilot"
    if pilot and (not admin or len(system["members"]) >= 1000):
        return None
    version, policy = sop_access.tag_policy(db)
    if sum(len(s.reader_slots) + len(s.supervisors) for s in policy.sites) >= 2000:
        return None
    targets = []
    for site in policy.sites:
        if not site.tags or len(site.reader_slots) >= 500 or (not admin and sid not in site.managers):
            continue
        # Bind what the issuer actually controls. Adding a different reader
        # cannot cancel every other invitation in a batch.
        groups = [
            g.model_dump(mode="json", exclude={"members", "kanban_members"})
            for g in policy.groups
            if not g.site or normalized(g.site) == normalized(site.name)
        ]
        scope = [
            sid,
            manager["access_revision"],
            manager["role"],
            system["mode"],
            site.name,
            site.tags,
            site.supervisors,
            site.managers,
            groups,
        ]
        reviewed = sha256(dumps(scope, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        targets.append(
            Target(site, WorkProcedureOption(site=site.name, tags=list(site.tags), reviewed=reviewed, pilot=pilot))
        )
    return Choices(version, policy, systems._revision(rules), system, tuple(targets))


def options(db, sid):
    choices = _selection(db, sid)
    return [target.option for target in choices.targets] if choices else []


def _matching(group, access):
    # A tag cannot also enroll a reader in a folder group, a shared Kanban
    # group, another site's rules or additional unselected restricted tags.
    return bool(
        group.site
        and normalized(group.site) == normalized(access.site)
        and group.tags
        and not group.folders
        and not group.kanban
        and set(normalized(tag) for tag in group.tags) <= set(normalized(tag) for tag in access.tags)
    )


def _reviewed(db, manager, access):
    choices = _selection(db, manager)
    if choices:
        for site, option in choices.targets:
            if (
                option.site != access.site
                or access.reviewed != option.reviewed
                or not set(access.tags) <= set(site.tags)
            ):
                continue
            groups = choices.policy.groups
            count = sum(len(g.members) + len(g.kanban_members) for g in groups)
            for group in groups:
                if _matching(group, access):
                    if len(group.members) >= 500:
                        return None
                    count += 1
            if count <= 2000:
                return choices, site
    return None


def current(db, manager, access):
    return access is None or _reviewed(db, manager, access) is not None


def enroll(db, ticket, grant, sid):
    access = grant.procedure_access
    if access is None:
        return
    manager = ticket["manager_sid"]
    reviewed = _reviewed(db, manager, access)
    if not reviewed:
        raise ScopeChanged
    choices, site = reviewed
    rule = choices.system
    try:
        if rule["mode"] == "pilot":
            revised = systems.SystemRule(
                system="procedures",
                mode="pilot",
                members=(*rule["members"], sid),
                supervisors=tuple(rule["supervisors"]),
            )
            _, error = systems.record_rule(db, manager, ticket["request_id"], choices.system_revision, revised)
            if error:
                raise ScopeChanged
        limit = SopReaderTags(sid=sid, tags=tuple(access.tags))
        new_site = SopSite.model_validate(
            site.model_dump()
            | {
                "members": (*site.members, sid),
                "reader_tags": (*(site.reader_tags or ()), limit),
            }
        )
        policy = choices.policy
        updated = sop_access.SopReadPolicy.model_validate(
            policy.model_dump()
            | {
                "sites": tuple(new_site if existing.name == site.name else existing for existing in policy.sites),
                "groups": tuple(
                    sop_access.SopReadGroup.model_validate(g.model_dump() | {"members": (*g.members, sid)})
                    if _matching(g, access)
                    else g
                    for g in policy.groups
                ),
            }
        )
    except ValidationError as error:
        raise ScopeChanged from error
    sop_access.append_reviewed_policy(db, manager, choices.revision + 1, updated, "Invited reader · " + site.name)

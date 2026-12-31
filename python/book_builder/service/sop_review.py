"""Procedure supervision, requests for instructions and assignment of exceptions."""

from typing import Literal
from uuid import uuid4

from pydantic import Field, model_validator

from . import sop_sites
from .api_contract import Cursor, Revision
from .company_catalog import TagSettings, shared_tag_settings
from .history_names import history_names
from .lean_values import LeanBody, LeanConflict, LeanGrid, LeanId, LeanLabel, LeanOffset, LeanResponse, LeanText
from .policy_values import Identity, Model
from .shared_tags import labels
from .sop_access import blocked_ids, require_visible_record, tag_policy
from .sop_routing import SopApprovalPlan, eligible, plan
from .sop_scope import normalized
from .sop_site_values import SopSiteCopyPreview, root
from .sop_values import SopLink, SopPerson
from .systems import employee_systems


class SopReviewers(LeanResponse):
    next_code: LeanId | None = Field(default=None, exclude_if=lambda value: value is None)
    tag_settings: TagSettings | None = Field(default=None, exclude_if=lambda value: value is None)
    mobile_url: str | None = Field(default=None, exclude_if=lambda value: value is None)
    mobile_grid: LeanGrid | None = Field(default=None, exclude_if=lambda value: value is None)
    sites: tuple[LeanLabel, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    copy_preview: SopSiteCopyPreview | None = Field(default=None, exclude_if=lambda value: value is None)
    route: SopApprovalPlan | None = Field(default=None, exclude_if=lambda value: value is None)
    people: tuple[SopPerson, ...]
    restricted_tags: tuple[LeanLabel, ...] = Field(default=(), exclude_if=lambda value: not value)


class SopRequest(LeanBody):
    site: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    title: LeanLabel
    station: LeanLabel
    reason: LeanText


class SopDecision(LeanBody):
    request_id: LeanId
    expected_version: Revision
    decision: Literal["assigned", "completed", "declined"]
    note: LeanText | None = None
    assignee: Identity | None = None
    link: SopLink | None = None

    @model_validator(mode="after")
    def details(self):
        if (self.decision == "assigned") != bool(self.assignee):
            raise ValueError("Select a supervisor for assignment")
        if self.decision != "assigned" and not self.note:
            raise ValueError("Explain the response")
        if (self.decision == "completed") != bool(self.link):
            raise ValueError("Link the completed request to an approved procedure")
        return self


class SopRequestsQuery(LeanBody):
    closed: bool = False
    offset: LeanOffset = 0


class SopRequestRow(Model):
    site: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    request_id: LeanId
    version: Revision
    status: Literal["requested", "assigned", "completed", "declined"]
    title: LeanLabel
    reason: LeanText
    station: LeanLabel
    requester: SopPerson | None
    assignee: SopPerson | None
    changed_by: SopPerson | None
    note: LeanText | None
    link: SopLink | None
    changed_at: str
    created_at: str


class SopRequests(LeanResponse):
    sites: tuple[LeanLabel, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    items: tuple[SopRequestRow, ...]
    next_offset: LeanOffset | None


class SopAssign(LeanBody):
    procedure_id: LeanId
    revision: Revision
    record_id: LeanId
    expected_version: Cursor
    assignee: Identity


def check_people(connection, sids):
    if sids and not set(sids) <= set(eligible(connection)):
        raise LeanConflict("sop_approver")


def _people(connection, sids):
    names = history_names(connection, sids)
    return tuple(SopPerson(sid=sid, name=names.get(sid)) for sid in sids)


def next_procedure_number(db):
    # IDs are unique across sites, drafts, archives and released revisions. A
    # suggestion never reserves an ID. Save rechecks revision zero under lock.
    row = db.execute(
        "SELECT max(substring(procedure_id from 5)::numeric) AS last "
        "FROM companion_service.lean_procedures WHERE procedure_id ~ '^SOP-[0-9]{6,27}$'"
    ).fetchone()
    number = int(row["last"] or 0) + 1
    return f"SOP-{number:06d}" if number < 10**27 else None


def reviewers(connection, actor, query, _role):
    version, policy = tag_policy(connection)
    scope = query.scope
    sites = sop_sites.load(connection, policy)
    people = eligible(connection)
    names = preview = None
    if sites:
        names = sites.names(actor.sid, True)
        allowed = sites.allowed(actor.sid, True)
        if scope and scope.folder:
            allowed.intersection_update({root(scope.folder)})
        groups = tuple(g for g in policy.groups if (normalized(g.site) in allowed if g.site else allowed and g.tags))
        group_policy = policy.model_copy(update={"groups": groups})
        suggestions = tuple(tag for key in allowed for tag in sites.sites[key].tags)
        tags = labels(group_policy, kanban=False, private=suggestions)
        roster = set().union(*(sites.signers(sites.sites[key].name) for key in allowed))
        if actor.sid in sites.admins:
            roster.update(sites.admins)
        people = tuple(sid for sid in people if sid in roster)
        if scope and not scope.folder and not scope.copy_from:
            scope = None
    else:
        tags = labels(policy, kanban=False)
    route = plan(connection, policy, scope, actor.sid) if scope else None
    if scope and scope.copy_from:
        from .sop_site_copy import inspect_copy

        preview, _ = inspect_copy(connection, actor, sites, version, scope, route)
    return {
        "next_code": next_procedure_number(connection) if query.scope is None else None,
        "restricted_tags": tags,
        "tag_settings": shared_tag_settings(connection),
        "people": _people(connection, people),
        "route": route,
        "sites": names,
        "copy_preview": preview,
    }


def routing(connection, key, revision):
    return _people(
        connection,
        tuple(
            row["sid"]
            for row in connection.execute(
                "SELECT sid FROM companion_service.sop_reviewers WHERE procedure_id=%s AND revision=%s ORDER BY sid",
                (key, int(revision)),
            )
        ),
    )


def changed_links(connection, content):
    from .lean_instructions import approved_versions

    links = [step.link for step in content.steps if step.link]
    if not links:
        return ()
    versions = approved_versions(connection, {link.procedure_id for link in links})
    if any(link.procedure_id not in versions for link in links):
        raise LeanConflict("sop_link")
    return tuple(
        SopLink(procedure_id=key, revision=versions[key].current)
        for key in sorted({link.procedure_id for link in links if versions[link.procedure_id].current != link.revision})
    )


def request(connection, actor, command):
    key = "Q" + uuid4().hex[:30].upper()
    connection.execute(
        "INSERT INTO companion_service.sop_requests(request_id,version,requester,actor_sid,status,title,station,reason)"
        " VALUES (%s,1,%s,%s,'requested',%s,%s,%s)",
        (key, actor.sid, actor.sid, command.title, command.station, command.reason),
    )
    if command.site:
        version, policy = tag_policy(connection)
        selected = next((s.name for s in policy.sites if normalized(s.name) == normalized(command.site)), None)
        if not selected:
            raise LeanConflict("sop_site")
        connection.execute(
            "INSERT INTO companion_service.sop_request_sites(request_id,site,policy_revision) VALUES (%s,%s,%s)",
            (key, selected, version),
        )
    return "requested", 1, key


def decide(connection, actor, command):
    from .lean_instructions import approved_versions

    previous = connection.execute(
        "SELECT * FROM companion_service.sop_requests WHERE request_id=%s ORDER BY version DESC LIMIT 1",
        (command.request_id,),
    ).fetchone()
    if (
        not previous
        or str(previous["version"]) != command.expected_version
        or previous["status"] in ("completed", "declined")
    ):
        raise LeanConflict("stale_lean")
    if command.assignee:
        check_people(connection, (command.assignee,))
    link = command.link
    if link:
        latest = approved_versions(connection, [link.procedure_id]).get(link.procedure_id)
        if not latest or latest.current != link.revision:
            raise LeanConflict("sop_link")
    version = previous["version"] + 1
    connection.execute(
        "INSERT INTO companion_service.sop_requests(request_id,version,requester,actor_sid,status,title,station,reason,"
        "note,assignee,procedure_id,revision,created_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            command.request_id,
            version,
            previous["requester"],
            actor.sid,
            command.decision,
            previous["title"],
            previous["station"],
            previous["reason"],
            command.note,
            command.assignee or previous["assignee"],
            link.procedure_id if link else None,
            int(link.revision) if link else None,
            previous["created_at"],
        ),
    )
    return "saved" if command.decision == "assigned" else "resolved", version, command.request_id


def requests(connection, actor, query, role):
    supervisor = "procedures" in employee_systems(connection, actor, role).supervised
    restricted = blocked_ids(connection, actor.sid, supervisor)
    places = sop_sites.names(connection, actor.sid, supervisor)
    fields, join, where = "NULL::text AS site", "", ""
    allowed = []
    if places is not None:
        fields = "s.site"
        join = " LEFT JOIN companion_service.sop_request_sites s USING(request_id) "
        if role != "Administrator":
            keys = {normalized(place) for place in places}
            sites = connection.execute("SELECT DISTINCT site FROM companion_service.sop_request_sites")
            allowed = [[row["site"] for row in sites if normalized(row["site"]) in keys]]
            where = " AND s.site=ANY(%s::text[]) "
    rows = connection.execute(
        "SELECT r.*," + fields + " FROM (SELECT DISTINCT ON (request_id) * FROM companion_service.sop_requests WHERE "
        "(%s OR requester=%s) ORDER BY request_id,version DESC) r "
        + join
        + " WHERE (r.status IN ('completed','declined'))=%s "
        "AND (r.procedure_id IS NULL OR NOT r.procedure_id=ANY(%s::text[])) "
        + where
        + "ORDER BY r.changed_at DESC, r.request_id LIMIT 21 OFFSET %s",
        (supervisor, actor.sid, query.closed, restricted, *allowed, query.offset),
    ).fetchall()
    names = (
        history_names(connection, (row[k] for row in rows[:20] for k in ("requester", "actor_sid", "assignee")))
        if supervisor
        else {}
    )

    def person(sid):
        return SopPerson(sid=sid, name=names.get(sid)) if sid and supervisor else None

    entries = tuple(
        SopRequestRow(
            site=row["site"],
            request_id=row["request_id"],
            version=str(row["version"]),
            status=row["status"],
            title=row["title"],
            reason=row["reason"],
            station=row["station"],
            requester=person(row["requester"]),
            assignee=person(row["assignee"]),
            changed_by=person(row["actor_sid"]),
            note=row["note"],
            created_at=row["created_at"].isoformat(),
            changed_at=row["changed_at"].isoformat(),
            link=SopLink(procedure_id=row["procedure_id"], revision=str(row["revision"]))
            if row["procedure_id"]
            else None,
        )
        for row in rows[:20]
    )
    return {"items": entries, "next_offset": query.offset + 20 if len(rows) > 20 else None, "sites": places}


def require_assignee(connection, command):
    """Check the recipient after the sender and before returning even a saved receipt."""
    recipient = SopPerson(sid=command.assignee, name=None)
    principal = connection.execute(
        "SELECT role FROM companion_service.principals WHERE enabled AND sid=%s", (recipient.sid,)
    ).fetchone()
    if not principal or "procedures" not in employee_systems(connection, recipient, principal["role"]).supervised:
        raise LeanConflict("sop_assignee")
    try:
        if command.procedure_id in blocked_ids(connection, recipient.sid, True):
            raise LeanConflict("sop_assignee")
        require_visible_record(connection, recipient, principal["role"], command)
    except LeanConflict:
        # Keep the recipient's grants and other operation assignments private.
        raise LeanConflict("sop_assignee") from None


def assign(connection, actor, command):
    row = connection.execute(
        "SELECT (SELECT COALESCE(max(version),0) FROM companion_service.sop_assignments a "
        "WHERE a.record_id=e.record_id) AS version FROM companion_service.lean_records e "
        "WHERE e.record_id=%s AND e.procedure_id=%s AND e.revision=%s AND (e.held OR e.action='feedback') "
        "AND NOT EXISTS (SELECT 1 FROM companion_service.lean_resolutions r WHERE r.record_id=e.record_id)",
        (command.record_id, command.procedure_id, int(command.revision)),
    ).fetchone()
    if not row or str(row["version"]) != command.expected_version:
        raise LeanConflict("stale_lean")
    version = row["version"] + 1
    connection.execute(
        "INSERT INTO companion_service.sop_assignments(record_id,version,actor_sid,assignee) VALUES (%s,%s,%s,%s)",
        (command.record_id, version, actor.sid, command.assignee),
    )
    return "saved", version, command.record_id

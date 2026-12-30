"""Copy a current approval into a separately reviewed destination draft. Never move evidence."""

import json
from hashlib import sha256

from . import sop_sites
from .lean_values import LeanConflict, stored
from .sop_access import _active_access, tag_policy
from .sop_routing import SopRouteScope, plan
from .sop_scope import normalized, subject_keys
from .sop_site_values import SopSiteCopyPreview, SopSiteOrigin, root


def _audience(db, sites, scope):
    key = root(scope.folder)
    site = sites.sites[key]
    active = _active_access(db)
    supervisors = set(sites.signers(scope.folder)).intersection(sid for sid, lead in active.items() if lead)
    readers = set(site.members).intersection(sid for sid, lead in active.items() if not lead)
    selectors = set(subject_keys(scope.tags, scope.folder))
    for group in sites.policy.groups:
        if (not group.site or normalized(group.site) == key) and not selectors.isdisjoint(group.keys()):
            readers.intersection_update(group.members)
    return sorted(readers), sorted(supervisors)


def inspect_copy(db, actor, sites, version, scope, route):
    from .lean_instructions import _content, _latest, _library_held

    source = scope.copy_from
    if not sites or not source or not scope.procedure_id or scope.procedure_id in sites.roots:
        raise LeanConflict("sop_transfer")
    key = source.procedure_id
    before, after = sites.site(key), root(scope.folder)
    if (
        before == after
        or not {before, after} <= sites.allowed(actor.sid, True)
        or key in sites.blocked(actor.sid, True)
    ):
        raise LeanConflict("sop_transfer")
    latest = _latest(db, key)
    if not latest or latest.revision != source.revision or latest.status != "approved":
        raise LeanConflict("stale_lean")
    if _library_held(db, key):
        raise LeanConflict("lean_hold")
    content = _content(db, key, source.revision)
    if (
        scope.signoffs < content.signoffs
        or scope.tags != content.tags
        or any(s.link or s.document_source for s in content.steps)
    ):
        raise LeanConflict("sop_transfer")
    readers, supervisors = _audience(db, sites, scope)
    if actor.sid not in supervisors or not route or not route.independent:
        raise LeanConflict("sop_transfer")
    payload = [
        actor.sid,
        version,
        scope.model_dump(mode="json"),
        latest.changed_at,
        route.model_dump(mode="json"),
        readers,
        supervisors,
    ]
    digest = sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return SopSiteCopyPreview(
        source=source,
        source_site=sites.sites[before].name,
        destination_site=sites.sites[after].name,
        policy_revision=str(version),
        digest=digest,
        title=content.title,
        readers=len(readers),
        supervisors=len(supervisors),
        attachments=sum(int(bool(step.photo)) + len(step.media) for step in content.steps),
    ), content


def verify(db, actor, command):
    data = command.content
    if (
        command.expected_revision != "0"
        or command.expected_status is not None
        or command.handoff
        or command.expected_source_snapshot
    ):
        raise LeanConflict("sop_transfer")
    if not command.approvers and not command.pool_preview:
        raise LeanConflict("sop_unassigned")
    scope = SopRouteScope(
        procedure_id=data.procedure_id,
        copy_from=command.site_copy.source,
        folder=data.folder,
        tags=data.tags,
        signoffs=data.signoffs,
    )
    version, policy = tag_policy(db)
    route = plan(db, policy, scope, actor.sid)
    preview, content = inspect_copy(db, actor, sop_sites.load(db, policy), version, scope, route)
    expected = content.model_copy(
        update={
            "procedure_id": data.procedure_id,
            "folder": data.folder,
            "signoffs": data.signoffs,
            "revision_note": data.revision_note,
            "requires_reverification": True,
        }
    )
    if preview.digest != command.site_copy.reviewed or data != expected:
        raise LeanConflict("sop_transfer")
    origin = SopSiteOrigin(
        source=preview.source,
        source_site=preview.source_site,
        destination_site=preview.destination_site,
        policy_revision=preview.policy_revision,
    )
    return {media.sha256 for step in content.steps for media in step.media}, origin


def origin(db, sites, actor, key):
    if not sites:
        return None
    row = db.execute(
        "SELECT summary->'_site_copy' AS copy FROM companion_service.lean_procedures "
        "WHERE procedure_id=%s AND revision=1 AND summary ? '_site_copy'",
        (key,),
    ).fetchone()
    if not row:
        return None
    provenance = stored(SopSiteOrigin, row["copy"])
    if provenance.source.procedure_id in sites.blocked(actor.sid, True):
        return None
    return provenance

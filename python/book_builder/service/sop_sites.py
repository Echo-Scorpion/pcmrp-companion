"""Optional site boundaries for signed Procedures reads, changes and receipt replay."""

from collections import defaultdict

from .lean_values import LeanConflict
from .sop_scope import normalized
from .sop_site_schema import has_sop_sites
from .sop_site_values import SopSiteInventory, SopSiteTotals, root


def administrators(db):
    return {
        row["sid"]
        for row in db.execute("SELECT sid FROM companion_service.principals WHERE enabled AND role='Administrator'")
    }


def rows(db):
    # Preserve every historical folder and all dependencies, including unreleased
    # drafts that are absent from the approved reading-group projection.
    return db.execute("""
        SELECT p.procedure_id,p.revision,p.summary->>'folder' AS folder,
          s.revision IS NOT NULL AS approved, s.selectors,
          coalesce(s.children,ARRAY(SELECT step->'link'->>'procedure_id'
              FROM jsonb_array_elements(p.content->'steps') step
              WHERE step->'link'->>'procedure_id' IS NOT NULL)) AS children
        FROM companion_service.lean_procedures p
        LEFT JOIN companion_service.sop_read_subjects s USING(procedure_id,revision)
        ORDER BY p.procedure_id,p.revision
    """)


class Sites:
    def __init__(self, policy, admins, rows):
        self.policy = policy
        self.admins = admins
        self.sites = {normalized(item.name): item for item in policy.sites}
        self.roots = defaultdict(set)
        self.parents = defaultdict(set)
        self.released = set()
        self.latest = {}
        self.selectors = defaultdict(set)
        self.reader_limits = {
            (slug, entry.sid): {"tag:" + normalized(tag) for tag in entry.tags}
            for slug, site in self.sites.items()
            for entry in (site.reader_tags or ())
        }
        self.approved_tags = defaultdict(list)
        for row in rows:
            key = row["procedure_id"]
            self.roots[key].add(root(row["folder"]))
            self.latest[key] = (int(row["revision"]), row["approved"])
            if row["approved"]:
                self.released.add(key)
                self.selectors[key].update(row["selectors"] or ())
                if self.reader_limits:
                    self.approved_tags[key].append(frozenset(row["selectors"] or ()))
            for child in row["children"]:
                self.parents[child].add(key)

    def site(self, key):
        places = self.roots.get(key, set())
        return next(iter(places)) if len(places) == 1 and places <= self.sites.keys() else None

    def allowed(self, sid, supervisor):
        if sid in self.admins:
            return set(self.sites)
        return {key for key, item in self.sites.items() if sid in (item.supervisors if supervisor else item.members)}

    def names(self, sid, supervisor):
        allowed = self.allowed(sid, supervisor)
        return tuple(site.name for slug, site in self.sites.items() if slug in allowed)

    def managed(self, sid):
        return tuple(site.name for site in self.sites.values() if sid in site.managers)

    def people(self, sid, supervisor, *, folder=None):
        keys = self.allowed(sid, supervisor)
        if folder:
            keys.intersection_update({root(folder)})
        if not keys:
            return set()
        return self.admins.union(*(set(self.sites[key].members + self.sites[key].supervisors) for key in keys))

    def signers(self, folder):
        site = self.sites.get(root(folder))
        return self.admins.union(site.supervisors) if site else self.admins.copy()

    def propagated(self, hidden):
        pending = list(hidden)
        while pending:
            key = pending.pop()
            for parent in self.parents.get(key, ()):
                if parent not in hidden:
                    hidden.add(parent)
                    pending.append(parent)
        return hidden

    def blocked(self, sid, supervisor):
        if sid in self.admins:
            return set()
        allowed = self.allowed(sid, supervisor)
        hidden = {key for key in self.roots if self.site(key) not in allowed}
        hidden.update(self.parents.keys() - self.roots.keys())
        if not supervisor:
            restricted = defaultdict(set)
            for group in self.policy.groups:
                if sid not in group.members:
                    restricted[normalized(group.site) if group.site else ""].update(group.keys())
            for key, selectors in self.selectors.items():
                if not selectors.isdisjoint(restricted[""]) or not selectors.isdisjoint(restricted[self.site(key)]):
                    hidden.add(key)
                # A selected tag must match every released revision because
                # a signed reader can also open earlier releases by number.
                allowed_tags = self.reader_limits.get((self.site(key), sid))
                if allowed_tags and any(rule.isdisjoint(allowed_tags) for rule in self.approved_tags[key]):
                    hidden.add(key)
        return self.propagated(hidden).intersection(self.roots)

    def inventory(self, visitors, passes=0):
        totals = []
        for slug, item in self.sites.items():
            keys = sorted(key for key in self.roots if self.site(key) == slug)
            totals.append(
                SopSiteTotals(
                    name=item.name,
                    instructions=len(keys),
                    released=len(self.released.intersection(keys)),
                    pending=sum(not self.latest[key][1] for key in keys),
                    examples=tuple(keys[:12]),
                )
            )
        unknown = sorted(key for key in self.roots if not self.site(key))
        return SopSiteInventory(
            sites=tuple(totals),
            central_only=len(unknown),
            central_examples=tuple(unknown[:12]),
            visitor_links=visitors,
            linked_passes=passes,
        )


def load(db, policy=None, *, admins=None):
    if policy is None:
        from .sop_access import approval_policy

        policy = approval_policy(db)
    if not policy.sites:
        return None
    if not has_sop_sites(db):
        raise LeanConflict("sop_site")
    return Sites(policy, administrators(db) if admins is None else admins, rows(db))


def names(db, sid, supervisor):
    from .sop_access import approval_policy

    policy = approval_policy(db)
    if not policy.sites:
        return None
    return Sites(policy, administrators(db), ()).names(sid, supervisor)


def hidden_for(db, actor):
    """Optional site scope for another system, even when Procedures itself was disabled."""
    from .sop_access import _active_access

    layout = load(db)
    if not layout:
        return []
    active = _active_access(db, {actor.sid})
    if actor.sid not in active:
        return sorted(layout.roots)
    return sorted(layout.blocked(actor.sid, active[actor.sid]))


def _save_scope(context, actor, body):
    content = body.content
    key = content.procedure_id
    destination = root(content.folder)
    old = key in context.roots
    if actor.sid not in context.admins and key in context.blocked(actor.sid, True):
        raise LeanConflict("lean_missing")
    if old and (context.roots[key] != {destination}):
        raise LeanConflict("sop_transfer")
    if destination not in context.allowed(actor.sid, True):
        if not (old and actor.sid in context.admins and context.site(key) is None):
            raise LeanConflict("sop_site")
    signers = context.signers(content.folder)
    if not signers.issuperset(body.approvers) or (body.handoff and not signers.issuperset(body.handoff.contributors)):
        raise LeanConflict("sop_approver")
    blocked = context.blocked(actor.sid, True)
    for step in content.steps:
        if step.link and (
            step.link.procedure_id in blocked or context.roots.get(step.link.procedure_id) != {destination}
        ):
            raise LeanConflict("sop_link")
    if body.site_copy:
        source = body.site_copy.source.procedure_id
        if (
            source in blocked
            or context.site(source) not in context.allowed(actor.sid, True)
            or context.site(source) == destination
        ):
            raise LeanConflict("sop_transfer")


def _request_scope(db, context, actor, body):
    row = db.execute(
        "SELECT q.requester,q.procedure_id,s.site FROM companion_service.sop_requests q "
        "LEFT JOIN companion_service.sop_request_sites s USING(request_id) "
        "WHERE q.request_id=%s ORDER BY q.version DESC LIMIT 1",
        (body.request_id,),
    ).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    key = normalized(row["site"]) if row["site"] else None
    if actor.sid not in context.admins and key not in context.allowed(actor.sid, True):
        raise LeanConflict("lean_missing")
    if body.assignee and body.assignee not in context.signers(row["site"]):
        raise LeanConflict("sop_approver")
    if body.link:
        from .sop_access import missing_permissions

        target = body.link.procedure_id
        if (
            key != context.site(target)
            or target in context.blocked(actor.sid, True)
            or missing_permissions(db, {target}, {row["requester"]})
        ):
            raise LeanConflict("sop_link")


def authorize(db, actor, role, body):
    """Run under the service state lock before dispatch, including command receipts."""
    from .lean_procedures import SaveProcedure
    from .sop_access import SopAccessChange, SopAccessQuery, approval_policy
    from .sop_feedback_policy import SopFeedbackChange, SopFeedbackQuery
    from .sop_post_values import ManagePost
    from .sop_review import SopDecision, SopRequest
    from .sop_routing import SopReviewersQuery
    from .systems import employee_systems

    if isinstance(body, (SopAccessChange, SopAccessQuery)):
        return
    policy = approval_policy(db)
    if not policy.sites:
        if (
            (isinstance(body, SaveProcedure) and body.site_copy)
            or (isinstance(body, SopRequest) and body.site)
            or (isinstance(body, SopReviewersQuery) and body.scope and body.scope.copy_from)
        ):
            raise LeanConflict("sop_site")
        return
    supervisor = "procedures" in employee_systems(db, actor, role).supervised
    if isinstance(body, ManagePost):
        raise LeanConflict("sop_site")
    if isinstance(body, (SopFeedbackQuery, SopFeedbackChange)) and not body.procedure_id and role != "Administrator":
        raise LeanConflict("lean_missing")
    if isinstance(body, SopRequest):
        if not body.site or normalized(body.site) not in Sites(policy, administrators(db), ()).allowed(
            actor.sid, supervisor
        ):
            raise LeanConflict("sop_site")
        return
    key = getattr(body, "procedure_id", None)
    scope = body.scope if isinstance(body, SopReviewersQuery) else None
    if not (key or scope or isinstance(body, (SaveProcedure, SopDecision))):
        return
    context = load(db, policy)
    if isinstance(body, SaveProcedure):
        _save_scope(context, actor, body)
    elif isinstance(body, SopDecision):
        _request_scope(db, context, actor, body)
    else:
        blocked = context.blocked(actor.sid, supervisor)
        if (
            key in blocked
            or scope
            and (scope.procedure_id in blocked or scope.copy_from and scope.copy_from.procedure_id in blocked)
        ):
            raise LeanConflict("lean_missing")
        if (
            scope
            and scope.folder
            and root(scope.folder) not in context.allowed(actor.sid, True)
            and actor.sid not in context.admins
        ):
            raise LeanConflict("sop_site")
        if (
            scope
            and scope.procedure_id in context.roots
            and scope.folder
            and context.roots[scope.procedure_id] != {root(scope.folder)}
        ):
            raise LeanConflict("sop_transfer")

"""Review site memberships and the exposure change under the existing signed access policy."""

from . import sop_post_schema, sop_sites
from .lean_values import LeanConflict
from .skills_station_schema import has_skills_station
from .sop_scope import normalized
from .sop_site_schema import has_sop_sites
from .sop_site_values import root


def _posts(db):
    if not sop_post_schema.available(db):
        return ()
    rows = db.execute("""
        SELECT target,version FROM (
            SELECT DISTINCT ON (target) target,version,token FROM companion_service.sop_posts
            ORDER BY target,version DESC
        ) last WHERE token IS NOT NULL ORDER BY target
    """)
    return tuple((row["target"], row["version"]) for row in rows)


def _passes(db):
    if not has_skills_station(db):
        return ()
    rows = db.execute("""
        WITH current_pass AS (
            SELECT DISTINCT ON (subject) subject,version,fingerprint FROM companion_service.skills_passes
            WHERE subject <> 'STATION' ORDER BY subject,version DESC
        )
        SELECT p.subject,p.version FROM current_pass p
        JOIN companion_service.skills_assignments a ON a.code=p.subject
        JOIN companion_service.skills_courses c ON (c.course_id,c.version)=(a.course_id,a.revision)
        WHERE p.fingerprint IS NOT NULL AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(c.course->'sections') part,
            jsonb_array_elements(part->'items') item WHERE item->>'procedure_id' IS NOT NULL
        ) ORDER BY p.subject
    """)
    return tuple((row["subject"], row["version"]) for row in rows)


def retire_posts(db, actor):
    # Old codes cannot become live again if a company later leaves site mode.
    for subject, version in _passes(db):
        db.execute(
            "INSERT INTO companion_service.skills_passes(subject,version,granted_by) VALUES (%s,%s,%s)",
            (subject, version + 1, actor.sid),
        )
    if not sop_post_schema.available(db):
        return
    for target, version in _posts(db):
        db.execute(
            "INSERT INTO companion_service.sop_posts(target,version,actor_sid) VALUES (%s,%s,%s)",
            (target, version + 1, actor.sid),
        )
    db.execute("DELETE FROM companion_service.sop_post_visitors")


def details(db, policy):
    if not has_sop_sites(db):
        return {}
    admins = sop_sites.administrators(db)
    current = sop_sites.load(db, policy, admins=admins)
    return {
        "site_admins": tuple(sorted(admins)),
        "site_inventory": current.inventory(len(_posts(db)), len(_passes(db))) if current else None,
    }


def _settings(policy):
    return (policy.sites, tuple(g for g in policy.groups if g.site), tuple(r for r in policy.routes if r.site))


def _check(policy, admins, readers, supervisors):
    available = set(supervisors) - admins
    for site in policy.sites:
        if not site.reader_slots <= set(readers) or not set(site.supervisors) <= available:
            raise LeanConflict("sop_site")
    for group in policy.groups:
        if group.site:
            site = next(s for s in policy.sites if normalized(s.name) == normalized(group.site))
            if not set(group.members) <= set(site.members):
                raise LeanConflict("sop_site")
    for rule in policy.routes:
        for site in policy.sites:
            key = normalized(site.name)
            if rule.site and normalized(rule.site) != key:
                continue
            if rule.tags or any(root(folder) == key for folder in rule.folders):
                if not set(rule.required) <= admins.union(site.supervisors):
                    raise LeanConflict("sop_site")


def review(db, prior, policy, readers, supervisors):
    if not prior.sites and not policy.sites:
        return {}, None, None
    if not has_sop_sites(db):
        raise LeanConflict("sop_site")
    # A legacy client can omit new fields. Removing access limits requires an
    # explicit, centrally reviewed list, even when the list will be empty.
    current = {normalized(site.name): site for site in policy.sites}
    for before in prior.sites:
        if not before.reader_tags:
            continue
        after = current.get(normalized(before.name))
        if (
            after is None
            or after.reader_tags is None
            and any(entry.sid in after.members for entry in before.reader_tags)
        ):
            raise LeanConflict("sop_site")
    admins = sop_sites.administrators(db)
    _check(policy, admins, readers, supervisors)
    changed = _settings(prior) != _settings(policy)
    posts = _posts(db)
    passes = _passes(db)
    layout = sop_sites.Sites(policy, admins, sop_sites.rows(db))
    inventory = layout.inventory(len(posts), len(passes)) if policy.sites else None
    exposure = [(key, *layout.latest[key], sorted(places)) for key, places in sorted(layout.roots.items())]
    return (
        {"sites_changed": changed, "site_inventory": inventory},
        [exposure, sorted(admins), posts, passes],
        layout if policy.sites else None,
    )

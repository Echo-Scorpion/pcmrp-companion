"""Opt-in sharing. A folder indexes explicitly shared approvals only, never the whole library."""

from secrets import token_hex

from . import lean_instructions, sop_access, sop_post_schema
from .employee_auth import verifier
from .lean_values import LeanConflict, uncached_grid
from .skills_station import training_origin
from .sop_post_values import PublicItem
from .systems import require_system


def origin():
    value = training_origin("PCMRP_POSTED_ORIGIN")
    return value if value and len(value) <= 100 else None


def prepare(store, actor, body, command_id):
    if not body.password:
        return None
    with store.transaction() as db:
        require_system(db, actor, "procedures", supervise=True)
        sop_access.require_manager(db, actor)
    # A new UUID per publish, stable for replay. Domain separation from employee sign-in.
    salt = command_id.bytes
    return salt, verifier(body.password, salt)


def current(db, key):
    return db.execute(
        "SELECT *,expires_at>clock_timestamp() AS active FROM companion_service.sop_posts "
        "WHERE target=%s ORDER BY version DESC LIMIT 1",
        (key,),
    ).fetchone()


def enabled_owner(db, owner):
    return bool(
        db.execute(
            "SELECT 1 FROM companion_service.principals p WHERE enabled AND role='Administrator' AND sid=%s "
            "AND (SELECT mode FROM companion_service.system_changes WHERE system_id='procedures' "
            "ORDER BY revision DESC LIMIT 1)<>'off'",
            (owner,),
        ).fetchone()
    )


def live(db, key, *, blocked=None):
    """Only standalone approvals free of private sources, holds and restricted steps."""
    if key in (sop_access.blocked_ids(db, None, False) if blocked is None else blocked):
        return None
    approval = lean_instructions._latest(db, key, approved=True)
    if not approval or lean_instructions._library_held(db, key):
        return None
    content = lean_instructions._content(db, key, approval.revision)
    # A visitor has no signed access to a child. Removing a current link
    # would silently omit a required operation from both the phone and PDF.
    if any(step.document_source or step.link for step in content.steps):
        return None
    return approval.revision, content


def _folder_path(value):
    return tuple(part.strip().casefold() for part in value.split("/"))


def listing(db, folder):
    prefix = _folder_path(folder)
    # Restrict the SQL result before decoding any media. A matching folder alone
    # never grants access to a child. A password on one child still applies there.
    rows = db.execute("""
        WITH links AS (SELECT DISTINCT ON (target) * FROM companion_service.sop_posts
                        WHERE folder IS NULL ORDER BY target,version DESC)
        SELECT l.token,l.target,l.verifier IS NOT NULL AS protected,p.summary->>'folder' AS folder
        FROM links l JOIN companion_service.principals a ON l.actor_sid=a.sid AND a.enabled AND a.role='Administrator'
        CROSS JOIN LATERAL (
            SELECT p.summary FROM companion_service.lean_procedures p
            JOIN companion_service.lean_reviews r USING(procedure_id,revision)
            WHERE p.procedure_id=substr(l.target,5) AND r.outcome='approved' ORDER BY p.revision DESC LIMIT 1
        ) p
        WHERE l.token IS NOT NULL AND l.expires_at>clock_timestamp()
        ORDER BY l.target
        """).fetchall()
    printable = sop_access.reader_print(db, False)
    blocked = set(sop_access.blocked_ids(db, None, False))
    result = []
    for record in rows:
        if not record["folder"] or _folder_path(record["folder"])[: len(prefix)] != prefix:
            continue
        key = record["target"][4:]
        value = live(db, key, blocked=blocked)
        if value:
            revision, content = value
            result.append(
                PublicItem(
                    title=content.title,
                    token=record["token"],
                    revision=revision,
                    protected=record["protected"],
                    printable=printable,
                )
            )
    return sorted(result, key=lambda item: item.title.casefold())


def _links(host, row, printable):
    views = ("folder",) if row["folder"] else ("steps", "pdf") if printable else ("steps",)
    result = {}
    for view in views:
        url = f"{host}/posted/#{view}={row['token']}"
        result[view] = {"url": url, "grid": uncached_grid(url)}
    return result


def status(db, _actor, query, _role):
    ready = sop_post_schema.available(db)
    host = origin() if ready else None
    row = current(db, query.key) if ready else None
    live_guide = live(db, query.procedure_id) if query.procedure_id else None
    count = len(listing(db, query.folder)) if query.folder and host else 0
    available = bool(host and (live_guide or count))
    active = bool(available and row and row["active"] and enabled_owner(db, row["actor_sid"]))
    reason = None
    if not host:
        reason = "Visitor links need a separate HTTPS site. Ask the service owner to configure it."
    elif not available:
        reason = (
            "Share at least one approved guide inside this folder first."
            if query.folder
            else "Choose a standalone approved procedure without linked steps, private sources, active holds or restricted tags."
        )
    elif row and row["token"] and not active:
        reason = "The previous link expired or its owner no longer has permission. Create a new link."
    return {
        "version": str(row["version"] if row else 0),
        "origin": host,
        "available": available,
        "active": active,
        "revision": live_guide[0] if live_guide else None,
        "protected": bool(row and row["verifier"]),
        "expires_at": row["expires_at"].isoformat() if row and row["expires_at"] else None,
        "token": row["token"] if active else None,
        "links": _links(host, row, sop_access.reader_print(db, False)) if active else {},
        "count": count,
        "reason": reason,
    }


def change(db, actor, body, secret):
    if not sop_post_schema.available(db):
        raise LeanConflict("sop_post_disabled")
    previous = current(db, body.key)
    version = previous["version"] if previous else 0
    if str(version) != body.expected_version:
        raise LeanConflict("stale_lean")
    token = None
    if body.action == "publish":
        if not origin():
            raise LeanConflict("sop_post_disabled")
        if body.procedure_id:
            release = live(db, body.procedure_id)
            if not release:
                raise LeanConflict("sop_post_disabled")
            if body.revision != release[0]:
                raise LeanConflict("stale_lean")
        elif not listing(db, body.folder):
            raise LeanConflict("sop_post_disabled")
        token = token_hex(16).upper()
    elif not previous or not previous["token"]:
        raise LeanConflict("stale_lean")
    version += 1
    db.execute(
        "INSERT INTO companion_service.sop_posts(target,version,token,folder,approved_revision,expires_at,"
        "actor_sid,salt,verifier) VALUES(%s,%s,%s,%s,%s,clock_timestamp()+make_interval(days=>%s),%s,%s,%s)",
        (
            body.key,
            version,
            token,
            body.folder,
            int(body.revision) if body.revision else None,
            body.days,
            actor.sid,
            *(secret or (None, None)),
        ),
    )
    if previous and previous["token"]:
        db.execute("DELETE FROM companion_service.sop_post_visitors WHERE token=%s", (previous["token"],))
    return "sop_configured", version, body.procedure_id or "Folder"

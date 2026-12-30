"""Only a current user manager can turn an inbox proof into an invitation."""

import hmac
from hashlib import sha256

from . import employee_entry_access
from .account_profile_mail import OutboxUnavailable
from .employee_admin import reserved_username, username_exists
from .employee_entry_store import cleanup, existing, forget, issue, policy, routing
from .identity_schema import current_policy
from .store import Forbidden
from .users import authorize_permission


def pending(store, actor, offset):
    with store.transaction() as db:
        role = authorize_permission(db, actor, "manage_users")
        route = routing(store)
        identity = current_policy(db)
        required = identity["mode"] == "required_mfa"
        setting = policy(db)
        rows = []
        if route and not required:
            rows = db.execute(
                "SELECT request_id,address AS email,display_name,coalesce(verified_at,created_at) AS received_at,"
                "approval->>'username' AS username,expires_at FROM companion_service.entry_cases c "
                "WHERE (status='waiting' OR (kind='activate' AND status='challenge' AND EXISTS("
                "SELECT 1 FROM companion_service.principals p WHERE p.sid=c.manager_sid AND p.enabled AND NOT p.removed "
                "AND p.access_revision=c.manager_revision AND (p.role='Administrator' OR p.manage_users)))) "
                "AND expires_at>clock_timestamp() AND route=%s AND identity_revision=%s AND (policy=%s OR "
                "(kind='activate' AND NOT by_request)) AND split_part(address,'@',2)=ANY(%s::text[]) "
                "ORDER BY received_at,request_id LIMIT 51 OFFSET %s",
                (route.binding, identity["revision"], setting["revision"], list(route.domains), offset),
            ).fetchall()
        return {
            "mail_ready": bool(route),
            "company_required": required,
            "can_configure": role == "Administrator",
            "revision": str(setting["revision"]),
            "domains": setting["domains"],
            "available_domains": list(route.domains) if route else [],
            "procedure_options": employee_entry_access.options(db, actor.sid) if route and not required else [],
            "requests": [
                {k: v for k, v in row.items() if k not in {"username", "expires_at"}}
                for row in rows[:50]
                if not row["username"]
            ],
            "invitations": [row for row in rows[:50] if row["username"]],
            "next_offset": offset + 50 if len(rows) > 50 else None,
        }


def _domains(db, actor, command, route, revision):
    if command.domains and (not route or not set(command.domains).issubset(route.domains)):
        return "unavailable", None, revision
    db.execute(
        "INSERT INTO companion_service.entry_policy(revision,domains,manager) VALUES (%s,%s,%s)",
        (revision + 1, sorted(command.domains), actor.sid),
    )
    # Previously verified addresses cannot silently become eligible again.
    db.execute(
        "UPDATE companion_service.entry_cases SET status='cancelled',address=NULL,display_name=NULL,digest=NULL,approval=NULL "
        "WHERE (kind='join' OR by_request) AND address IS NOT NULL"
    )
    return "configured", None, revision + 1


def _invite(db, actor, command, email, route):
    if db.execute(
        "SELECT 1 FROM companion_service.entry_cases WHERE lower(address)=lower(%s) AND kind='activate'", (email,)
    ).fetchone():
        return "taken", None
    if (
        username_exists(db, command.username)
        or db.execute(
            "SELECT 1 FROM companion_service.entry_cases WHERE lower(approval->>'username')=lower(%s)",
            (command.username,),
        ).fetchone()
    ):
        return "duplicate_username", None
    if db.execute(
        "SELECT count(*)>=25 AS busy FROM companion_service.entry_cases "
        "WHERE manager_sid=%s AND created_at>clock_timestamp()-interval '15 minutes'",
        (actor.sid,),
    ).fetchone()["busy"]:
        return "unavailable", None
    with db.transaction():
        if not issue(db, route, "activate", email, approved=(actor.sid, command)):
            raise OutboxUnavailable
        if command.request_id is not None:
            forget(db, command.request_id, "done")
        else:
            db.execute(
                "UPDATE companion_service.entry_cases SET status='cancelled',address=NULL,display_name=NULL,"
                "digest=NULL WHERE kind='join' AND lower(address)=lower(%s)",
                (email,),
            )
        return "invited", None


def _apply(db, actor, command, route, reserved):
    setting = policy(db)
    revision = setting["revision"]
    if command.expected_revision != str(revision):
        return "stale_policy", None, revision
    identity = current_policy(db)
    if command.action == "domains":
        if command.domains and identity["mode"] == "required_mfa":
            return "unavailable", None, revision
        return _domains(db, actor, command, route, revision)
    if command.action == "withdraw":
        job = db.execute(
            "SELECT request_id FROM companion_service.entry_cases WHERE kind='activate' AND status='challenge' AND request_id=%s FOR UPDATE",
            (command.request_id,),
        ).fetchone()
        if not job:
            return "stale_request", None, revision
        forget(db, command.request_id)
        return "withdrawn", None, revision
    email = command.email
    if command.request_id is not None:
        request = db.execute(
            "SELECT address FROM companion_service.entry_cases WHERE request_id=%s AND status='waiting' "
            "AND policy=%s AND identity_revision=%s AND expires_at>clock_timestamp() FOR UPDATE",
            (command.request_id, revision, identity["revision"]),
        ).fetchone()
        if not request or request["address"].split("@")[1] not in setting["domains"]:
            return "stale_request", None, revision
        if command.action == "decline":
            forget(db, command.request_id)
            return "declined", None, revision
        email = request["address"]
    if not route or not route.accepts(email) or identity["mode"] == "required_mfa":
        return "unavailable", None, revision
    if reserved:
        return "duplicate_username", None, revision
    if existing(db, email):
        return "taken", None, revision
    if not employee_entry_access.current(db, actor.sid, command.procedure_access):
        return "stale_policy", None, revision
    try:
        status, sid = _invite(db, actor, command, email, route)
    except OutboxUnavailable:
        return "unavailable", None, revision
    return status, sid, revision


def decide(store, actor, command, command_id):
    reserved = reserved_username(store, actor, command.username) if command.username else False
    fingerprint = sha256(command.model_dump_json().encode()).digest()
    with store.transaction(write=True) as db:
        authorize_permission(db, actor, "manage_users")
        store.state(db, lock=True)
        role = authorize_permission(db, actor, "manage_users")
        if command.action == "domains" and role != "Administrator":
            raise Forbidden("Only an administrator can choose work domains")
        previous = db.execute(
            "SELECT fingerprint,outcome,sid,revision FROM companion_service.entry_commands "
            "WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, command_id),
        ).fetchone()
        if previous:
            same = hmac.compare_digest(previous["fingerprint"], fingerprint)
            return {
                "status": previous["outcome"] if same else "changed_command",
                "sid": previous["sid"] if same else None,
                "revision": str(previous["revision"]),
            }
        route = routing(store)
        cleanup(db, route)
        status, sid, revision = _apply(db, actor, command, route, reserved)
        db.execute(
            "INSERT INTO companion_service.entry_commands(actor_sid,command_id,assertion_id,fingerprint,"
            "request_id,sid,outcome,revision) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (actor.sid, command_id, actor.assertion_id, fingerprint, command.request_id, sid, status, revision),
        )
        return {"status": status, "sid": sid, "revision": str(revision)}

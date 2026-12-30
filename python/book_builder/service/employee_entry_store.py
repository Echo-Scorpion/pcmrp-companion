"""One mailbox proof is valid only for its purpose, employee and current policy."""

import hmac
import secrets
from datetime import timedelta
from hashlib import sha256
from time import monotonic, sleep
from uuid import uuid4

from psycopg.types.json import Jsonb

from . import employee_entry_access
from .account_profile_mail import OutboxUnavailable, bound
from .account_profile_store import prune_profiles
from .employee_admin import create_confirmed, username_exists
from .employee_auth import _set_password, verifier
from .employee_entry import ApprovedGrant
from .identity_schema import current_policy
from .private_mail_transport import MailRoute


def routing(store):
    outbox = bound(store)
    route = outbox.entry_route if outbox else None
    if isinstance(route, MailRoute) and route.instance_id == store.database.instance_id and route.current():
        return route
    return None


def policy(db):
    return db.execute(
        "SELECT revision,domains FROM companion_service.entry_policy ORDER BY revision DESC LIMIT 1"
    ).fetchone()


def now(db):
    return db.execute("SELECT clock_timestamp() AS instant").fetchone()["instant"]


def digest(value):
    return sha256(value.encode("ascii")).digest()


def forget(db, request_id, status="cancelled", sid=None):
    db.execute(
        "UPDATE companion_service.entry_cases SET status=%s,address=NULL,display_name=NULL,digest=NULL,"
        "approval=NULL,sid=coalesce(sid,%s) WHERE request_id=%s",
        (status, sid, request_id),
    )


def cleanup(db, route):
    prune_profiles(db, now(db))
    db.execute("DELETE FROM companion_service.entry_limits WHERE created_at<clock_timestamp()-interval '1 hour'")
    db.execute(
        "UPDATE companion_service.entry_cases c SET status='cancelled',address=NULL,display_name=NULL,digest=NULL,approval=NULL "
        "WHERE address IS NOT NULL AND (expires_at<=clock_timestamp() OR identity_revision<>%s "
        "OR route<>coalesce(%s,route) OR (manager_sid IS NOT NULL AND NOT EXISTS("
        "SELECT 1 FROM companion_service.principals p WHERE p.sid=c.manager_sid AND p.enabled AND NOT p.removed "
        "AND p.access_revision=c.manager_revision AND (p.role='Administrator' OR p.manage_users))))",
        (current_policy(db)["revision"], route.binding if route else None),
    )


def _limited(db, action, email):
    key = digest(action + " " + email.lower())
    limit = db.execute(
        "SELECT count(*) FILTER (WHERE destination=%s)>=3 OR "
        "count(*) FILTER (WHERE created_at>clock_timestamp()-interval '1 minute')>=40 AS busy "
        "FROM companion_service.entry_limits",
        (key,),
    ).fetchone()["busy"]
    if not limit:
        db.execute("INSERT INTO companion_service.entry_limits(destination) VALUES (%s)", (key,))
    return limit


def existing(db, email):
    return db.execute(
        "SELECT 1 FROM companion_service.account_profiles WHERE lower(coalesce(contact,pending))=lower(%s)", (email,)
    ).fetchone()


def credential(db, email, *, lock=False):
    # A pending invitation is not a recovery address. Windows, temporary
    # credentials and privileged users retain their existing recovery path.
    return db.execute(
        "SELECT c.sid,c.username,c.salt,c.verifier,p.access_revision,a.revision AS profile_revision,a.contact AS email "
        "FROM companion_service.account_profiles a JOIN companion_service.principals p USING(sid) "
        "JOIN companion_service.employee_credentials c USING(sid) WHERE p.enabled AND NOT p.removed "
        "AND p.role<>'Administrator' AND NOT p.manage_users AND c.temporary_until IS NULL "
        "AND lower(a.contact)=lower(%s)" + (" FOR UPDATE OF c" if lock else ""),
        (email,),
    ).fetchone()


def _manager(db, sid):
    return db.execute(
        "SELECT access_revision FROM companion_service.principals WHERE sid=%s "
        "AND enabled AND NOT removed AND (role='Administrator' OR manage_users)",
        (sid,),
    ).fetchone()


def _current(db, ticket, route, *, lock=False):
    identity = current_policy(db)
    if (
        ticket["identity_revision"] != identity["revision"]
        or identity["mode"] == "required_mfa"
        or ticket["expires_at"] <= now(db)
        or ticket["attempts"] >= 5
        or route.binding != ticket["route"]
    ):
        return None
    email = ticket["address"]
    if ticket["kind"] == "recover":
        row = credential(db, email, lock=lock)
        if (
            row
            and all(row[k] == ticket[k] for k in ("sid", "access_revision", "profile_revision"))
            and sha256(row["salt"]).digest() == ticket["credential_stamp"]
        ):
            return row
        return None
    if existing(db, email):
        return None
    if ticket["kind"] == "join" or ticket["by_request"]:
        setting = policy(db)
        if setting["revision"] != ticket["policy"] or email.split("@")[1] not in setting["domains"]:
            return None
    if ticket["kind"] == "join":
        return {"email": email}
    manager = _manager(db, ticket["manager_sid"])
    grant = ApprovedGrant.model_validate(ticket["approval"])
    if manager and manager["access_revision"] == ticket["manager_revision"] and not username_exists(db, grant.username):
        if not employee_entry_access.current(db, ticket["manager_sid"], grant.procedure_access):
            return None
        return {"email": email, "username": grant.username, "grant": grant}
    return None


def match(db, ticket, proof, route, *, lock=False):
    if not ticket or ticket["status"] != "challenge" or not hmac.compare_digest(digest(proof), ticket["digest"]):
        return None
    return _current(db, ticket, route, lock=lock)


def issue(db, route, action, email, *, display_name=None, approved=None):
    from .employee_entry_mail import queue

    stamp = now(db)
    config = policy(db)
    identity = current_policy(db)
    if identity["mode"] == "required_mfa" or not route or not route.accepts(email):
        return False
    row = {}
    sid = revision = approval = None
    by_request = False
    if action == "join":
        if (
            email.split("@")[1] not in config["domains"]
            or existing(db, email)
            or db.execute(
                "SELECT 1 FROM companion_service.entry_cases WHERE kind='activate' AND lower(address)=lower(%s)",
                (email,),
            ).fetchone()
        ):
            return False
    elif action == "activate":
        sid, command = approved
        manager = _manager(db, sid)
        if not manager:
            return False
        revision = manager["access_revision"]
        by_request = command.request_id is not None
        grant = ApprovedGrant(
            username=command.username.lower(),
            display_name=command.display_name,
            permissions=command.permissions,
            purchase_limit=command.purchase_limit,
            procedure_access=command.procedure_access,
        )
        approval = Jsonb(grant.model_dump(mode="json"))
        display_name = grant.display_name
    else:
        row = credential(db, email, lock=True)
        if not row:
            return False
        email = row["email"]
    prior = db.execute(
        "SELECT request_id,status,expires_at FROM companion_service.entry_cases "
        "WHERE lower(address)=lower(%s) AND kind=%s FOR UPDATE",
        (email, action),
    ).fetchone()
    if prior:
        if prior["status"] == "waiting" or action == "activate":
            return False
        forget(db, prior["request_id"])
    key = uuid4()
    code = secrets.token_hex(16)
    expiry = stamp + (timedelta(hours=24) if action == "activate" else timedelta(minutes=15))
    db.execute(
        "INSERT INTO companion_service.entry_cases(request_id,kind,address,display_name,policy,"
        "identity_revision,sid,access_revision,profile_revision,credential_stamp,digest,expires_at,"
        "route,manager_sid,manager_revision,approval,by_request) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            key,
            action,
            email,
            display_name,
            config["revision"],
            identity["revision"],
            row.get("sid"),
            row.get("access_revision"),
            row.get("profile_revision"),
            sha256(row["salt"]).digest() if row else None,
            digest(code),
            expiry,
            route.binding,
            sid,
            revision,
            approval,
            by_request,
        ),
    )
    queue(db, route, key, expiry, code)
    return True


def begin(store, command):
    # Always acknowledge a well-formed request in the same way. Protect the
    # service before waiting, and return its database lease before the delay.
    started = monotonic()
    try:
        with store.transaction(write=True) as db:
            store.state(db, lock=True)
            route = routing(store)
            cleanup(db, route)
            if not _limited(db, command.action, command.email):
                issue(db, route, command.action, command.email, display_name=command.display_name)
    except OutboxUnavailable:
        pass
    sleep(max(0, 0.18 - (monotonic() - started)))
    return "requested"


def _used(db, ticket, person, command, route):
    from .employee_entry_mail import queue

    key = ticket["request_id"]
    if ticket["kind"] == "join":
        db.execute(
            "UPDATE companion_service.entry_cases SET status='waiting',digest=NULL,verified_at=clock_timestamp(),"
            "expires_at=clock_timestamp()+interval '7 days' WHERE request_id=%s",
            (key,),
        )
        return "waiting"
    if command.action == "activate":
        status, sid, _ = create_confirmed(db, ticket["manager_sid"], person["grant"], command.new_password)
        if status != "applied":
            return "invalid"
        employee_entry_access.enroll(db, ticket, person["grant"], sid)
        db.execute(
            "INSERT INTO companion_service.account_profiles(sid,revision,contact) VALUES (%s,2,%s)",
            (sid, person["email"]),
        )
        forget(db, key, "done", sid)
        return "ready"
    sid = person["sid"]
    if hmac.compare_digest(verifier(command.new_password, person["salt"]), person["verifier"]):
        return "invalid"
    _set_password(db, sid, command.new_password, temporary=False)
    db.execute("DELETE FROM companion_service.account_proofs WHERE sid=%s", (sid,))
    forget(db, key, "done")
    queue(db, route, key, now(db) + timedelta(hours=1), None)
    return "updated"


def apply_code(store, command):
    try:
        with store.transaction(write=True) as db:
            store.state(db, lock=True)
            route = routing(store)
            ticket = db.execute(
                "SELECT * FROM companion_service.entry_cases WHERE kind=%s AND "
                "lower(address)=lower(%s) AND status='challenge' FOR UPDATE",
                (command.action, command.email),
            ).fetchone()
            if not ticket or not route or not route.accepts(command.email):
                return "invalid"
            person = match(db, ticket, command.code.get_secret_value(), route, lock=True)
            if not person:
                if ticket["attempts"] >= 4 or ticket["expires_at"] <= now(db):
                    forget(db, ticket["request_id"])
                else:
                    db.execute(
                        "UPDATE companion_service.entry_cases SET attempts=attempts+1 WHERE request_id=%s",
                        (ticket["request_id"],),
                    )
                return "invalid"
            return _used(db, ticket, person, command, route)
    except (OutboxUnavailable, employee_entry_access.ScopeChanged):
        return "invalid"

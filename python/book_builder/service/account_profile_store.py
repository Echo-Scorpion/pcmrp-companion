"""Profile state transitions under the same enrollment lock as user management."""

import hmac
import secrets
from datetime import timedelta
from hashlib import sha256
from uuid import uuid4

from .account_profile_mail import OutboxUnavailable
from .account_profile_personal import save as save_personal


def summary(db, sid):
    return db.execute(
        "SELECT p.sid,p.role,p.access_revision,coalesce(a.revision,1) AS revision,a.contact,"
        "CASE WHEN a.pending_until>clock_timestamp() AND a.pending_access=p.access_revision THEN a.pending END AS pending,"
        "p.role='Administrator' AND NOT EXISTS(SELECT 1 FROM companion_service.principals o "
        "WHERE o.enabled AND o.role='Administrator' AND o.sid<>p.sid) AS last_admin "
        "FROM companion_service.principals p LEFT JOIN companion_service.account_profiles a ON a.sid=p.sid "
        "WHERE p.enabled AND NOT p.removed AND p.sid=%s",
        (sid,),
    ).fetchone()


def blocked(row, outbox):
    if row["last_admin"]:
        return "last_admin"
    if not outbox:
        return "mail_unavailable"
    if not row["contact"]:
        return "verification_required"
    return None


def _digest(code):
    return sha256(code.encode("ascii")).digest() if code else None


def _session(actor):
    # A challenge belongs to the same Windows identity or the exact managed desktop session.
    return sha256(actor.session_digest.encode("ascii")).hexdigest() if actor.session_digest else None


def _reserved(db, sid, address):
    return db.execute(
        "SELECT 1 FROM companion_service.account_profiles WHERE sid<>%s AND lower(coalesce(contact,pending))=lower(%s) "
        "UNION ALL SELECT 1 FROM companion_service.entry_cases WHERE kind='activate' AND status='challenge' "
        "AND lower(address)=lower(%s) AND expires_at>clock_timestamp()",
        (sid, address, address),
    ).fetchone()


def _limited(db, sid, target):
    return db.execute(
        "SELECT (SELECT count(*) FROM companion_service.account_profile_events WHERE actor_sid=%s "
        "AND status='queued' AND recorded_at>clock_timestamp()-interval '15 minutes')>=8 OR "
        "(SELECT count(*) FROM companion_service.account_profile_events WHERE target_sid=%s "
        "AND action='invite' AND status='queued' AND recorded_at>clock_timestamp()-interval '1 hour')>=3 AS limited",
        (sid, target),
    ).fetchone()["limited"]


def _invite(db, actor, command, outbox, now):
    target = summary(db, command.target_sid)
    if not target or target["sid"] == actor.sid or target["contact"]:
        return "protected_user", None
    if command.target_revision != str(target["access_revision"]):
        return "stale_profile", None
    if _reserved(db, target["sid"], command.email):
        return "protected_user", None
    expires = now + timedelta(hours=48)
    db.execute(
        "INSERT INTO companion_service.account_profiles(sid,revision,pending,pending_access,pending_until) "
        "VALUES (%s,2,%s,%s,%s) ON CONFLICT (sid) DO UPDATE SET "
        "revision=account_profiles.revision+1,pending=excluded.pending,"
        "pending_access=excluded.pending_access,pending_until=excluded.pending_until",
        (command.target_sid, command.email, target["access_revision"], expires),
    )
    db.execute("DELETE FROM companion_service.account_proofs WHERE sid=%s", (command.target_sid,))
    outbox.queue(db, command.email, "invite", expires, sid=command.target_sid)
    return "queued", None


def _request(db, actor, command, row, outbox, now):
    remove = command.action == "request_removal"
    if remove:
        if blocked(row, outbox):
            return "protected_user", None
        destination = row["contact"]
    elif row["contact"]:
        destination = command.email
        if not destination or _reserved(db, actor.sid, destination):
            return "protected_user", None
        if destination.lower() == row["contact"].lower():
            return "already_verified", None
    else:
        if not row["pending"] or command.email is not None:
            return "protected_user", None
        destination = row["pending"]
    key, code = uuid4(), secrets.token_hex(16)
    previous = secrets.token_hex(16) if row["contact"] and not remove else None
    expires = now + timedelta(minutes=15)
    db.execute("DELETE FROM companion_service.account_proofs WHERE sid=%s", (actor.sid,))
    db.execute(
        "INSERT INTO companion_service.account_proofs(sid,challenge_id,purpose,destination,digest,previous_digest,"
        "access_revision,profile_revision,session_tag,expires_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            actor.sid,
            key,
            "remove" if remove else "contact",
            destination,
            _digest(code),
            _digest(previous),
            row["access_revision"],
            row["revision"],
            _session(actor),
            expires,
        ),
    )
    if previous:
        outbox.queue(db, row["contact"], "replace", expires, previous, sid=actor.sid, challenge_id=key)
    outbox.queue(db, destination, "remove" if remove else "verify", expires, code, sid=actor.sid, challenge_id=key)
    return "queued", key


def _confirm(db, actor, command, row, outbox):
    remove = command.action == "confirm_removal"
    if remove and blocked(row, outbox):
        return "protected_user", None
    key = db.execute(
        "SELECT * FROM companion_service.account_proofs WHERE sid=%s AND challenge_id=%s AND purpose=%s "
        "AND session_tag IS NOT DISTINCT FROM %s AND profile_revision=%s AND access_revision=%s "
        "AND attempts<5 AND expires_at>clock_timestamp() FOR UPDATE",
        (
            actor.sid,
            command.challenge_id,
            "remove" if remove else "contact",
            _session(actor),
            row["revision"],
            row["access_revision"],
        ),
    ).fetchone()
    if not key:
        return "invalid_proof", None
    proof = _digest(command.code.get_secret_value())
    previous = _digest(command.previous_code.get_secret_value()) if command.previous_code else None
    current_ok = hmac.compare_digest(proof, key["digest"])
    previous_ok = hmac.compare_digest(previous or b"", key["previous_digest"] or b"")
    if not (current_ok and previous_ok):
        db.execute("UPDATE companion_service.account_proofs SET attempts=attempts+1 WHERE sid=%s", (actor.sid,))
        return "invalid_proof", None
    if remove:
        result = db.execute(
            "SELECT companion_service.retire_profile(%s,%s,%s,%s,%s) AS removed",
            (actor.sid, row["revision"], command.challenge_id, proof, _session(actor)),
        ).fetchone()
        return ("removed" if result["removed"] else "protected_user"), None
    if (
        bool(row["contact"]) != bool(key["previous_digest"])
        or not row["contact"]
        and row["pending"] != key["destination"]
        or _reserved(db, actor.sid, key["destination"])
    ):
        return "stale_profile", None
    db.execute(
        "UPDATE companion_service.account_profiles SET contact=%s,pending=NULL,pending_access=NULL,"
        "pending_until=NULL,revision=revision+1 WHERE sid=%s",
        (key["destination"], actor.sid),
    )
    db.execute("DELETE FROM companion_service.account_proofs WHERE sid=%s", (actor.sid,))
    return "verified", None


def prune_profiles(db, now):
    """Release expired proof and address reservations under the enrollment lock."""
    db.execute("DELETE FROM companion_service.account_proofs WHERE expires_at<=%s", (now,))
    db.execute(
        "UPDATE companion_service.account_profiles a SET pending=NULL,pending_access=NULL,pending_until=NULL,"
        "revision=revision+1 FROM companion_service.principals p WHERE a.sid=p.sid AND a.pending IS NOT NULL "
        "AND (a.pending_until<=%s OR p.access_revision<>a.pending_access OR NOT p.enabled)",
        (now,),
    )


def _apply(db, actor, command, outbox):
    if not outbox:
        return "unavailable", None
    now = db.execute("SELECT clock_timestamp() AS now").fetchone()["now"]
    prune_profiles(db, now)
    row = summary(db, actor.sid)
    if not row or str(row["revision"]) != command.expected_revision:
        return "stale_profile", None
    if command.action in ("confirm_contact", "confirm_removal"):
        return _confirm(db, actor, command, row, outbox)
    if _limited(db, actor.sid, command.target_sid):
        return "try_later", None
    if command.action == "invite":
        return _invite(db, actor, command, outbox, now)
    return _request(db, actor, command, row, outbox, now)


def change(db, actor, command_id, command, outbox):
    digest = command.fingerprint()
    record = db.execute(
        "SELECT fingerprint,status,challenge_id FROM companion_service.account_profile_events "
        "WHERE actor_sid=%s AND command_id=%s "
        "UNION ALL SELECT fingerprint,status,NULL::uuid FROM companion_service.account_personal_events "
        "WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, command_id, actor.sid, command_id),
    ).fetchone()
    if record:
        if not hmac.compare_digest(record["fingerprint"], digest):
            return "changed_command", None
        return record["status"], record["challenge_id"]
    if command.action == "set_personal":
        return save_personal(db, actor, command_id, command, digest)
    try:
        # The provider stages both messages on the same connection. A failed second
        # stage must roll back the first and leave any previous challenge untouched.
        with db.transaction():
            status, key = _apply(db, actor, command, outbox)
    except OutboxUnavailable:
        status, key = "unavailable", None
    db.execute(
        "INSERT INTO companion_service.account_profile_events(actor_sid,command_id,assertion_id,fingerprint,"
        "target_sid,action,status,challenge_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            actor.sid,
            command_id,
            actor.assertion_id,
            digest,
            command.target_sid or actor.sid,
            command.action,
            status,
            key,
        ),
    )
    return status, key

"""A personal link selects one assignment for its signed-in Windows learner."""

import json
from hashlib import sha256
from hmac import compare_digest
from secrets import token_hex

from book_builder.bridge_assertions import MANAGED_SID_PREFIX

from . import skills_records
from .identity_schema import current_policy
from .lean_values import LeanConflict, uncached_grid
from .skills_people import _latest
from .skills_personal_schema import has_personal_links
from .skills_station_values import StationAnswer, StationStatus
from .sop_access import blocked_ids, missing_permissions
from .store import SignedWindows
from .systems import _allowed

PREFIX = "PERSONAL/"


def _installed(db):
    if not has_personal_links(db):
        raise LeanConflict("skills_install")


def _current(db, code):
    return db.execute(
        "SELECT *,expires_at>clock_timestamp() AS live FROM companion_service.skills_personal_links "
        "WHERE code=%s ORDER BY version DESC LIMIT 1",
        (code,),
    ).fetchone()


def _document(db, items):
    if any(item.manual for item in items):
        return True
    revisions = [(item.procedure_id, int(item.procedure_revision)) for item in items if item.procedure_id]
    if not revisions:
        return False
    # The browser has no Documents reader. Never offer a lesson whose evidence
    # depends on an original that the learner cannot review in that browser.
    keys, versions = zip(*revisions, strict=True)
    return bool(
        db.execute(
            "SELECT 1 FROM companion_service.lean_procedures p "
            "JOIN unnest(%s::text[],%s::bigint[]) AS items(procedure_id,revision) USING(procedure_id,revision) "
            "WHERE p.content->'steps' @> '[{\"document_source\":{\"manual\":true}}]'::jsonb LIMIT 1",
            (list(keys), list(versions)),
        ).fetchone()
    )


def _eligibility(db, assignment, grantor, origin, *, allow_completed=False):
    row, course, progress = assignment
    if not origin:
        return "origin", None
    if row["archived"] or progress.cancelled or (progress.finished and not allow_completed):
        return "closed", None
    sid = row["account_sid"]
    if not sid or sid != row["assigned_sid"] or sid.startswith(MANAGED_SID_PREFIX):
        return "account", None
    policy = current_policy(db)
    if policy["mode"] == "required_mfa":
        # /training/ requires a Windows browser identity. It cannot replace an
        # enrolled second factor or accept a bearer session from another app.
        return "access", None
    rule = db.execute(
        "SELECT system_id,mode,members,supervisors,revision FROM companion_service.system_changes "
        "WHERE system_id='skills' ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    accounts = {
        person["sid"]: person
        for person in db.execute(
            "SELECT sid,role,access_revision FROM companion_service.principals WHERE enabled AND sid=ANY(%s::text[])",
            ([sid, grantor],),
        )
    }
    if sid not in accounts or not _allowed(rule, sid, accounts[sid]["role"]):
        return "account", None
    if grantor not in accounts or not _allowed(rule, grantor, accounts[grantor]["role"], supervise=True):
        return "access", None
    procedures = {item.procedure_id for item in course.items if item.procedure_id}
    if missing_permissions(db, procedures, {sid, grantor}) or (
        progress.station_pass and procedures and procedures.intersection(blocked_ids(db, None, False))
    ):
        return "access", None
    if _document(db, course.items):
        return "document", None
    # Bind the version of the roster, the two actual principals, Skills policy,
    # authentication policy and origin, never the mutable learner progress.
    person = _latest(db, row["employee_id"])
    scope = (
        row["code"],
        origin,
        policy["revision"],
        rule["revision"],
        person["version"],
        sid,
        accounts[sid]["access_revision"],
        grantor,
        accounts[grantor]["access_revision"],
    )
    return None, sha256(json.dumps(scope, separators=(",", ":")).encode()).hexdigest()


def _eligible(db, assignment, grantor, origin, *, allow_completed=False):
    reason, binding = _eligibility(db, assignment, grantor, origin, allow_completed=allow_completed)
    if reason:
        raise LeanConflict("lean_missing")
    return binding


def status(db, actor, subject, prepare, origin, *, verify_personal=None):
    _installed(db)
    code = subject.removeprefix(PREFIX)
    assignment = skills_records.current(db, actor, code, review=True)
    reason, binding = _eligibility(db, assignment, actor.sid, origin)
    current = _current(db, code)
    active = False
    if current and current["live"]:
        if current["granted_by"] != actor.sid:
            _, binding = _eligibility(db, assignment, current["granted_by"], origin)
        active = binding is not None and binding == current["binding"]
    receipt = {}
    if verify_personal is not None:
        if (
            reason
            or not active
            or current["granted_by"] != actor.sid
            or not compare_digest(verify_personal, current["fingerprint"] or "")
        ):
            raise LeanConflict("lean_missing")
        receipt["personal_verified"] = True
    if prepare:
        if reason:
            raise LeanConflict("lean_missing")
        raw = token_hex(16).upper()
        receipt = {"candidate": raw, "qr": uncached_grid(PREFIX + raw)}
    return StationStatus(
        subject=subject,
        version=str(current["version"] if current else 0),
        active=active,
        expires_at=current["expires_at"].isoformat() if current and current["expires_at"] else None,
        personal_unavailable=reason,
        **receipt,
    )


def authorize(db, actor, command, origin):
    _installed(db)
    code = command.subject.removeprefix(PREFIX)
    assignment = skills_records.current(db, actor, code, review=True)
    if command.fingerprint:
        _eligible(db, assignment, actor.sid, origin)


def fingerprint_used(db, fingerprint):
    """Shared state lock prevents recycling a code in another delivery channel."""
    if db.execute("SELECT 1 FROM companion_service.skills_passes WHERE fingerprint=%s", (fingerprint,)).fetchone():
        return True
    return (
        has_personal_links(db)
        and db.execute(
            "SELECT 1 FROM companion_service.skills_personal_links WHERE fingerprint=%s", (fingerprint,)
        ).fetchone()
        is not None
    )


def issue(db, actor, command, origin):
    code = command.subject.removeprefix(PREFIX)
    current = _current(db, code)
    version = int(command.expected_version)
    if version != (current["version"] if current else 0):
        raise LeanConflict("stale_lean")
    binding = None
    if command.fingerprint:
        assignment = skills_records.current(db, actor, code, review=True)
        binding = _eligible(db, assignment, actor.sid, origin)
        if fingerprint_used(db, command.fingerprint):
            raise LeanConflict("stale_lean")
    elif not current or not current["expires_at"]:
        raise LeanConflict("lean_transition")
    db.execute(
        "INSERT INTO companion_service.skills_personal_links(code,version,fingerprint,binding,granted_by,expires_at) "
        "VALUES (%s,%s,%s,%s,%s,CASE WHEN %s THEN clock_timestamp()+interval '14 days' END)",
        (code, version + 1, command.fingerprint, binding, actor.sid, bool(binding)),
    )
    return "saved", version + 1, command.subject


def resolve(db, actor, request, origin, *, allow_completed=False):
    _installed(db)
    if not isinstance(actor, SignedWindows):
        raise LeanConflict("lean_missing")
    grant = db.execute(
        "SELECT p.code,p.binding,p.granted_by FROM companion_service.skills_personal_links p "
        "WHERE p.fingerprint=%s AND p.expires_at>clock_timestamp() AND NOT EXISTS "
        "(SELECT 1 FROM companion_service.skills_personal_links n WHERE n.code=p.code AND n.version>p.version)",
        (sha256(request.ticket.encode("ascii")).hexdigest(),),
    ).fetchone()
    if not grant or isinstance(request, StationAnswer) and grant["code"] != request.code:
        raise LeanConflict("lean_missing")
    assignment = skills_records.current(db, actor, grant["code"], review=False)
    binding = _eligible(db, assignment, grant["granted_by"], origin, allow_completed=allow_completed)
    if binding != grant["binding"]:
        raise LeanConflict("lean_missing")
    return assignment

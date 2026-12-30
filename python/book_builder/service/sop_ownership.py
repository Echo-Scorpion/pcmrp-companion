"""Accountability travels with one saved revision. It never confers access or a signature."""

from . import sop_access, sop_sites
from .lean_values import LeanConflict
from .sop_routing import eligible


def owner(db, key, revision):
    if revision == "0":
        return None
    row = db.execute(
        "SELECT summary->>'_owner_sid' AS sid FROM companion_service.lean_procedures "
        "WHERE procedure_id=%s AND revision=%s",
        (key, int(revision)),
    ).fetchone()
    if not row:
        raise LeanConflict("stale_lean")
    return row["sid"]


def check(db, content, sid):
    if not sid:
        return
    if sid not in eligible(db):
        raise LeanConflict("sop_owner")
    sites = sop_sites.load(db)
    if sites:
        # Existing site restrictions propagate across links, even for supervisors.
        # Check the proposed destination and new links as well as the saved path.
        keys = {content.procedure_id, *(step.link.procedure_id for step in content.steps if step.link)}
        if sid not in sites.signers(content.folder) or not keys.isdisjoint(sites.blocked(sid, True)):
            raise LeanConflict("sop_owner")
    if any(step.document_source for step in content.steps) and sid not in sop_access._active_access(
        db, [sid], system="documents"
    ):
        raise LeanConflict("sop_owner")


def for_save(db, command, content):
    change = command.accountable_owner
    if change is not None and change.sid is None:
        return {"_owner_action": "clear"}
    sid = change.sid if change else owner(db, content.procedure_id, command.expected_revision)
    if not sid:
        return {}
    check(db, content, sid)
    return {"_owner_action": "set" if change else "inherit", "_owner_sid": sid}

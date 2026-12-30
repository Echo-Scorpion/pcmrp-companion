"""Exact approved Documents references for Skills. Never copy document bytes into training."""

from .lean_values import LeanConflict
from .skills_item_values import SkillsManual
from .systems import _allowed, employee_systems, require_system


def enabled(db, actor, role):
    return "documents" in employee_systems(db, actor, role).enabled


def require(db, actor):
    require_system(db, actor, "documents")


def denied(db, sids):
    """Current sign-ins only. A station host cannot supply a trainee's Documents grant."""
    if not sids:
        return set()
    rule = db.execute(
        "SELECT system_id,mode,members,supervisors FROM companion_service.system_changes "
        "WHERE system_id='documents' ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    active = db.execute(
        "SELECT sid,role FROM companion_service.principals WHERE enabled AND sid=ANY(%s::text[])", (list(sids),)
    )
    return set(sids) - {row["sid"] for row in active if _allowed(rule, row["sid"], row["role"])}


def current(db, manuals):
    """Resolve a page in one read. Withdrawing a newer file never restores an older revision."""
    if not manuals:
        return {}
    rows = db.execute(
        """
        SELECT DISTINCT ON (code) p.code,p.revision,p.file_sha256,p.recorded_at
        FROM companion_service.controlled_publications p
        WHERE p.system_id='documents' AND p.code=ANY(%s::text[])
          AND p.file_sha256=p.definition#>>'{file,sha256}'
          AND NOT EXISTS (SELECT 1 FROM companion_service.controlled_withdrawals w
                WHERE (w.system_id,w.code,w.revision)=(p.system_id,p.code,p.revision))
          AND NOT EXISTS (SELECT 1 FROM companion_service.controlled_publications n
                WHERE n.system_id=p.system_id AND n.code=p.code AND n.revision>p.revision)
        ORDER BY code,revision DESC
        """,
        (list({manual.code for manual in manuals}),),
    )
    return {
        SkillsManual(code=row["code"], revision=str(row["revision"]), sha256=row["file_sha256"]): row["recorded_at"]
        .astimezone()
        .date()
        for row in rows
    }


def verify(db, actor, manuals, *, assessed_on=None):
    if not manuals:
        return
    require(db, actor)
    versions = current(db, manuals)
    if set(manuals) - versions.keys():
        raise LeanConflict("skills_revision")
    if assessed_on and any(assessed_on < versions[manual] for manual in manuals):
        raise LeanConflict("lean_skill_retraining")


def attached(course):
    return {item.manual for item in course.items if item.manual}


def contains_manual(course_json):
    return any(item.get("manual") for part in course_json["sections"] for item in part["items"])

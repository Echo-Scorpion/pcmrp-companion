"""Append a verified PDF to the latest matching grade without regrading or copying a signature."""

from uuid import UUID

from .history_names import history_names
from .lean_values import LeanConflict
from .skills_evidence_schema import has_skills_evidence
from .skills_evidence_values import CertificateAddendum


def link(db, actor, command, version, position, *, replay=False):
    """One link per assessment, and one use per uploader and file. Called under the write lock."""
    params = (command.employee_id, command.skill_id, version, actor.sid, UUID(command.upload_id), position)
    if replay:
        old = db.execute(
            "SELECT 1 FROM companion_service.skills_certificates "
            "WHERE employee_id=%s AND skill_id=%s AND version=%s AND actor_sid=%s AND upload_id=%s AND last_position=%s",
            params,
        ).fetchone()
        if not old:
            raise LeanConflict("skills_file")
        return
    linked = db.execute(
        "INSERT INTO companion_service.skills_certificates "
        "(employee_id,skill_id,version,actor_sid,upload_id,last_position) VALUES (%s,%s,%s,%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING version",
        params,
    ).fetchone()
    if not linked:
        raise LeanConflict("skills_file")


def supplement(db, actor, command, target, *, replay=False):
    """The supervisor pins both the active target and its latest grade. A new target can follow that grade."""
    latest = db.execute(
        "SELECT version,target,assessment->'certificate' AS original FROM companion_service.lean_training "
        "WHERE employee_id=%s AND skill_id=%s AND assessment IS NOT NULL ORDER BY version DESC LIMIT 1",
        (command.employee_id, command.skill_id),
    ).fetchone()
    if not latest or latest["version"] != int(command.assessment_version):
        raise LeanConflict("stale_lean")
    # The target's procedure and manual permissions were checked inside this
    # transaction. A different training source or person needs a new review.
    if latest["target"]["archived"] or any(
        target.get(field) != latest["target"].get(field) for field in ("employee", "skill", "procedure_id", "manual")
    ):
        raise LeanConflict("stale_lean")
    if latest["original"]:
        raise LeanConflict("skills_file")
    link(db, actor, command, latest["version"], command.offset, replay=replay)


def additions(db, keys):
    """Only the supervisor's already-visible assessments qualify for separate upload metadata."""
    if not keys or not has_skills_evidence(db):
        return {}
    people, skills, versions = zip(*keys, strict=True)
    rows = db.execute(
        "SELECT f.employee_id,f.skill_id,f.version,c.file,c.actor_sid,c.received_at "
        "FROM unnest(%s::text[],%s::text[],%s::bigint[]) AS allowed(employee_id,skill_id,version) "
        "JOIN companion_service.skills_certificates f USING(employee_id,skill_id,version) "
        "JOIN companion_service.skills_cert_chunks c ON c.actor_sid=f.actor_sid AND c.upload_id=f.upload_id "
        "AND c.employee_id=f.employee_id AND c.skill_id=f.skill_id AND c.position=f.last_position AND c.verified "
        "WHERE c.target_version>=f.version",
        (list(people), list(skills), list(versions)),
    ).fetchall()
    names = history_names(db, (row["actor_sid"] for row in rows)) if rows else {}
    return {
        (row["employee_id"], row["skill_id"], row["version"]): CertificateAddendum(
            file=row["file"],
            uploaded_by=row["actor_sid"],
            uploaded_by_name=names.get(row["actor_sid"]),
            uploaded_at=row["received_at"].isoformat(),
        )
        for row in rows
    }

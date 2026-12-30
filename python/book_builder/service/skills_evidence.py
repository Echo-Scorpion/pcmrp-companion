"""A staged certificate is private to its uploader. Only a committed assessment exposes its bytes."""

import base64
from uuid import UUID

from psycopg.types.json import Jsonb

from . import skills_certificates
from .controlled_content import validate_original
from .controlled_values import CHUNK_BYTES, MAX_ORIGINAL, ControlledConflict
from .lean_values import LeanConflict
from .skills_evidence_schema import has_skills_evidence
from .skills_evidence_values import SkillsFile, SkillsFileQuery, SkillsUpload
from .sop_access import require_reader
from .systems import require_system

__all__ = [
    "SkillsFile",
    "SkillsFileQuery",
    "SkillsUpload",
    "attach",
    "authorize_upload",
    "prepare_upload",
    "read",
    "require_installed",
    "upload",
]


def require_installed(db):
    if not has_skills_evidence(db):
        raise LeanConflict("skills_install")


def _reader(db, actor, procedure):
    if procedure:
        role = require_system(db, actor, "procedures")
        require_reader(db, actor, role, procedure)


def authorize_upload(db, actor, command):
    """The pinned target, not the submitted file, determines procedure access on every request."""
    require_installed(db)
    target = db.execute(
        "SELECT target FROM companion_service.lean_training WHERE employee_id=%s AND skill_id=%s AND version=%s",
        (command.employee_id, command.skill_id, int(command.expected_version)),
    ).fetchone()
    if not target:
        raise LeanConflict("lean_missing")
    _reader(db, actor, target["target"].get("procedure_id"))
    if target["target"].get("manual"):
        require_system(db, actor, "documents")


def _bound(row, command, file):
    return (
        row
        and row["employee_id"] == command.employee_id
        and row["skill_id"] == command.skill_id
        and row["target_version"] == int(command.expected_version)
        and row["file"] == file.model_dump(mode="json")
    )


def _part(db, actor, command, offset):
    return db.execute(
        "SELECT * FROM companion_service.skills_cert_chunks WHERE actor_sid=%s AND upload_id=%s AND position=%s "
        "AND received_at >= now() - interval '1 day'",
        (actor.sid, UUID(command.upload_id), offset),
    ).fetchone()


def prepare_upload(store, actor, command):
    """Check full original bytes outside the service lock. Stored prefix chunks are immutable."""
    tail = base64.b64decode(command.data_base64, validate=True)
    if command.offset + len(tail) != command.file.byte_length:
        return False
    with store.transaction(write=False) as db:
        require_system(db, actor, "skills", supervise=True)
        authorize_upload(db, actor, command)
        prefix = db.execute(
            "SELECT * FROM companion_service.skills_cert_chunks WHERE actor_sid=%s AND upload_id=%s AND position<%s "
            "AND received_at >= now() - interval '1 day' ORDER BY position",
            (actor.sid, UUID(command.upload_id), command.offset),
        ).fetchall()
        if len(prefix) != command.offset // CHUNK_BYTES or any(
            not _bound(part, command, command.file) or part["position"] != i * CHUNK_BYTES
            for i, part in enumerate(prefix)
        ):
            raise LeanConflict("skills_file")
    try:
        validate_original(command.file, b"".join(part["content"] for part in prefix) + tail)
    except ControlledConflict:
        raise LeanConflict("skills_file") from None
    return True


def upload(db, actor, command, verified):
    from .skills_people import is_archived

    current = db.execute(
        "SELECT version,target FROM companion_service.lean_training WHERE employee_id=%s AND skill_id=%s "
        "ORDER BY version DESC LIMIT 1",
        (command.employee_id, command.skill_id),
    ).fetchone()
    if not current or current["version"] != int(command.expected_version):
        raise LeanConflict("stale_lean")
    if current["target"]["archived"] or is_archived(db, command.employee_id):
        raise LeanConflict("skills_archived")
    data = base64.b64decode(command.data_base64, validate=True)
    received = command.offset + len(data)
    if verified is not (received == command.file.byte_length):
        raise LeanConflict("skills_file")
    key = (actor.sid, UUID(command.upload_id))
    # A restored draft can resume an identical part even with a fresh receipt key.
    previous = db.execute(
        "SELECT *,received_at >= now() - interval '1 day' AS usable FROM companion_service.skills_cert_chunks "
        "WHERE actor_sid=%s AND upload_id=%s AND position=%s",
        (*key, command.offset),
    ).fetchone()
    if previous:
        if not previous["usable"] or not _bound(previous, command, command.file) or previous["content"] != data:
            raise LeanConflict("skills_file")
        if command.assessment_version:
            # A staged upload alone never authorizes a later attachment.
            if not previous["verified"]:
                raise LeanConflict("skills_file")
            skills_certificates.supplement(db, actor, command, current["target"], replay=True)
        return "saved", received, command.upload_id
    if command.offset:
        prior = _part(db, actor, command, command.offset - CHUNK_BYTES)
        if not _bound(prior, command, command.file) or prior["verified"]:
            raise LeanConflict("skills_file")
    recent = db.execute(
        "SELECT count(*) AS parts,coalesce(sum(octet_length(content)),0) AS used "
        "FROM companion_service.skills_cert_chunks WHERE actor_sid=%s AND received_at >= now() - interval '1 day'",
        (actor.sid,),
    ).fetchone()
    if recent["used"] + len(data) > 8 * MAX_ORIGINAL or recent["parts"] >= 1024:
        raise LeanConflict("skills_file")
    db.execute(
        "INSERT INTO companion_service.skills_cert_chunks "
        "(actor_sid,upload_id,employee_id,skill_id,target_version,file,position,content,verified) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            *key,
            command.employee_id,
            command.skill_id,
            int(command.expected_version),
            Jsonb(command.file.model_dump(mode="json")),
            command.offset,
            data,
            verified,
        ),
    )
    if command.assessment_version:
        skills_certificates.supplement(db, actor, command, current["target"])
    return "saved", received, command.upload_id


def attach(db, actor, command, version):
    """Run inside the assessment transaction. Any failure rolls back the grade and the file link."""
    require_installed(db)
    descriptor = command.assessment.certificate
    last = ((descriptor.byte_length - 1) // CHUNK_BYTES) * CHUNK_BYTES
    part = _part(db, actor, command, last)
    if not _bound(part, command, descriptor) or not part["verified"]:
        raise LeanConflict("skills_file")
    _reader(db, actor, command.assessment.procedure_id)
    skills_certificates.link(db, actor, command, version, last)


def read(db, actor, query, role):
    require_installed(db)
    identity = dict(employee_id=query.employee_id, version=query.version, skill_id=query.skill_id)
    if not query.skill_id:
        # Replacing or removing a portrait retires the earlier photo even when an old version is known.
        row = db.execute(
            "SELECT original.photo FROM companion_service.skills_people p "
            "JOIN companion_service.skills_profile_details d USING(employee_id,version) "
            "JOIN companion_service.skills_profile_details original ON original.employee_id=p.employee_id "
            "AND original.version=d.photo_version WHERE p.employee_id=%s AND p.version=%s AND "
            "p.version=(SELECT max(version) FROM companion_service.skills_people WHERE employee_id=p.employee_id)",
            (query.employee_id, int(query.version)),
        ).fetchone()
        if not row or not row["photo"]:
            raise LeanConflict("lean_missing")
        return identity | {"photo": row["photo"]}
    row = db.execute(
        "SELECT c.content,c.file,t.target->>'procedure_id' AS procedure_id,t.target ? 'manual' AS managed "
        "FROM companion_service.skills_certificates f "
        "JOIN companion_service.lean_training t USING(employee_id,skill_id,version) "
        "JOIN companion_service.skills_cert_chunks tail ON tail.actor_sid=f.actor_sid AND tail.upload_id=f.upload_id "
        "AND tail.position=f.last_position AND tail.verified "
        "JOIN companion_service.skills_cert_chunks c ON c.actor_sid=f.actor_sid AND c.upload_id=f.upload_id "
        "AND c.employee_id=f.employee_id AND c.skill_id=f.skill_id AND c.target_version=tail.target_version "
        "AND c.file=tail.file AND ((c.target_version=f.version-1 AND c.file=t.assessment->'certificate') OR "
        "(c.target_version>=f.version AND t.assessment IS NOT NULL AND NOT (t.assessment ? 'certificate') "
        "AND c.file->>'media_type'='application/pdf')) WHERE f.employee_id=%s AND f.skill_id=%s AND f.version=%s "
        "AND c.position=%s",
        (query.employee_id, query.skill_id, int(query.version), query.offset),
    ).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    _reader(db, actor, row["procedure_id"])
    if row["managed"]:
        require_system(db, actor, "documents")
    return identity | dict(
        file=row["file"], offset=query.offset, data_base64=base64.b64encode(row["content"]).decode("ascii")
    )

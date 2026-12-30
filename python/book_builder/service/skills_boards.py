"""A wall chart is read-only. A trainer uses a separate signed staff request for one observation."""

import json
from datetime import date
from hashlib import sha256
from secrets import token_hex
from threading import BoundedSemaphore

from . import lean_training, skills_board_schema, skills_evidence, skills_matrix
from . import skills_board_values as values
from .lean_skills import Assessment, RecordAssessment
from .lean_values import LeanConflict, LeanReceipt, uncached_grid
from .skills_board_rows import projection, snapshot
from .skills_evidence_values import SkillsSignature, SkillsSignatures
from .skills_station import training_origin
from .store import Forbidden

_READERS = BoundedSemaphore(3)
_MISSING = 404, {"error": "not_found"}


def endpoints(endpoint):
    return {
        "/lean/skills-boards": endpoint(
            "readSkillsBoard", values.BoardStatusQuery, values.BoardStatus, "skills", status, True
        ),
        "/lean/skills-board": endpoint("saveSkillsBoard", values.BoardChange, LeanReceipt, "skills", publish, True),
        "/lean/skills-witness": endpoint(
            "readSkillsWitness", values.WitnessQuery, values.WitnessPreview, "skills", preview, True
        ),
        "/lean/skills-signoff": endpoint(
            "recordSkillsWitness", values.WitnessSignoff, LeanReceipt, "skills", sign, True
        ),
    }


def _origin():
    host = training_origin("PCMRP_MATRIX_ORIGIN")
    return host if host and len(host) <= 100 and host != training_origin() else None


def _digest(data):
    return sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _scope(live):
    # A grade, expiry or new assessment updates the same chart. A new person, a
    # changed name, a changed matrix or a policy decision needs fresh approval.
    return _digest([live.version, live.policy_version, live.skills_version, live.people])


def _row(db, key):
    return db.execute(
        "SELECT * FROM companion_service.skills_boards WHERE matrix_id=%s ORDER BY version DESC LIMIT 1", (key,)
    ).fetchone()


def _link(db, token):
    if not _origin() or not skills_board_schema.installed(db):
        raise LeanConflict("lean_missing")
    link = db.execute(
        """
        SELECT b.* FROM companion_service.skills_boards b WHERE token=%s AND expires_at>clock_timestamp()
        AND NOT EXISTS(SELECT 1 FROM companion_service.skills_boards e WHERE e.matrix_id=b.matrix_id AND e.version>b.version)
        """,
        (token,),
    ).fetchone()
    if not link:
        raise LeanConflict("lean_missing")
    owners = skills_matrix._supervisors(db)
    if link["owner_sid"] not in owners:
        raise LeanConflict("lean_missing")
    live = snapshot(db, link["matrix_id"], link["edition"])
    if live.definition.supervisor_sid not in owners or link["scope_hash"] != _scope(live):
        raise LeanConflict("lean_missing")
    return link, live


def _authorize_manager(db, actor, key, role):
    matrix = skills_matrix._row(db, key)
    if not matrix:
        raise LeanConflict("lean_missing")
    owners = (matrix["definition"]["supervisor_sid"], matrix["definition"].get("second_supervisor_sid"))
    if role != "Administrator" and actor.sid not in owners:
        raise Forbidden


def authorize(db, actor, role, body):
    if not isinstance(body, (values.BoardStatusQuery, values.WitnessQuery)):
        return
    skills_matrix.require_installed(db)
    if not skills_board_schema.installed(db):
        raise LeanConflict("skills_install")
    if isinstance(body, values.BoardChange):
        _authorize_manager(db, actor, body.matrix_id, role)
    if isinstance(body, values.WitnessQuery):
        # This runs before the lost-reply lookup. Replaying a receipt cannot
        # recover access after the owner withdraws it or someone leaves the team.
        _witness(db, actor, body)


def status(db, actor, query, role):
    can_manage = True
    try:
        _authorize_manager(db, actor, query.matrix_id, role)
    except Forbidden:
        can_manage = False
    link = _row(db, query.matrix_id) if can_manage else None
    host = _origin()
    result = dict(
        available=bool(host), version=str(link["version"]) if link else "0", active=False, can_manage=can_manage
    )
    if not host or not link or not link["token"]:
        return result
    try:
        _link(db, link["token"])
    except LeanConflict:
        return result
    url = host + "/posted/#matrix=" + link["token"]
    return result | dict(
        active=True,
        names=link["names"],
        expires_at=link["expires_at"].isoformat(),
        token=link["token"],
        url=url,
        qr=uncached_grid(url),
    )


def publish(db, actor, command):
    previous = _row(db, command.matrix_id)
    if int(command.expected_version) != (previous["version"] if previous else 0):
        raise LeanConflict("stale_lean")
    token = scope = None
    if command.days:
        if not _origin():
            raise LeanConflict("skills_install")
        live = snapshot(db, command.matrix_id, command.expected_matrix)
        owners = skills_matrix._supervisors(db)
        if actor.sid not in owners or live.definition.supervisor_sid not in owners:
            raise LeanConflict("skills_matrix_changed")
        token = token_hex(16).upper()
        scope = _scope(live)
    elif not previous or not previous["token"]:
        raise LeanConflict("stale_lean")
    version = int(command.expected_version) + 1
    db.execute(
        """
        INSERT INTO companion_service.skills_boards(matrix_id,version,edition,token,scope_hash,names,expires_at,owner_sid)
        VALUES(%s,%s,%s,%s,%s,%s,clock_timestamp()+(%s::integer*interval '1 day'),%s)
        """,
        (command.matrix_id, version, command.expected_matrix, token, scope, command.names, command.days, actor.sid),
    )
    return "saved", version, command.matrix_id


def display(store, query):
    if not _origin():
        return _MISSING
    if not _READERS.acquire(blocking=False):
        return 503, {"error": "busy"}
    try:
        with store.transaction() as db:
            store.state(db)
            link, live = _link(db, query.token)
            result = projection(live, link["names"])
        return 200, result.model_dump(mode="json")
    except LeanConflict:
        return _MISSING
    finally:
        _READERS.release()


def _witness(db, actor, request):
    if not training_origin():
        raise LeanConflict("lean_missing")
    link, live = _link(db, request.token)
    definition = live.definition
    if request.member >= len(definition.employees) or request.subject >= len(definition.skills):
        raise LeanConflict("lean_missing")
    member = definition.employees[request.member]
    skill = definition.skills[request.subject]
    row = live.records.get((member, skill.skill_id))
    profile = live.people.get(member)
    if not row or not profile:
        raise LeanConflict("lean_missing")
    if profile["account_sid"] == actor.sid:
        raise LeanConflict("skills_self")
    supervisor = skills_matrix._supervisors(db).get(actor.sid)
    if not supervisor:
        raise Forbidden
    target = row["target"]
    code = target.get("procedure_id")
    if getattr(skill, "procedure_id", None) and skill.procedure_id != code:
        raise LeanConflict("lean_missing")
    if code:
        skills_evidence._reader(db, actor, code)
    today = date.today()
    current = live.approvals[code].current if code else None
    visit = _digest(
        [
            request.token,
            link["scope_hash"],
            actor.sid,
            supervisor.name,
            member,
            skill.skill_id,
            row["version"],
            current,
            today.isoformat(),
        ]
    )
    return (
        dict(
            name=definition.name,
            employee=profile["employee"],
            trainer=supervisor.name,
            skill=skill.skill,
            levels=definition.levels,
            target=skill.level,
            date=today,
            procedure_id=code,
            procedure_revision=current,
            visit=visit,
        ),
        member,
        skill.skill_id,
        str(row["version"]),
    )


def preview(db, actor, query, role):
    return _witness(db, actor, query)[0]


def sign(db, actor, command):
    expected, employee_id, skill_id, version = _witness(db, actor, command)
    if command.visit != expected["visit"]:
        raise LeanConflict("stale_lean")
    if (
        command.trainer.casefold() != expected["trainer"].casefold()
        or command.operator.casefold() != expected["employee"].casefold()
    ):
        raise LeanConflict("skills_evidence")
    evidence = Assessment(
        kind="observed",
        assessed_on=expected["date"],
        evidence=command.evidence,
        level=command.level,
        procedure_id=expected["procedure_id"],
        procedure_revision=expected["procedure_revision"],
        trainer=expected["trainer"],
        signatures=SkillsSignatures(
            operator=SkillsSignature(name=command.operator), trainer=SkillsSignature(name=command.trainer)
        ),
    )
    observation = RecordAssessment(
        expected_context=command.expected_context,
        employee_id=employee_id,
        skill_id=skill_id,
        expected_version=version,
        assessment=evidence,
    )
    lean_training.authorize_site(db, actor, observation)
    skills_evidence.authorize_upload(db, actor, observation)
    return lean_training.assess(db, actor, observation)

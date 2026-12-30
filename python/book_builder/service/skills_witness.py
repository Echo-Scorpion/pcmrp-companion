"""One short-lived witness request for the signed-in supervisor's already prepared assessment."""

from hashlib import sha256
from secrets import token_hex

from psycopg.types.json import Jsonb

from . import lean_training, skills_evidence, skills_groups, skills_matrix, skills_session_access, skills_session_edits
from . import skills_witness_values as values
from .lean_skills import RecordAssessment
from .lean_values import LeanConflict, LeanReceipt, stored, uncached_grid
from .skills_evidence_values import SkillsSignatures
from .skills_group_values import SkillsObservation
from .skills_groups_schema import has_skills_groups
from .skills_station import training_origin
from .sop_capture_schema import has_sop_capture
from .sop_capture_values import pair_id
from .store import Forbidden


def endpoints(endpoint):
    return {
        "/lean/skills-witness-desk": endpoint(
            "readSkillsWitnessDesk", values.SkillsWitnessQuery, values.SkillsWitnessView, "skills", desktop, True
        ),
        "/lean/skills-pair": endpoint("saveSkillsPair", values.SkillsPair, LeanReceipt, "skills", pair, True),
        "/lean/skills-witness-phone": endpoint(
            "readSkillsWitnessPhone", values.SkillsWitnessPhone, values.SkillsWitnessPhoneView, "skills", phone, True
        ),
        "/lean/skills-sign": endpoint("saveSkillsSign", values.SkillsSign, LeanReceipt, "skills", sign, True),
    }


def _origin():
    base = training_origin("PCMRP_CAPTURE_ORIGIN")
    return base if base and len(base) <= 120 else None


def _hash(value):
    return sha256(value.encode()).hexdigest()


def _binding(record):
    # A certificate handle, source revision, follow-up date, group, notes and
    # images are bound to the grade even though they never travel to the phone.
    return _hash("skills-witness-v1\n" + str(_origin()) + "\n" + record.model_dump_json(exclude={"witness_pair_id"}))


def _projection(record):
    # Recheck scope and the reviewed grade from the phone. New private fields
    # belong only to the signed desktop record unless explicitly needed here.
    staged = record.model_dump(
        mode="json",
        include={
            "expected_context",
            "employee_id",
            "skill_id",
            "expected_version",
            "group",
            "session_id",
            "session_version",
            "employee_version",
            "observed",
        },
    )
    assessment = record.assessment.model_dump(
        mode="json",
        include={"level", "assessed_on", "expires_on", "kind", "procedure_id", "procedure_revision", "manual"},
    )
    assessment["evidence"] = "Withheld"
    if isinstance(record, SkillsObservation):
        assessment["trainer"] = "Withheld"
    return staged | {"assessment": assessment}


def _review(db, actor, record):
    lean_training.authorize_site(db, actor, record)
    skills_evidence.authorize_upload(db, actor, record)
    if isinstance(record, SkillsObservation):
        if not has_skills_groups(db):
            raise LeanConflict("skills_install")
        skills_groups.observation_access(db, actor, record)
        skills_session_access.authorize(db, actor, record)
        roster = skills_groups.members(db, record.group)
        if not skills_session_edits.validate_observation(db, record) and record.employee_id not in roster:
            raise LeanConflict("skills_preview")
    target = lean_training.validate_assessment(db, actor, record, awaiting_signatures=True)
    person = db.execute(
        "SELECT version,employee,account_sid FROM companion_service.skills_people WHERE employee_id=%s ORDER BY version DESC LIMIT 1",
        (record.employee_id,),
    ).fetchone()
    if person and person["account_sid"] == actor.sid:
        raise LeanConflict("skills_self")
    if person and person["employee"] != target.employee:
        raise LeanConflict("stale_lean")
    supervisor = skills_matrix._supervisors(db).get(actor.sid)
    if not supervisor or supervisor.name == actor.sid:
        raise Forbidden
    return target, supervisor.name, person["version"] if person else None


def _active(db, actor, body):
    mobile = isinstance(body, values.SkillsWitnessPhone)
    ticket = _hash(body.ticket) if mobile else None
    key = pair_id(ticket) if mobile else getattr(body, "pair_id", None) or body.witness_pair_id
    if not _origin() or not has_sop_capture(db):
        raise LeanConflict("sop_pair")
    row = db.execute(
        "SELECT i.*,c.scope_sha256,floor(extract(epoch FROM (i.expires_at-clock_timestamp())))::integer AS seconds,"
        "p.manifest FROM companion_service.sop_capture_inbox i JOIN companion_service.sop_capture_claims c USING(pair_id,actor_sid) "
        "LEFT JOIN companion_service.sop_capture_parts p ON p.pair_id=i.pair_id AND p.sequence=1 AND p.manifest IS NOT NULL "
        "WHERE i.pair_id=%s AND i.actor_sid=%s AND i.destination ? 'skills_witness'",
        (key, actor.sid),
    ).fetchone()
    if not row or row["seconds"] <= 0 or mobile and row["ticket_sha256"] != ticket:
        raise LeanConflict("sop_pair")
    destination = row["destination"]
    if destination["origin"] != _hash(_origin()):
        raise LeanConflict("sop_pair")
    if mobile:
        item = destination["skills_witness"]
        record = stored(SkillsObservation if "group" in item else RecordAssessment, item)
    else:
        record = body if isinstance(body, RecordAssessment) else body.record
        if _binding(record) != row["scope_sha256"]:
            raise LeanConflict("sop_pair")
    if record.expected_context != body.expected_context:
        raise LeanConflict("sop_pair")
    target, trainer, version = _review(db, actor, record)
    if destination["person_version"] != version or destination["supervisor"] != _hash(trainer):
        raise LeanConflict("sop_pair")
    return row, record, target, trainer


def authorize(db, actor, body):
    # Always recheck the narrow permission before looking up a prior command.
    if isinstance(body, values.SkillsSign):
        _active(db, actor, body)
    if isinstance(body, values.SkillsPair):
        if not has_sop_capture(db):
            raise LeanConflict("sop_pair")
        if body.action == "close":
            return
        if not _origin():
            raise LeanConflict("sop_pair")
        claim = db.execute(
            "SELECT c.actor_sid,c.scope_sha256,coalesce(i.expires_at>clock_timestamp(),false) AS active "
            "FROM companion_service.sop_capture_claims c LEFT JOIN companion_service.sop_capture_inbox i USING(pair_id) WHERE c.pair_id=%s",
            (body.pair_id,),
        ).fetchone()
        if claim and (
            claim["actor_sid"] != actor.sid or claim["scope_sha256"] != _binding(body.record) or not claim["active"]
        ):
            raise LeanConflict("sop_pair")
        _review(db, actor, body.record)


def desktop(db, actor, query, role):
    if not query.pair_id:
        origin = _origin()
        if not origin or not has_sop_capture(db):
            return {"state": "unavailable"}
        _review(db, actor, query.record)
        ticket = token_hex(16).upper()
        fingerprint = _hash(ticket)
        return dict(
            state="offer",
            pair_id=pair_id(fingerprint),
            ticket_sha256=fingerprint,
            qr=uncached_grid(origin + "/capture/#witness=" + ticket),
        )
    row, _, _, _ = _active(db, actor, query)
    result = dict(state="waiting", pair_id=row["pair_id"], remaining_seconds=row["seconds"])
    if row["manifest"]:
        marks = stored(SkillsSignatures, row["manifest"][0])
        result.update(state="ready", operator=marks.operator.name, trainer=marks.trainer.name)
    return result


def pair(db, actor, body):
    if body.action == "close":
        db.execute(
            "DELETE FROM companion_service.sop_capture_inbox WHERE pair_id=%s AND actor_sid=%s AND destination ? 'skills_witness'",
            (body.pair_id, actor.sid),
        )
        return "saved", 2, body.pair_id
    _, trainer, version = _review(db, actor, body.record)
    issued = db.execute(
        "INSERT INTO companion_service.sop_capture_claims(pair_id,actor_sid,scope_sha256) VALUES (%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING pair_id",
        (body.pair_id, actor.sid, _binding(body.record)),
    ).fetchone()
    if not issued:
        raise LeanConflict("sop_pair")
    # A new witness request cancels this supervisor's old request. Never
    # discard an unrelated procedure recording which is still being transferred.
    db.execute(
        "DELETE FROM companion_service.sop_capture_inbox WHERE expires_at<=clock_timestamp() "
        "OR (actor_sid=%s AND destination ? 'skills_witness')",
        (actor.sid,),
    )
    saved = db.execute(
        "INSERT INTO companion_service.sop_capture_inbox(pair_id,actor_sid,ticket_sha256,destination) VALUES (%s,%s,%s,%s) "
        "ON CONFLICT DO NOTHING RETURNING pair_id",
        (
            body.pair_id,
            actor.sid,
            body.ticket_sha256,
            Jsonb(
                dict(
                    skills_witness=_projection(body.record),
                    origin=_hash(_origin()),
                    person_version=version,
                    supervisor=_hash(trainer),
                )
            ),
        ),
    ).fetchone()
    if not saved:
        raise LeanConflict("sop_pair")
    return "saved", 1, body.pair_id


def phone(db, actor, query, role):
    row, record, target, trainer = _active(db, actor, query)
    assessment = record.assessment
    return dict(
        state="ready" if row["manifest"] else "waiting",
        code=row["pair_id"][-4:],
        remaining_seconds=row["seconds"],
        employee_id=target.employee_id,
        employee=target.employee,
        skill_id=target.skill_id,
        skill=target.skill,
        trainer=trainer,
        level=assessment.level,
        assessed_on=assessment.assessed_on,
        expires_on=assessment.expires_on,
    )


def sign(db, actor, body):
    row, _, target, trainer = _active(db, actor, body)
    if (
        body.signatures.operator.name.casefold() != target.employee.casefold()
        or body.signatures.trainer.name.casefold() != trainer.casefold()
    ):
        raise LeanConflict("skills_evidence")
    issued = db.execute(
        "INSERT INTO companion_service.sop_capture_parts(pair_id,transfer_id,sequence,manifest) "
        "SELECT pair_id,%s,1,%s FROM companion_service.sop_capture_inbox "
        "WHERE pair_id=%s AND expires_at>clock_timestamp() ON CONFLICT DO NOTHING RETURNING pair_id",
        ("T" + row["pair_id"][1:], Jsonb([body.signatures.model_dump(mode="json")]), row["pair_id"]),
    ).fetchone()
    if not issued:
        raise LeanConflict("sop_pair")
    return "saved", 1, row["pair_id"]


def receive(db, actor, command):
    """Only the original assessment's transaction can consume the completed pair."""
    row, _, _, _ = _active(db, actor, command)
    if not row["manifest"]:
        raise LeanConflict("sop_pair")
    marks = stored(SkillsSignatures, row["manifest"][0])
    removed = db.execute(
        "DELETE FROM companion_service.sop_capture_inbox WHERE pair_id=%s AND actor_sid=%s AND expires_at>clock_timestamp() RETURNING pair_id",
        (row["pair_id"], actor.sid),
    ).fetchone()
    if not removed:
        raise LeanConflict("sop_pair")
    return command.model_copy(
        update={"witness_pair_id": None, "assessment": command.assessment.model_copy(update={"signatures": marks})}
    )

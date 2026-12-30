"""A station uses distinct, revocable desk and lesson passes behind normal signed admission."""

import os
import re
from datetime import date
from hashlib import sha256
from secrets import token_hex
from urllib.parse import urlsplit

from . import lean_instructions, skills_actions, skills_people, skills_personal, skills_records, sop_media, sop_sources
from . import skills_station_values as values
from .lean_values import LeanConflict, LeanReceipt, uncached_grid
from .skills_replacement import check_reader
from .skills_station_schema import has_skills_station
from .skills_values import SkillsPlan


def training_origin(variable="PCMRP_TRAINING_ORIGIN"):
    """Links are optional and only use the deployment's canonical, staff HTTPS origin."""
    value = os.getenv(variable, "")
    if len(value) > 255 or not re.fullmatch(r"https://[a-z0-9.-]+(?::[0-9]{1,5})?", value):
        return None
    try:
        url = urlsplit(value)
        if not url.hostname or url.port in {0, 443}:
            return None
    except ValueError:
        return None
    if any(
        not label or len(label) > 63 or label.startswith("-") or label.endswith("-")
        for label in url.hostname.split(".")
    ):
        return None
    return value


def endpoints(endpoint):
    return {
        "/lean/skills-passes": endpoint(
            "readSkillsPasses", values.StationPassQuery, values.StationPasses, "skills", statuses, True
        ),
        "/lean/skills-pass": endpoint("saveSkillsPass", values.StationPass, LeanReceipt, "skills", issue, True),
        "/lean/skills-class": endpoint(
            "readStationLesson", values.StationEntry, values.StationLesson, "skills", lesson
        ),
        "/lean/skills-page": endpoint(
            "readStationPage", values.StationPage, values.StationInstructions, "skills", page
        ),
        "/lean/skills-illustration": endpoint(
            "readStationIllustration", values.StationIllustration, sop_media.SopMediaResponse, "skills", picture
        ),
        "/lean/skills-answer": endpoint("saveStationAnswer", values.StationAnswer, LeanReceipt, "skills", answer),
    }


def _denied():
    raise LeanConflict("lean_missing")


def _status(db, subject):
    return db.execute(
        "SELECT p.version,p.person_version,p.expires_at,coalesce(p.expires_at>clock_timestamp() "
        "AND u.enabled AND s.mode<>'off' AND (u.role='Administrator' OR u.sid=ANY(s.supervisors)),false) AS active "
        "FROM companion_service.skills_passes p JOIN companion_service.principals u ON u.sid=p.granted_by "
        "CROSS JOIN (SELECT mode,supervisors FROM companion_service.system_changes WHERE system_id='skills' "
        "ORDER BY revision DESC LIMIT 1) s WHERE p.subject=%s ORDER BY p.version DESC LIMIT 1",
        (subject,),
    ).fetchone()


def _check(db, actor, code, *, person_version=None, allow_completed=False):
    row, course, progress = skills_records.current(db, actor, code, review=True)
    if (
        not progress.station_pass
        or any(item.manual for item in course.items)
        or progress.cancelled
        or row["archived"]
        or (progress.finished and not allow_completed)
    ):
        _denied()
    person = skills_people._latest(db, row["employee_id"])
    if (
        not person
        or person["archived"]
        or person_version is not None
        and person["version"] != person_version
        or person["account_sid"] != row["assigned_sid"]
    ):
        _denied()
    sid = person["account_sid"]
    if sid and sid not in skills_people._accounts(db):
        _denied()
    keys = {item.procedure_id for item in course.items if item.procedure_id}
    check_reader(db, actor, keys)
    if skills_records.missing_learner_access(db, sid, keys, station_pass=True):
        _denied()
    return row, course, progress, person["version"]


def _grant(db, value, *, station):
    # A single indexed lookup also invalidates all replaced keys. Passes are
    # generated independently and updates never extend their original expiry.
    row = db.execute(
        "SELECT p.subject,p.person_version FROM companion_service.skills_passes p "
        "JOIN companion_service.principals u ON u.sid=p.granted_by AND u.enabled "
        "JOIN (SELECT mode,supervisors FROM companion_service.system_changes WHERE system_id='skills' "
        "ORDER BY revision DESC LIMIT 1) s ON s.mode<>'off' AND (u.role='Administrator' OR u.sid=ANY(s.supervisors)) "
        "WHERE p.fingerprint=%s AND (p.subject='STATION')=%s AND p.expires_at>clock_timestamp() "
        "AND NOT EXISTS(SELECT FROM companion_service.skills_passes newer "
        "WHERE newer.subject=p.subject AND newer.version>p.version)",
        (sha256(value.encode()).hexdigest(), station),
    ).fetchone()
    if not row:
        _denied()
    return row


def _resolve(db, actor, request, *, allow_completed=False):
    if request.station == "PERSONAL":
        return skills_personal.resolve(db, actor, request, training_origin(), allow_completed=allow_completed)
    _grant(db, request.station, station=True)
    key = _grant(db, request.ticket, station=False)
    if isinstance(request, values.StationAnswer) and request.code != key["subject"]:
        _denied()
    return _check(db, actor, key["subject"], person_version=key["person_version"], allow_completed=allow_completed)[:3]


def authorize(db, actor, body):
    if isinstance(body, SkillsPlan) and body.station_pass:
        if not has_skills_station(db):
            raise LeanConflict("skills_install")
    if not isinstance(body, (values.StationPassQuery, values.StationPass, values.StationEntry, values.StationAnswer)):
        return False
    if not has_skills_station(db):
        raise LeanConflict("skills_install")
    # Reauthorize answers even on an exact command replay. A final successful
    # attempt may close the course before the receipt makes it to the terminal.
    if isinstance(body, values.StationAnswer):
        _resolve(db, actor, body, allow_completed=True)
    if isinstance(body, values.StationPass):
        if body.subject.startswith(skills_personal.PREFIX):
            skills_personal.authorize(db, actor, body, training_origin())
        elif body.fingerprint and body.subject != "STATION":
            _check(db, actor, body.subject)
    return True


def statuses(db, actor, query, role):
    items = []
    origin = training_origin()
    for subject in query.subjects:
        if subject.startswith(skills_personal.PREFIX):
            items.append(
                skills_personal.status(db, actor, subject, query.prepare, origin, verify_personal=query.verify_personal)
            )
            continue
        if subject != "STATION":
            if query.prepare:
                _check(db, actor, subject)
            else:
                # A supervisor can lock an already completed or archived pass.
                skills_records.current(db, actor, subject, review=True)
        current = _status(db, subject)
        if current and subject != "STATION" and current["active"]:
            try:
                _check(db, actor, subject, person_version=current["person_version"])
            except LeanConflict:
                current["active"] = False
        expires = current["expires_at"] if current else None
        receipt = {}
        if query.prepare:
            raw = token_hex(16).upper()
            prefix = "DESK/" if subject == "STATION" else "LEARN/"
            receipt = {"candidate": raw, "qr": uncached_grid(prefix + raw)}
        items.append(
            values.StationStatus(
                subject=subject,
                version=str(current["version"] if current else 0),
                active=bool(current and current["active"]),
                expires_at=expires.isoformat() if expires else None,
                **receipt,
            )
        )
    return {"items": tuple(items), "origin": origin}


def issue(db, actor, command):
    subject = command.subject
    if subject.startswith(skills_personal.PREFIX):
        return skills_personal.issue(db, actor, command, training_origin())
    current = _status(db, subject)
    if int(command.expected_version) != (current["version"] if current else 0):
        raise LeanConflict("stale_lean")
    owner = None
    if command.fingerprint:
        if subject != "STATION":
            owner = _check(db, actor, subject)[3]
        if skills_personal.fingerprint_used(db, command.fingerprint):
            raise LeanConflict("stale_lean")
    elif not current or not current["expires_at"]:
        raise LeanConflict("lean_transition")
    version = int(command.expected_version) + 1
    db.execute(
        "INSERT INTO companion_service.skills_passes(subject,version,fingerprint,person_version,expires_at,granted_by) "
        "VALUES (%s,%s,%s,%s,CASE WHEN %s THEN clock_timestamp() + %s * interval '1 day' END,%s)",
        (
            subject,
            version,
            command.fingerprint,
            owner,
            bool(command.fingerprint),
            30 if subject == "STATION" else 14,
            actor.sid,
        ),
    )
    return "saved", version, subject


def lesson(db, actor, query, role):
    row, course, progress = _resolve(db, actor, query)
    return {
        "today": date.today(),
        "assignment": skills_records.summary(row),
        "course": skills_records.learner_course(course),
        "results": skills_records.learner_results(course, progress),
        "blocked": skills_records.blocked_items(db, actor, role, row, course, progress),
    }


def _instruction(db, actor, query, role):
    row, course, progress = _resolve(db, actor, query)
    item = next((item for item in course.items if item.skill_id == query.skill_id), None)
    if not item or not item.procedure_id:
        _denied()
    if query.skill_id in skills_records.blocked_items(db, actor, role, row, course, progress):
        raise LeanConflict("skills_changed")
    lean_instructions._selected(db, item.procedure_id, item.procedure_revision)
    if lean_instructions._library_held(db, item.procedure_id):
        raise LeanConflict("skills_changed")
    return item


def page(db, actor, query, role):
    item = _instruction(db, actor, query, role)
    content = lean_instructions._content(db, item.procedure_id, item.procedure_revision)
    if any(step.document_source and step.document_source.manual for step in content.steps):
        # The learner does not inherit the terminal user's Documents grant.
        raise LeanConflict("skills_changed")
    visible = sop_sources._redacted(content)
    return {
        "skill_id": item.skill_id,
        "content": visible.model_copy(update={"paper": None}),
        "link_change_warning": bool(lean_instructions.changed_links(db, content)),
        "full_images": bool(content.paper and content.paper.full_images),
    }


def picture(db, actor, query, role):
    item = _instruction(db, actor, query, role)
    target = sop_media.SopMediaQuery(
        expected_context=query.expected_context,
        procedure_id=item.procedure_id,
        revision=item.procedure_revision,
        sha256=query.sha256,
    )
    return sop_media.read_media(db, actor, target, role)


def answer(db, actor, command):
    row, course, progress = _resolve(db, actor, command)
    if row["version"] != int(command.expected_version):
        raise LeanConflict("stale_lean")
    item = next((item for item in course.items if item.skill_id == command.skill_id), None)
    if item and item.procedure_id and lean_instructions._library_held(db, item.procedure_id):
        raise LeanConflict("skills_changed")
    return skills_actions.grade(db, actor, command, row, course, progress, station_pass=command.station != "PERSONAL")

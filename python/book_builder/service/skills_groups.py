"""Reusable training groups. Membership never creates or alters a qualification."""

from datetime import date
from secrets import token_hex

from . import skills_manuals, skills_session_edits, skills_session_read
from .lean_training import assess
from .lean_values import LeanConflict
from .skills_groups_schema import has_skills_groups
from .skills_matrix_links import scope
from .skills_people import _LATEST_PEOPLE
from .skills_records import assignment_rows
from .skills_replacement import check_reader
from .skills_session_schema import has_skills_session_edits

_LATEST = (
    "SELECT DISTINCT ON (group_id) group_id,version,name,members,archived "
    "FROM companion_service.skills_groups ORDER BY group_id,version DESC"
)


def save(db, actor, command):
    existing = db.execute("SELECT * FROM (" + _LATEST + ") g WHERE group_id=%s", (command.group_id,)).fetchone()
    version = existing["version"] if existing else 0
    if version != int(command.expected_version):
        raise LeanConflict("stale_lean")
    if command.archived:
        if not existing or tuple(existing["members"]) != command.members or existing["name"] != command.name:
            raise LeanConflict("stale_lean")
    else:
        active = db.execute(
            "SELECT employee_id FROM (" + _LATEST_PEOPLE + ") p WHERE NOT archived AND employee_id=ANY(%s::text[])",
            (list(command.members),),
        ).fetchall()
        if len(active) != len(command.members):
            raise LeanConflict("skills_archived")
    db.execute(
        "INSERT INTO companion_service.skills_groups(group_id,version,name,members,archived,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (command.group_id, version + 1, command.name, list(command.members), command.archived, actor.sid),
    )
    return "saved", version + 1, command.group_id


def members(db, ref):
    row = db.execute("SELECT * FROM (" + _LATEST + ") g WHERE group_id=%s", (ref.group_id,)).fetchone()
    if not row or row["archived"] or str(row["version"]) != ref.version:
        raise LeanConflict("skills_preview")
    return tuple(row["members"])


def _start(db, actor, session_id, group, planned_on, skill_id):
    db.execute(
        "INSERT INTO companion_service.skills_sessions(session_id,group_id,group_version,planned_on,skill_id,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (session_id, group.group_id, int(group.version), planned_on, skill_id, actor.sid),
    )


def course_session(db, actor, command, codes):
    """Reference each personal assignment once. The original assignment holds every subsequent attempt."""
    session_id = "S" + token_hex(12).upper()
    _start(db, actor, session_id, command.group, command.planned_on, None)
    with db.cursor() as cursor:
        cursor.executemany(
            "INSERT INTO companion_service.skills_session_entries(session_id,employee_id,code) VALUES (%s,%s,%s)",
            [(session_id, person, code) for person, code in zip(command.employees, codes, strict=True)],
        )


def _normalized(note):
    return " ".join(note.casefold().split())


def check_course_evidence(db, command, *, photo=None, observation=None):
    if not (photo or observation) or not has_skills_groups(db):
        return
    # A trainer must describe this person's work. A photo submitted for one
    # attendee must not be counted as another attendee's proof of that item.
    rows = db.execute(
        "SELECT e.evidence->>'note' AS note,(e.evidence#>>'{photo,data}')=%s AS same_photo "
        "FROM companion_service.skills_session_entries mine "
        "JOIN companion_service.skills_session_entries peer USING(session_id) "
        "JOIN companion_service.skills_events e ON e.code=peer.code "
        "WHERE mine.code=%s AND peer.code<>mine.code AND e.skill_id=%s AND e.action=ANY(%s::text[])",
        (
            photo.data if photo else None,
            command.code,
            command.skill_id,
            ["approve"] if observation else ["pass", "fail"],
        ),
    )
    for row in rows:
        if row["same_photo"] or observation and _normalized(row["note"]) == _normalized(observation):
            raise LeanConflict("skills_observation")


def observation_access(db, actor, command):
    person = db.execute(
        "SELECT * FROM (" + _LATEST_PEOPLE + ") p WHERE employee_id=%s", (command.employee_id,)
    ).fetchone()
    if not person or person["archived"]:
        raise LeanConflict("skills_archived")
    if str(person["version"]) != command.employee_version:
        raise LeanConflict("stale_lean")
    if db.execute(
        "SELECT 1 FROM companion_service.skills_people WHERE employee_id=%s AND account_sid=%s LIMIT 1",
        (command.employee_id, actor.sid),
    ).fetchone():
        raise LeanConflict("skills_self")
    if command.assessment.procedure_id:
        check_reader(db, actor, {command.assessment.procedure_id})
    if command.assessment.manual:
        skills_manuals.require(db, actor)


def observe(db, actor, command):
    """One witnessed assessment per command, under the same lock as target and course changes."""
    current_members = members(db, command.group)
    subject = skills_session_edits.validate_observation(db, command)
    if not subject and command.employee_id not in current_members:
        raise LeanConflict("skills_preview")
    for assignment in assignment_rows(db, employees=[command.employee_id]):
        progress = assignment["progress"]
        if not progress["cancelled"] and any(
            item["skill_id"] == command.skill_id and item["state"] != "done" for item in progress["results"]
        ):
            raise LeanConflict("skills_open_course")
    evidence = command.assessment
    session = db.execute(
        "SELECT * FROM companion_service.skills_sessions WHERE session_id=%s", (command.session_id,)
    ).fetchone()
    if not session:
        _start(db, actor, command.session_id, command.group, evidence.assessed_on, command.skill_id)
    elif (
        session["group_id"] != command.group.group_id
        or not subject
        and str(session["group_version"]) != command.group.version
        or session["planned_on"] != evidence.assessed_on
        or not subject
        and session["skill_id"] != command.skill_id
    ):
        raise LeanConflict("stale_lean")
    skills_session_edits.check_duplicates(db, command, subject, _normalized)
    outcome, version, reference = assess(db, actor, command)
    skills_session_edits.attach(db, command, version)
    return outcome, version, reference


def sessions(db, actor, query, role):
    groups = tuple(
        skills_session_read.group(row)
        for row in db.execute("SELECT * FROM (" + _LATEST + ") g ORDER BY archived,name,group_id")
    )
    result = {"today": date.today(), "groups": groups, "targets": (), "sessions": (), "next_offset": None}
    if not query.group_id:
        return result
    selected = next((group for group in groups if group.group_id == query.group_id), None)
    if not selected:
        raise LeanConflict("lean_missing")
    extended = bool(has_skills_session_edits(db))
    result["can_edit_sessions"] = extended
    rights = scope(db, actor, role)
    if query.session_id:
        if not extended:
            raise LeanConflict("skills_install")
        return result | skills_session_read.detail(db, actor, role, query, rights)
    result["targets"] = skills_session_read.targets(db, actor, role, query, selected.members, rights)
    return result | skills_session_read.page(db, query, rights, extended)

"""Read amended session history and individual observations on separate, bounded pages."""

from collections import defaultdict
from datetime import date

from . import skills_session_access, skills_session_edits
from .history_names import history_names
from .lean_values import LeanConflict, stored
from .skills_group_values import (
    SkillsGroup,
    SkillsObservedResult,
    SkillsSession,
    SkillsSessionChange,
    SkillsSessionDetails,
    SkillsSessionMark,
)
from .skills_records import _targets, assignment_rows, summary

_PAGE = 10
_PROOFS = 25
_JOIN = (
    " FROM companion_service.skills_sessions s "
    "JOIN companion_service.skills_groups g ON g.group_id=s.group_id AND g.version=s.group_version "
    "WHERE s.group_id=%s "
)
_FIELDS = "SELECT s.session_id,s.planned_on,s.skill_id,g.* "


def targets(db, actor, role, query, people, rights):
    rows = _targets(db, actor, role, None, query, employee_ids=people)
    return tuple(row for row in rows if skills_session_access.permitted(row.target, rights))


def _versions(db, rows):
    names = history_names(db, (row["actor_sid"] for row in rows))
    return tuple(
        SkillsSessionChange(
            **dict(stored(SkillsSessionDetails, row["details"])),
            version=str(row["version"]),
            recorded_at=row["recorded_at"].isoformat(),
            recorded_by=row["actor_sid"],
            recorded_by_name=names.get(row["actor_sid"]),
        )
        for row in rows
    )


def _latest(db, keys):
    if not keys:
        return {}
    rows = db.execute(
        "SELECT DISTINCT ON (session_id) * FROM companion_service.skills_session_edits "
        "WHERE session_id=ANY(%s::text[]) ORDER BY session_id,version DESC",
        (keys,),
    ).fetchall()
    return {row["session_id"]: change for row, change in zip(rows, _versions(db, rows), strict=True)}


def _marks(db, session_id, change):
    subjects = {s.skill_id: s for s in change.subjects} if change else {}
    members = set(change.members) if change else set()
    rows = db.execute(
        "SELECT e.employee_id,e.version,"
        + skills_session_edits.PROOF_FIELDS
        + " FROM ("
        + skills_session_edits.ENTRIES
        + ") e JOIN companion_service.lean_training t USING(employee_id,skill_id,version) "
        "WHERE e.session_id=%s ORDER BY e.employee_id,t.skill_id,e.version DESC",
        (session_id,),
    )
    recorded = {}
    count = 0
    for row in rows:
        count += 1
        pair = (row["employee_id"], row["skill_id"])
        if pair in recorded or (
            change
            and (
                pair[0] not in members
                or not skills_session_edits.same(subjects.get(pair[1]), skills_session_edits.proof_subject(row))
            )
        ):
            continue
        recorded[pair] = SkillsSessionMark(employee_id=pair[0], skill_id=pair[1], version=str(row["version"]))
    return {"checked": tuple(recorded.values()), "observation_count": count}


def observation(row, names, *, detail=False):
    result = row["result"]
    return SkillsObservedResult(
        employee_id=row["employee_id"],
        employee=row["employee"],
        version=str(row["version"]),
        skill_id=row["skill_id"] if detail else None,
        subject=skills_session_edits.proof_subject(row) if detail else None,
        level=result["level"],
        evidence=result["evidence"],
        trainer=result["trainer"],
        has_photo=row["has_photo"],
        expires_on=date.fromisoformat(result["expires_on"]) if result["expires_on"] else None,
        recorded_at=row["recorded_at"].isoformat(),
        recorded_by=row["actor_sid"],
        recorded_by_name=names.get(row["actor_sid"]),
    )


def _observations(db, query):
    rows = db.execute(
        "SELECT e.employee_id,e.version,t.actor_sid,t.recorded_at,t.target->>'employee' AS employee,"
        "t.assessment - 'original' - 'signatures' - 'certificate' AS result,"
        "(t.assessment->>'original' IS NOT NULL) AS has_photo,"
        + skills_session_edits.PROOF_FIELDS
        + " FROM ("
        + skills_session_edits.ENTRIES
        + ") e JOIN companion_service.lean_training t USING(employee_id,skill_id,version) "
        "WHERE e.session_id=%s ORDER BY t.recorded_at DESC,e.employee_id,t.skill_id,e.version DESC LIMIT %s OFFSET %s",
        (query.session_id, _PROOFS + 1, query.observation_offset),
    ).fetchall()
    names = history_names(db, (r["actor_sid"] for r in rows[:_PROOFS]))
    return {
        "observations": tuple(observation(row, names, detail=True) for row in rows[:_PROOFS]),
        "next_observation": query.observation_offset + _PROOFS if len(rows) > _PROOFS else None,
    }


def group(row):
    return SkillsGroup(
        group_id=row["group_id"],
        version=str(row["version"]),
        name=row["name"],
        members=tuple(row["members"]),
        archived=row["archived"],
    )


def _entries(db, ids):
    assignments, observations = defaultdict(list), defaultdict(list)
    rows = db.execute(
        "SELECT e.*,t.actor_sid,t.recorded_at,t.target->>'employee' AS employee,t.assessment - 'original' AS result, "
        "(t.assessment->>'original' IS NOT NULL) AS has_photo "
        "FROM companion_service.skills_session_entries e "
        "LEFT JOIN companion_service.lean_training t USING(employee_id,skill_id,version) "
        "WHERE e.session_id=ANY(%s::text[]) ORDER BY e.employee_id",
        (ids,),
    ).fetchall()
    codes = {row["code"]: row["session_id"] for row in rows if row["code"]}
    if codes:
        for row in assignment_rows(db, codes=codes):
            assignments[codes[row["code"]]].append(summary(row))
    names = history_names(db, (row["actor_sid"] for row in rows if row["actor_sid"]))
    for row in rows:
        if row["code"]:
            continue
        observations[row["session_id"]].append(observation(row, names))
    return assignments, observations


def detail(db, actor, role, query, rights):

    where, params = skills_session_access.visible(rights, True)
    row = db.execute(
        _FIELDS + _JOIN + " AND s.session_id=%s AND s.skill_id IS NOT NULL " + where,
        (query.group_id, query.session_id, *params),
    ).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    initial = group(row)
    changes = db.execute(
        "SELECT * FROM companion_service.skills_session_edits WHERE session_id=%s ORDER BY version DESC LIMIT %s OFFSET %s",
        (query.session_id, _PAGE + 1, query.offset),
    ).fetchall()
    history = _versions(db, changes[:_PAGE])
    latest = history[0] if history and query.offset == 0 else _latest(db, [query.session_id]).get(query.session_id)
    selected = SkillsSession(
        session_id=row["session_id"],
        group=initial,
        planned_on=row["planned_on"],
        skill_id=row["skill_id"],
        assignments=(),
        change=latest,
        **_marks(db, query.session_id, latest),
        **_observations(db, query),
    )
    attendees = query.members or (latest.members if latest else initial.members)
    return {
        "sessions": (selected,),
        "targets": targets(db, actor, role, query, attendees, rights),
        "history": history,
        "next_offset": query.offset + _PAGE if len(changes) > _PAGE else None,
    }


def page(db, query, rights, extended):

    where, params = skills_session_access.visible(rights, extended)
    rows = db.execute(
        _FIELDS + _JOIN + where + " ORDER BY s.recorded_at DESC,s.session_id LIMIT %s OFFSET %s",
        (query.group_id, *params, _PAGE + 1, query.offset),
    ).fetchall()
    page_rows = rows[:_PAGE]
    ids = [row["session_id"] for row in page_rows]
    changed = _latest(db, ids) if extended else {}
    # A multi-subject session opens a separate, paged record. Never display the old
    # attendance list alone as if it covered the new work.
    assignments, observations = _entries(db, [key for key in ids if key not in changed])
    return {
        "sessions": tuple(
            SkillsSession(
                session_id=row["session_id"],
                group=group(row),
                planned_on=row["planned_on"],
                skill_id=row["skill_id"],
                change=changed.get(row["session_id"]),
                assignments=tuple(assignments[row["session_id"]]),
                observations=tuple(observations[row["session_id"]]),
            )
            for row in page_rows
        ),
        "next_offset": query.offset + _PAGE if len(rows) > _PAGE else None,
    }

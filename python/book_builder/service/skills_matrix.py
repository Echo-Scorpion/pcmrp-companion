"""Shared supervisor views over existing Skills evidence. Writes append definitions only."""

from datetime import datetime

from psycopg.types.json import Jsonb

from . import skills_matrix_links, skills_matrix_plans
from .history_names import history_names
from .lean_training import _skill_name
from .lean_values import LeanConflict, scan_grid, stored
from .skills_analytics import analytics
from .skills_items import preview as item_preview
from .skills_matrix_schema import has_skills_matrix
from .skills_matrix_values import (
    SkillsMatrices,
    SkillsMatricesQuery,
    SkillsMatrixDefinition,
    SkillsMatrixEdition,
    SkillsMatrixPerson,
    SkillsMatrixSave,
    SkillsMatrixSummary,
)
from .skills_people import roster, save_people
from .skills_records import _targets
from .skills_replacement import check_reader
from .skills_training_items import training_items
from .skills_values import SkillsAccount, SkillsPeopleSave, SkillsPersonChange
from .systems import _allowed

__all__ = ["SkillsMatrices", "SkillsMatricesQuery", "SkillsMatrixSave", "matrices", "require_installed", "save"]

_PAGE = 12
_CHANGED = "skills_matrix_changed"


def require_installed(db):
    if not has_skills_matrix(db):
        raise LeanConflict("skills_install")


def _supervisors(db):
    rules = db.execute(
        "SELECT system_id,mode,members,supervisors FROM companion_service.system_changes "
        "WHERE system_id='skills' ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    accounts = db.execute(
        "SELECT p.sid,p.role,coalesce(nullif(c.display_name,''),nullif(p.account_name,''),p.sid) AS name "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "WHERE p.enabled ORDER BY name,p.sid"
    )
    return {
        row["sid"]: SkillsAccount(sid=row["sid"], name=row["name"])
        for row in accounts
        if _allowed(rules, row["sid"], row["role"]) and _allowed(rules, row["sid"], row["role"], supervise=True)
    }


def _catalog(db, actor, query, role, definitions=()):
    """Existing profiles, active matrix-only associates and unambiguous live skill codes."""
    people = {p.employee_id: p for p in roster(db, actor, query, role)["people"] if not p.archived}
    active, choices = skills_matrix_links.choices(db, actor, role, people, definitions)
    return (
        {
            key: SkillsMatrixPerson(
                employee_id=key,
                employee=p.employee,
                station=p.station,
                shift=p.shift,
                version=p.version,
                details=p.details,
                has_photo=p.has_photo,
            )
            for key, p in people.items()
            if p.version != "0" or key in active
        },
        choices,
    )


def _row(db, key, version=None):
    return db.execute(
        "SELECT * FROM companion_service.skills_matrices WHERE matrix_id=%s "
        + ("AND version=%s " if version else "")
        + "ORDER BY version DESC LIMIT 1",
        (key, int(version)) if version else (key,),
    ).fetchone()


def authorize(db, actor, key, version=None, *, command=None):
    """Check both the signed edition and its current replacement before a read or receipt replay."""
    require_installed(db)
    links = set()
    if command:
        links.update(item.procedure_id for item in command.skills if item.procedure_id)
        if command.copied_from:
            source = command.copied_from
            authorize(db, actor, source.matrix_id, source.version)
    current = _row(db, key)
    rows = [current]
    if version and int(version) and current and current["version"] != int(version):
        rows.append(_row(db, key, version))
    for row in rows:
        if row:
            links.update(item["procedure_id"] for item in row["definition"]["skills"] if item.get("procedure_id"))
    check_reader(db, actor, links)


def _current_choices(definition, choices):
    return {
        item.skill_id: choices[item.skill_id]
        for item in definition.skills
        if item.skill_id in choices
        and _skill_name(item.skill) == _skill_name(choices[item.skill_id].skill)
        and (not item.procedure_id or choices[item.skill_id].procedure_id == item.procedure_id)
    }


def _add_people(db, actor, command):
    if not command.new_people:
        return
    # Existing people include earlier matrix-only associates and archived profiles.
    # Never replace an old identity, attach a sign-in or infer it from a matching name.
    known = {p.employee_id for p in roster(db, actor, command, None)["people"]}
    if any(person.employee_id in known for person in command.new_people):
        raise LeanConflict("stale_lean")
    people = tuple(
        SkillsPersonChange(
            employee_id=p.employee_id,
            employee=p.employee,
            shift=p.shift,
            station=p.station,
            expected_version="0",
            details=p.details,
        )
        for p in command.new_people
    )
    save_people(db, actor, SkillsPeopleSave(expected_context=command.expected_context, people=people))


def save(db, actor, command):
    # execute_lean holds the state lock and validates supervisor access before command replay.
    current = _row(db, command.matrix_id)
    version = current["version"] if current else 0
    if (
        version != int(command.expected_version)
        or bool(current and current["definition"]["archived"]) != command.restore
    ):
        raise LeanConflict("stale_lean")
    definition = command.model_dump(
        mode="json",
        exclude={"expected_context", "expected_version", "restore", "clear_second_supervisor", "new_people"},
    )
    if current:
        # Older clients cannot silently remove a co-owner they never displayed.
        removing = bool(current["definition"].get("second_supervisor_sid") and not command.second_supervisor_sid)
        if removing != command.clear_second_supervisor:
            raise LeanConflict("stale_lean")
        pinned = {i["skill_id"]: i["procedure_id"] for i in current["definition"]["skills"] if i.get("procedure_id")}
        if any(i.skill_id in pinned and pinned[i.skill_id] != i.procedure_id for i in command.skills):
            raise LeanConflict(_CHANGED)
        definition["copied_from"] = current["definition"]["copied_from"]
    if command.archived:
        # Retiring an obsolete view must remain possible even after a supervisor or member left.
        if not current or definition != current["definition"] | {"archived": True}:
            raise LeanConflict("stale_lean")
    else:
        if command.copied_from:
            source = _row(db, command.copied_from.matrix_id)
            if not source or str(source["version"]) != command.copied_from.version:
                raise LeanConflict(_CHANGED)
        # Roster creation, final choices and the matrix save share one rollback boundary.
        _add_people(db, actor, command)
        people, choices = _catalog(db, actor, command, None, (command,))
        supervisors = _supervisors(db)
        if (
            command.supervisor_sid not in supervisors
            or (command.second_supervisor_sid and command.second_supervisor_sid not in supervisors)
            or set(command.employees) - people.keys()
            or len(_current_choices(command, choices)) != len(command.skills)
        ):
            raise LeanConflict(_CHANGED)
    db.execute(
        "INSERT INTO companion_service.skills_matrices(matrix_id,version,definition,actor_sid) VALUES (%s,%s,%s,%s)",
        (command.matrix_id, version + 1, Jsonb(definition), actor.sid),
    )
    return "saved", version + 1, command.matrix_id


def _stamp(row, names, supervisors):
    sid = row["definition"]["supervisor_sid"]
    second = row["definition"].get("second_supervisor_sid")
    return dict(
        matrix_id=row["matrix_id"],
        version=str(row["version"]),
        recorded_at=row["recorded_at"].isoformat(),
        recorded_by=row["actor_sid"],
        recorded_by_name=names.get(row["actor_sid"]),
        supervisor_name=names.get(sid),
        supervisor_active=sid in supervisors,
        second_supervisor_name=names.get(second),
        second_supervisor_active=second in supervisors if second else None,
    )


def _names(db, rows):
    return history_names(
        db,
        (
            sid
            for row in rows
            for sid in (
                row["actor_sid"],
                row["definition"]["supervisor_sid"],
                row["definition"].get("second_supervisor_sid"),
            )
        ),
    )


def _list(db, actor, role, query, supervisors):
    procedures, hidden, _ = skills_matrix_links.scope(db, actor, role)
    rows = db.execute(
        "SELECT * FROM (SELECT DISTINCT ON (matrix_id) * FROM companion_service.skills_matrices "
        "ORDER BY matrix_id,version DESC) m WHERE (definition->>'archived')::boolean=%s "
        "AND (NOT %s OR definition->>'supervisor_sid'=%s OR definition->>'second_supervisor_sid'=%s) "
        "AND strpos(lower(matrix_id || ' ' || (definition->>'name')),lower(%s))>0 "
        "AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.definition->'skills') s "
        "WHERE s->>'procedure_id' IS NOT NULL AND (NOT %s OR s->>'procedure_id'=ANY(%s::text[]))) "
        "ORDER BY lower(definition->>'name'),matrix_id LIMIT %s OFFSET %s",
        (
            query.archived,
            bool(query.owned_only),
            actor.sid,
            actor.sid,
            query.search,
            procedures,
            hidden,
            _PAGE + 1,
            query.offset,
        ),
    ).fetchall()
    names = _names(db, rows[:_PAGE])
    items = tuple(
        SkillsMatrixSummary(
            **_stamp(row, names, supervisors),
            name=row["definition"]["name"],
            archived=row["definition"]["archived"],
            people_count=len(row["definition"]["employees"]),
            skill_count=len(row["definition"]["skills"]),
        )
        for row in rows[:_PAGE]
    )
    result = {"items": items, "next_offset": query.offset + _PAGE if len(rows) > _PAGE else None}
    if query.dashboard:
        result["dashboard"] = tuple(stored(SkillsMatrixDefinition, row["definition"]) for row in rows[:_PAGE])
    return result


def matrices(db, actor, query, role):
    checked = datetime.now().astimezone()
    result = dict(
        today=checked.date(),
        checked_at=checked.isoformat(),
        items=(),
        next_offset=None,
        selected=None,
        supervisors=(),
        people=(),
        choices=(),
        targets=(),
    )
    if query.link_preview:
        return result | {"link_preview": item_preview(db, actor, query.link_preview)}
    if query.analytics:
        return result | {"analytics": analytics(db, actor, query, role, checked.date())}
    if query.training_items:
        return result | training_items(db, actor, query, role, _PAGE)
    supervisors = _supervisors(db)
    if not query.matrix_id and not query.edit:
        result.update(_list(db, actor, role, query, supervisors))
        if not result.get("dashboard"):
            return result
        people, choices = _catalog(db, actor, query, role, result["dashboard"])
        employees = {key for item in result["dashboard"] for key in item.employees if key in people}
        skills = {key for item in result["dashboard"] for key in _current_choices(item, choices)}
        targets = (
            _targets(
                db,
                actor,
                role,
                None,
                query,
                employee_ids=sorted(employees),
                skill_ids=sorted(skills),
                include_archived=True,
            )
            if employees and skills
            else ()
        )
        selected = {
            (person, skill.skill_id, _skill_name(skill.skill), skill.procedure_id)
            for item in result["dashboard"]
            for person in item.employees
            for skill in item.skills
            if skill.skill_id in skills
        }
        targets = skills_matrix_plans.projected(db, targets, result["dashboard"])
        return result | {
            "people": tuple(people[key] for key in sorted(employees)),
            "choices": tuple(choices[key] for key in sorted(skills)),
            "targets": tuple(
                row
                for row in targets
                if any(
                    (row.target.employee_id, row.target.skill_id, _skill_name(row.target.skill), key) in selected
                    for key in (None, row.target.procedure_id)
                )
            ),
        }
    if query.matrix_id:
        current = _row(db, query.matrix_id)
        row = _row(db, query.matrix_id, query.version) if query.version else current
        if not row or not current:
            raise LeanConflict("lean_missing")
        definition = stored(SkillsMatrixDefinition, row["definition"])
        result["selected"] = SkillsMatrixEdition(
            **_stamp(row, _names(db, [row]), supervisors),
            definition=definition,
            latest_version=str(current["version"]),
            qr=scan_grid("MATRIX/" + definition.matrix_id)
            if row["version"] == current["version"] and not definition.archived and not query.edit
            else None,
        )
    people, choices = _catalog(db, actor, query, role, (definition,) if query.matrix_id else ())
    if query.edit:
        result["supervisors"] = tuple(supervisors.values())
    else:
        people = {key: people[key] for key in definition.employees if key in people}
        choices = _current_choices(definition, choices)
        # Old definitions explain prior choices. Today's results must never be presented as historical grades.
        if people and choices and not definition.archived and row["version"] == current["version"]:
            required = {s.skill_id: s.procedure_id for s in definition.skills if s.procedure_id}
            targets = _targets(
                db, actor, role, None, query, employee_ids=list(people), skill_ids=list(choices), include_archived=True
            )
            result["targets"] = tuple(
                item
                for item in targets
                if item.target.skill_id in choices
                and (item.target.skill_id not in required or item.target.procedure_id == required[item.target.skill_id])
                and _skill_name(item.target.skill) == _skill_name(choices[item.target.skill_id].skill)
            )
            result["targets"] = skills_matrix_plans.projected(
                db, result["targets"], [definition], selected=definition.matrix_id
            )
    return result | {"people": tuple(people.values()), "choices": tuple(choices.values())}

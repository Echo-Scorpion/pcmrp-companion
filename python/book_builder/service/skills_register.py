"""A supervisor view of current evidence, with one row for each matching active matrix."""

from collections import defaultdict
from datetime import date

from . import (
    lean_training,
    skills_catalog,
    skills_certificates,
    skills_matrix_links,
    skills_matrix_plans,
    skills_people,
    skills_records,
)
from .lean_skills import SkillsQuery
from .lean_values import LeanConflict
from .skills_catalog import fold, within
from .skills_registry_values import TrainingRecord


def _matrix_index(db, pairs, rejected, restricted, procedures):
    result, hidden = defaultdict(list), set()
    if not pairs:
        return result, hidden
    rows = db.execute(
        "SELECT * FROM (SELECT DISTINCT ON (matrix_id) matrix_id,version,definition "
        "FROM companion_service.skills_matrices ORDER BY matrix_id,version DESC) m "
        "WHERE definition->>'archived'='false' AND definition->'employees' ?| %s::text[] ORDER BY matrix_id",
        (list({employee for employee, _ in pairs}),),
    )
    for row in rows:
        definition = row["definition"]
        blocked = any(
            item["skill_id"] in rejected
            or (item.get("procedure_id") and (not procedures or item["procedure_id"] in restricted))
            for item in definition["skills"]
        )
        for item in definition["skills"]:
            for employee in definition["employees"]:
                pair = employee, item["skill_id"]
                target = pairs.get(pair)
                if not target or fold(item["skill"]) != fold(target.skill):
                    continue
                if blocked:
                    hidden.add(pair)
                    continue
                result[pair].append((row["matrix_id"], definition["name"], str(row["version"]), item["level"]))
    return result, hidden


def _course_index(db, pairs, rejected, restricted, procedures, documents):
    result = defaultdict(set)
    if not pairs:
        return result
    rows = skills_records.assignment_rows(
        db, employees={employee for employee, _ in pairs}, hidden=restricted, documents=documents, slips=True
    )
    for row in rows:
        if row["progress"]["cancelled"] or row["archived"]:
            continue
        items = [item for section in row["course"]["sections"] for item in section["items"]]
        if any(i["skill_id"] in rejected or (i.get("procedure_id") and not procedures) for i in items):
            continue
        for item in items:
            pair = row["employee_id"], item["skill_id"]
            if pair in pairs and fold(item["skill"]) == fold(pairs[pair].skill):
                result[pair].add(row["course_id"])
    return result


def _allowed_people(db, actor, query, role):
    scope = skills_catalog.Scope(db, actor)
    return {
        p.employee_id: p
        for p in skills_people.roster(db, actor, query, role)["people"]
        if not p.archived and (not p.details or scope.permits(p.details.site, p.details.tags))
    }


def current(db, actor, query, role, *, editing=False):
    # Fetch a single bounded set. Paging or selecting an employee must not change
    # their achieved level, course appointment, expiry or signature requirement.
    procedures, restricted, documents = skills_matrix_links.scope(db, actor, role)
    _, rejected = skills_catalog.definitions(db, actor)
    people = _allowed_people(db, actor, query, role)
    details = {}
    answer = lean_training.coverage(
        db,
        actor,
        SkillsQuery(expected_context=query.expected_context),
        role,
        employee_id=query.employee_id,
        skill_id=query.skill_id,
        procedure_id=query.procedure_id,
        page_size=5000,
        include_trainer=True,
        register_details=details,
    )
    if answer["next_offset"] is not None:
        raise LeanConflict("skills_narrow")
    coverage = {
        (r.target.employee_id, r.target.skill_id): r
        for r in answer["items"]
        if r.target.employee_id in people
        and r.target.skill_id not in rejected
        and (not r.target.procedure_id or (procedures and r.target.procedure_id not in restricted))
    }
    pairs = {pair: r.target for pair, r in coverage.items()}
    matrices, hidden = _matrix_index(db, pairs, rejected, restricted, procedures)
    courses = _course_index(db, pairs, rejected, restricted, procedures, documents)
    additions = skills_certificates.additions(
        db,
        [
            (*pair, int(detail["assessment_version"]))
            for pair, detail in details.items()
            if pair in coverage and not detail["has_certificate"]
        ],
    )
    for employee, skill, _ in additions:
        details[employee, skill]["has_certificate"] = True
    plans = skills_matrix_plans.dates(db, coverage.values())
    records = []
    for pair, row in coverage.items():
        if pair in hidden and (editing or pair not in matrices):
            continue
        employee_id, skill_id = pair
        person = people[employee_id]
        target = row.target
        for key, title, version, level in matrices.get(pair, [(None, None, None, target.level)]):
            records.append(
                TrainingRecord(
                    employee_id=employee_id,
                    employee=person.employee,
                    trainer=row.trainer,
                    gaps=row.gaps,
                    site=(person.details.site if person.details else None) or "ALL",
                    skill_id=skill_id,
                    skill=target.skill,
                    version=row.version,
                    matrix_id=key,
                    matrix=title,
                    matrix_version=version,
                    courses=tuple(sorted(courses[pair])),
                    procedure_id=target.procedure_id,
                    current_revision=row.current_revision,
                    target_level=level,
                    level=row.level,
                    assessed_on=row.assessed_on,
                    planned_on=plans.get(pair, {}).get(key, row.planned_on),
                    expires_on=row.expires_on,
                    overdue=bool(row.expires_on and row.expires_on < answer["today"]),
                    require_signatures=row.require_signatures,
                    **details.get(pair, {}),
                )
            )
            if len(records) > 20_000 or len(courses[pair]) > 100:
                raise LeanConflict("skills_narrow")
    return records, coverage


def _matches(row, query):
    return (
        (not query.course_id or query.course_id in row.courses)
        and (not query.matrix_id or query.matrix_id == row.matrix_id)
        and (not query.matrix or fold(query.matrix) == fold(row.matrix or ""))
        and (not query.site or fold(query.site) == fold(row.site))
        and (query.overdue is None or query.overdue == row.overdue)
        and (query.level_min is None or (row.level or 0) >= query.level_min)
        and (query.level_below is None or (row.level or 0) < query.level_below)
        and within(row.expires_on, query.expiry_from, query.expiry_to)
        and within(row.planned_on, query.plan_from, query.plan_to)
    )


def listing(db, actor, query, role):
    rows, _ = current(db, actor, query, role)
    rows = [row for row in rows if _matches(row, query)]
    for field in ("employee", "skill"):
        value = getattr(query, field)
        if value:
            exact = [row for row in rows if fold(getattr(row, field)) == fold(value)]
            rows = exact or [row for row in rows if skills_catalog.similar(getattr(row, field), value)]
    if query.sort == "id":
        if query.descending:
            rows.reverse()
    else:

        def sort_key(row):
            val = getattr(row, query.sort)
            return fold(val) if isinstance(val, str) else val

        present = [r for r in rows if sort_key(r) is not None]
        absent = [r for r in rows if sort_key(r) is None]
        rows = sorted(present, key=sort_key, reverse=query.descending) + absent
    return dict(today=date.today(), preview=None, **skills_catalog.page(rows, query.offset, query.limit))

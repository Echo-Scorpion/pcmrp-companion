"""An append-only training file for each employee and skill. No sign-in grants or operation release."""

from datetime import date

from psycopg.types.json import Jsonb

from . import skills_catalog, skills_certificates, skills_manuals, skills_matrix_plans
from .history_names import history_names
from .lean_instructions import approved_versions
from .lean_skills import Assessment, SkillCoverage, SkillTarget, TrainingEvent, skill_gaps
from .lean_values import LeanConflict, stored
from .skills_coverage import planned_dates
from .skills_evidence import attach, authorize_upload
from .skills_matrix_schema import witnessed_pairs
from .skills_people import is_archived
from .skills_schema import has_skills
from .sop_access import missing_permissions
from .sop_sites import hidden_for
from .systems import employee_systems, require_system


def _latest(connection, employee, skill):
    return connection.execute(
        "SELECT version,target FROM companion_service.lean_training WHERE employee_id=%s AND skill_id=%s "
        "ORDER BY version DESC LIMIT 1",
        (employee, skill),
    ).fetchone()


def _skill_name(value):
    return " ".join(value.split()).casefold()


def _active_names(connection, skills, *, exclude_employee=None):
    """All current assignments of these skills, independent of the selected shift or page."""
    if not skills:
        return {}
    params = [list(skills), "false"]
    where = ""
    if exclude_employee:
        where = " AND t.employee_id<>%s"
        params.append(exclude_employee)
    rows = connection.execute(
        "SELECT DISTINCT t.skill_id,t.target->>'skill' AS skill FROM companion_service.lean_training t "
        "WHERE t.skill_id=ANY(%s::text[]) AND t.target->>'archived'=%s "
        "AND t.version=(SELECT max(version) FROM companion_service.lean_training v "
        "WHERE v.employee_id=t.employee_id AND v.skill_id=t.skill_id)" + where,
        params,
    ).fetchall()
    names = {}
    for row in rows:
        names.setdefault(row["skill_id"], set()).add(_skill_name(row["skill"]))
    return names


def _check_identity(connection, target):
    # Called under the service state lock. An existing conflicting assignment can be corrected
    # to match its peers, or archived without rewriting the original training record.
    others = _active_names(connection, [target.skill_id], exclude_employee=target.employee_id)
    if others.get(target.skill_id, set()) - {_skill_name(target.skill)}:
        raise LeanConflict("lean_skill_identity")


def _append(connection, actor, target, version, evidence=None, *, followup=None):
    # A recorded practical check (including a renewal) closes this booking. Earlier target
    # versions retain its date. Course bookings are tracked against each assignment separately.
    if evidence and followup:
        target = target.model_copy(update={"planned_on": followup})
    elif target.planned_on and (evidence or target.archived):
        target = target.model_copy(update={"planned_on": None})
    search = " ".join(
        filter(
            None,
            (
                target.employee_id,
                target.employee,
                target.shift,
                target.station,
                target.skill_id,
                target.skill,
                target.procedure_id,
                target.manual.code if target.manual else None,
            ),
        )
    )
    connection.execute(
        "INSERT INTO companion_service.lean_training(employee_id,skill_id,version,search_key,target,assessment,actor_sid) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (
            target.employee_id,
            target.skill_id,
            version,
            search.casefold(),
            Jsonb(target.model_dump(mode="json")),
            Jsonb(evidence.model_dump(mode="json")) if evidence else None,
            actor.sid,
        ),
    )
    return "assessed" if evidence else "saved", version, f"{target.employee_id}/{target.skill_id}"


def authorize_site(connection, actor, command):
    hidden = hidden_for(connection, actor)
    target = getattr(command, "target", None)
    key = target or command
    prior = connection.execute(
        "SELECT target->>'procedure_id' AS id,target ? 'manual' AS managed FROM companion_service.lean_training "
        "WHERE employee_id=%s AND skill_id=%s AND version=%s",
        (key.employee_id, key.skill_id, int(command.expected_version)),
    ).fetchone()
    if (prior and prior["managed"]) or (target or command.assessment).manual:
        skills_manuals.require(connection, actor)
    if (prior and prior["id"] in hidden) or (target or command.assessment).procedure_id in hidden:
        raise LeanConflict("lean_missing")


def validate_booking(connection, target, previous):
    if target.planned_on and not target.archived:
        if (target.planned_on.isoformat() != previous and target.planned_on < date.today()) or (
            target.due_on and target.planned_on > target.due_on
        ):
            raise LeanConflict("skills_date")
        if (
            has_skills(connection)
            and connection.execute(
                "SELECT 1 FROM companion_service.skills_assignments a "
                "JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code "
                "ORDER BY version DESC LIMIT 1) e ON true "
                "CROSS JOIN LATERAL jsonb_array_elements(e.progress->'results') r "
                "WHERE a.employee_id=%s AND r->>'skill_id'=%s AND e.progress->>'cancelled'='false' "
                "AND r->>'state'<>'done' LIMIT 1",
                (target.employee_id, target.skill_id),
            ).fetchone()
        ):
            raise LeanConflict("skills_open_course")


def validate_target(connection, actor, command):
    target = command.target
    if not target.archived:
        skills_catalog.require_subjects(connection, actor, [target])
    if has_skills(connection) and is_archived(connection, target.employee_id):
        raise LeanConflict("skills_archived")
    latest = _latest(connection, target.employee_id, target.skill_id)
    if (latest["version"] if latest else 0) != int(command.expected_version):
        raise LeanConflict("stale_lean")
    if latest and latest["target"].get("manual") and stored(SkillTarget, latest["target"]).manual != target.manual:
        # An older client or an unrelated edit cannot discard a managed reference.
        raise LeanConflict("skills_changed")
    if target.manual and not target.archived:
        skills_manuals.verify(connection, actor, {target.manual})
    previous = latest["target"].get("planned_on") if latest else None
    if command.clear_plan and not previous:
        raise LeanConflict("stale_lean")
    if previous and not target.planned_on and not target.archived and not command.clear_plan:
        # A legacy client must not silently drop an appointment it cannot display.
        raise LeanConflict("stale_lean")
    validate_booking(connection, target, previous)
    if not (target.archived and latest and _skill_name(latest["target"]["skill"]) == _skill_name(target.skill)):
        _check_identity(connection, target)
    if target.procedure_id and not target.archived:
        require_system(connection, actor, "procedures")
        if not approved_versions(connection, [target.procedure_id]):
            raise LeanConflict("lean_not_approved")
    return previous


def save_target(connection, actor, command, *, preserve_scoped=True):
    previous = validate_target(connection, actor, command)
    target = command.target
    result = _append(connection, actor, target, int(command.expected_version) + 1)
    if preserve_scoped and previous == (target.planned_on.isoformat() if target.planned_on else None):
        skills_matrix_plans.append(connection, target, result[1])
    return result


def validate_assessment(connection, actor, command, *, awaiting_signatures=False):
    latest = _latest(connection, command.employee_id, command.skill_id)
    if not latest or latest["version"] != int(command.expected_version):
        raise LeanConflict("stale_lean")
    target = stored(SkillTarget, latest["target"])
    if has_skills(connection) and is_archived(connection, target.employee_id):
        raise LeanConflict("skills_archived")
    evidence = command.assessment
    if target.archived or evidence.procedure_id != target.procedure_id or evidence.manual != target.manual:
        raise LeanConflict("lean_transition")
    _check_identity(connection, target)
    if evidence.assessed_on > date.today():
        raise LeanConflict("lean_skill_date")
    if target.manual:
        skills_manuals.verify(connection, actor, {target.manual}, assessed_on=evidence.assessed_on)
    if target.procedure_id:
        require_system(connection, actor, "procedures")
        approved = approved_versions(connection, [target.procedure_id]).get(target.procedure_id)
        if not approved or approved.current != evidence.procedure_revision:
            raise LeanConflict("stale_lean")
        if approved.reverify_on and evidence.assessed_on < approved.reverify_on:
            raise LeanConflict("lean_skill_retraining")
    if not awaiting_signatures and not evidence.signatures and witnessed_pairs(connection, [target]):
        raise LeanConflict("skills_evidence")
    if evidence.signatures or evidence.certificate:
        authorize_upload(connection, actor, command)
    return target


def assess(connection, actor, command, *, followup=None):
    if command.witness_pair_id:
        from .skills_witness import receive

        command = receive(connection, actor, command)
    target = validate_assessment(connection, actor, command)
    evidence = command.assessment
    result = _append(connection, actor, target, int(command.expected_version) + 1, evidence, followup=followup)
    if evidence.certificate:
        attach(connection, actor, command, result[1])
    return result


def coverage(
    connection,
    actor,
    query,
    role,
    *,
    employee_id=None,
    employee_ids=None,
    skill_id=None,
    procedure_id=None,
    skill_ids=None,
    page_size=100,
    include_trainer=False,
    register_details=None,
):
    person = "false"
    courses = has_skills(connection)
    if courses:
        person = (
            "coalesce((SELECT p.archived FROM companion_service.skills_people p "
            "WHERE p.employee_id=t.employee_id ORDER BY p.version DESC LIMIT 1),false)"
        )
    where = " AND (t.target->>'archived'='true' OR " + person + ")=%s"
    params = [query.archived]
    hidden = hidden_for(connection, actor)
    if not skills_manuals.enabled(connection, actor, role):
        where += " AND NOT (t.target ? 'manual')"
    if hidden:
        where += " AND NOT coalesce(t.target->>'procedure_id','')=ANY(%s::text[]) AND NOT coalesce(a.target->>'procedure_id','')=ANY(%s::text[])"
        params.extend([hidden, hidden])
    if employee_ids is not None:
        where += " AND t.employee_id=ANY(%s::text[])"
        params.append(list(employee_ids))
    if skill_ids is not None:
        where += " AND t.skill_id=ANY(%s::text[])"
        params.append(list(skill_ids))
    for column, value in (
        ("t.employee_id", employee_id),
        ("t.skill_id", skill_id),
        ("t.target->>'procedure_id'", procedure_id),
    ):
        if value:
            where += f" AND {column}=%s"
            params.append(value)
    for field in ("shift", "station"):
        value = getattr(query, field)
        if value:
            where += f" AND t.target->>'{field}'=%s"
            params.append(value)
    if query.search:
        where += " AND strpos(t.search_key,%s)>0"
        params.append(query.search.casefold())
    rows = connection.execute(
        "SELECT t.version,t.target,a.target->>'skill' AS assessed_skill,a.version AS grade_version,"
        "a.assessment->>'original' IS NOT NULL AS has_photo,a.assessment->>'signatures' IS NOT NULL AS has_signatures,"
        "a.assessment->>'certificate' IS NOT NULL AS has_certificate,"
        "a.assessment - 'original' - 'signatures' - 'certificate' AS evidence "
        "FROM companion_service.lean_training t "
        "LEFT JOIN companion_service.lean_training a ON t.employee_id=a.employee_id AND t.skill_id=a.skill_id "
        "AND a.version=(SELECT max(version) FROM companion_service.lean_training e "
        "WHERE e.employee_id=t.employee_id AND e.skill_id=t.skill_id AND e.assessment IS NOT NULL) "
        "WHERE t.version=(SELECT max(version) FROM companion_service.lean_training v "
        "WHERE v.employee_id=t.employee_id AND v.skill_id=t.skill_id)"
        + where
        + " ORDER BY t.employee_id,t.skill_id LIMIT %s OFFSET %s",
        (*params, page_size + 1, query.offset),
    ).fetchall()
    today = date.today()
    data = [
        (stored(SkillTarget, row["target"]).model_copy(update={"archived": query.archived}), row)
        for row in rows[:page_size]
    ]
    names = _active_names(connection, {target.skill_id for target, _ in data if not target.archived})
    planned = planned_dates(connection, [target for target, _ in data]) if courses and not query.archived else {}
    witnessed = witnessed_pairs(connection, [target for target, _ in data]) if courses and not query.archived else set()
    keys = {target.procedure_id for target, _ in data if target.procedure_id}
    manuals = skills_manuals.current(connection, {target.manual for target, _ in data if target.manual})
    versions = {}
    if keys and "procedures" in employee_systems(connection, actor, role).enabled:
        require_system(connection, actor, "procedures")
        versions = approved_versions(connection, keys)
    items = []
    for target, row in data:
        current, reverify, effective = versions.get(target.procedure_id, (None, None, None))
        # Never transfer a demonstrated level to a different skill just because its code was reused.
        applicable = row["evidence"] and _skill_name(row["assessed_skill"]) == _skill_name(target.skill)
        evidence = stored(Assessment, row["evidence"]) if applicable else None
        if register_details is not None and evidence:
            register_details[target.employee_id, target.skill_id] = dict(
                assessment_version=str(row["grade_version"]),
                has_signatures=row["has_signatures"],
                has_certificate=row["has_certificate"],
                has_photo=row["has_photo"],
                notes=evidence.notes,
                activity_details=evidence.activity_details,
            )
        gaps = skill_gaps(
            target, evidence, today, current, reverify, effective, manual_current=target.manual in manuals
        )
        if len(names.get(target.skill_id, ())) > 1:
            gaps += ("name_conflict",)
        items.append(
            SkillCoverage(
                version=str(row["version"]),
                target=target,
                trainer=evidence.trainer if include_trainer and evidence else None,
                level=evidence.level if evidence else None,
                assessed_on=evidence.assessed_on if evidence else None,
                expires_on=evidence.expires_on if evidence else None,
                assessed_revision=evidence.procedure_revision if evidence else None,
                current_revision=current,
                reverify_since=reverify,
                reverify_on=effective,
                planned_on=None
                if target.archived
                else planned.get((target.employee_id, target.skill_id, row["version"]), target.planned_on),
                require_signatures=(target.employee_id, target.skill_id) in witnessed,
                gaps=gaps,
            )
        )
    return {
        "today": today,
        "items": tuple(items),
        "next_offset": query.offset + page_size if len(rows) > page_size else None,
    }


def history(connection, actor, query, role):
    restricted = hidden_for(connection, actor)
    documents = skills_manuals.enabled(connection, actor, role)
    # An explicit session result keeps the same visibility and evidence checks as a history page.
    version = int(query.version) if query.version is not None else None
    rows = connection.execute(
        "SELECT * FROM companion_service.lean_training WHERE employee_id=%s AND skill_id=%s "
        "AND (%s::bigint IS NULL OR version=%s) "
        "AND NOT coalesce(target->>'procedure_id','')=ANY(%s::text[]) "
        "AND (%s OR NOT (target ? 'manual')) "
        "ORDER BY version DESC LIMIT 21 OFFSET %s",
        (query.employee_id, query.skill_id, version, version, restricted, documents, query.offset),
    ).fetchall()
    names = history_names(connection, (row["actor_sid"] for row in rows[:20]))
    links = {row["target"]["procedure_id"] for row in rows[:20] if row["target"].get("procedure_id")}
    hidden = missing_permissions(connection, links, {actor.sid}).get(actor.sid, set()) if links else set()

    addenda = skills_certificates.additions(
        connection,
        [
            (query.employee_id, query.skill_id, row["version"])
            for row in rows[:20]
            if row["assessment"]
            and not row["assessment"].get("certificate")
            and row["target"].get("procedure_id") not in hidden
        ],
    )

    def assessment(row):
        if not row["assessment"]:
            return None
        record = stored(Assessment, row["assessment"])
        if row["target"].get("procedure_id") in hidden:
            return record.model_copy(update={"signatures": None, "certificate": None, "original": None})
        return record

    events = tuple(
        TrainingEvent(
            version=str(row["version"]),
            target=stored(SkillTarget, row["target"]),
            assessment=assessment(row),
            certificate_addendum=addenda.get((query.employee_id, query.skill_id, row["version"])),
            has_signatures=bool(row["assessment"] and row["assessment"].get("signatures")),
            recorded_by=row["actor_sid"],
            recorded_by_name=names.get(row["actor_sid"]),
            recorded_at=row["recorded_at"].isoformat(),
        )
        for row in rows[:20]
    )
    return {"today": date.today(), "events": events, "next_offset": query.offset + 20 if len(rows) > 20 else None}

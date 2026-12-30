"""Named Skills reads and one confirmed, version-bound assessment or training appointment."""

import json
from datetime import date
from hashlib import sha256

from . import lean_training, skills_catalog, skills_catalog_schema, skills_matrix_plans, skills_register
from . import skills_registry_values as values
from .lean_skills import Assessment, RecordAssessment, SaveSkillTarget
from .lean_values import LeanConflict, LeanReceipt
from .skills_evidence_schema import has_skills_evidence
from .skills_matrix_schema import has_skills_matrix
from .skills_values import SkillsPeopleSave
from .systems import require_system


def endpoints(endpoint):
    return {
        "/lean/skills-library": endpoint(
            "readSkillsLibrary", values.SkillsLibraryQuery, values.SkillsLibrary, "skills", skills_catalog.library, True
        ),
        "/lean/skills-definition": endpoint(
            "saveSkillsDefinition", values.SkillsDefinitionSave, LeanReceipt, "skills", skills_catalog.save, True
        ),
        "/lean/skills-register": endpoint(
            "readSkillsRegister", values.SkillsRegisterQuery, values.SkillsRegister, "skills", register, True
        ),
        "/lean/skills-record": endpoint(
            "saveSkillsRecord", values.SkillsRecordSave, LeanReceipt, "skills", save_record, True
        ),
    }


def _pair(db, actor, context, change, role):
    request = values.SkillsRegisterQuery(
        expected_context=context, employee_id=change.employee_id, skill_id=change.skill_id
    )
    rows, coverage = skills_register.current(db, actor, request, role, editing=True)
    if not rows or (change.matrix_id and all(r.matrix_id != change.matrix_id for r in rows)):
        raise LeanConflict("lean_missing")
    if len(rows) > 100:
        raise LeanConflict("skills_narrow")
    return rows, coverage[(change.employee_id, change.skill_id)]


def _people(db, actor, body):
    # Check both versions even for an exact retry. Omitting the optional details
    # on an archive or an older client must not bypass current site permissions.
    if not has_skills_evidence(db):
        return
    rows = db.execute(
        "WITH wanted AS (SELECT * FROM unnest(%s::text[], %s::bigint[]) AS w(employee_id,revision)), "
        "versions AS (SELECT DISTINCT ON (p.employee_id) p.employee_id,p.version FROM "
        "companion_service.skills_people p JOIN wanted USING(employee_id) ORDER BY p.employee_id,p.version DESC) "
        "SELECT d.employee_id,d.version,d.details FROM companion_service.skills_profile_details d "
        "JOIN versions v USING(employee_id) JOIN wanted w USING(employee_id) "
        "WHERE d.version IN (v.version,w.revision) AND d.details IS NOT NULL",
        ([p.employee_id for p in body.people], [int(p.expected_version) for p in body.people]),
    )
    scope = skills_catalog.Scope(db, actor)
    previous = {}
    for row in rows:
        old = row["details"]
        if not scope.permits(old.get("site"), old.get("tags", ())):
            raise LeanConflict("lean_missing")
        previous[row["employee_id"], row["version"]] = old.get("site")
    for person in body.people:
        if not person.details:
            continue
        details = person.details
        old_site = previous.get((person.employee_id, int(person.expected_version)))
        if "site" in details.model_fields_set and (details.site or old_site):
            scope.require(details.site, details.tags)
        elif not scope.permits(old_site, details.tags):
            raise LeanConflict("lean_missing")


def authorize(db, actor, body):
    if isinstance(body, SkillsPeopleSave):
        _people(db, actor, body)
    if not isinstance(
        body,
        (values.SkillsLibraryQuery, values.SkillsDefinitionSave, values.SkillsRegisterQuery, values.SkillsRecordSave),
    ):
        return
    if not has_skills_matrix(db) or not skills_catalog_schema.installed(db):
        raise LeanConflict("skills_install")
    if isinstance(body, values.SkillsDefinitionSave):
        skills_catalog.authorize(db, actor, body)
    if isinstance(body, values.SkillsRecordSave):
        # Even on a duplicate command, a changed site or an inaccessible matrix
        # cannot be used to recover an earlier supervisor's receipt.
        role = require_system(db, actor, "skills", supervise=True)
        _pair(db, actor, body.expected_context, body.change, role)


def _plan(db, actor, context, change, role):
    rows, state = _pair(db, actor, context, change, role)
    if state.version != change.expected_version:
        raise LeanConflict("stale_lean")
    if state.target.manual or (state.target.procedure_id and not state.current_revision):
        raise LeanConflict("skills_changed")
    if state.planned_on != state.target.planned_on:
        raise LeanConflict("skills_open_course")
    # Only the appointment belongs to one matrix. An assessment is still shared.
    # As on the matrix screen an observation closes the booking unless renewed.
    booking = change.planned_on
    affected = [r.planned_on for r in rows if not change.matrix_id or r.matrix_id == change.matrix_id]
    if change.clear_plan and not any(affected):
        raise LeanConflict("stale_lean")
    if not change.observation and all(day == booking for day in affected):
        raise LeanConflict("stale_lean")
    shared = state.target.planned_on if change.matrix_id else booking
    if change.matrix_id:
        if not skills_matrix_plans.installed(db):
            raise LeanConflict("skills_install")
        lean_training.validate_booking(
            db,
            state.target.model_copy(update={"planned_on": booking}),
            affected[0].isoformat() if affected[0] else None,
        )
    edited = state.target.model_copy(update={"planned_on": shared})
    command = SaveSkillTarget(
        expected_context=context,
        expected_version=state.version,
        target=edited,
        clear_plan=bool(state.target.planned_on and not shared),
    )
    lean_training.authorize_site(db, actor, command)
    lean_training.validate_target(db, actor, command)
    level, expiry = state.level, state.expires_on
    if data := change.observation:
        level = data.level
        expiry = None if data.clear_expiry else data.expires_on or expiry
        if expiry and expiry < data.assessed_on:
            raise LeanConflict("skills_date")
        command = RecordAssessment(
            expected_context=context,
            employee_id=change.employee_id,
            skill_id=change.skill_id,
            expected_version=state.version,
            upload_id=data.upload_id,
            assessment=Assessment(
                kind="certificate" if data.certificate else "observed",
                certificate=data.certificate,
                original=data.original,
                level=level,
                assessed_on=data.assessed_on,
                expires_on=expiry,
                trainer=data.trainer,
                evidence=data.evidence,
                notes=None if data.clear_notes else data.notes or rows[0].notes,
                activity_details=None if data.clear_activity else data.activity_details or rows[0].activity_details,
                procedure_id=state.target.procedure_id,
                procedure_revision=state.current_revision,
            ),
        )
        lean_training.validate_assessment(db, actor, command)
    data = [
        actor.sid,
        date.today().isoformat(),
        change.model_dump(mode="json"),
        [r.model_dump(mode="json") for r in rows],
    ]
    preview = values.TrainingPreview(
        digest=sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest(),
        level=level,
        expires_on=expiry,
        planned_on=booking,
        matrix_id=change.matrix_id,
    )
    return preview, rows, command, edited


def register(db, actor, query, role):
    if not query.validate_only:
        return skills_register.listing(db, actor, query, role)
    preview, rows, _, _ = _plan(db, actor, query.expected_context, query.validate_only, role)
    return dict(today=date.today(), items=tuple(rows), total=len(rows), next_offset=None, preview=preview)


def save_record(db, actor, body):
    role = require_system(db, actor, "skills", supervise=True)
    preview, _, command, target = _plan(db, actor, body.expected_context, body.change, role)
    if preview.digest != body.preview:
        raise LeanConflict("skills_preview")
    if isinstance(command, RecordAssessment):
        result = lean_training.assess(db, actor, command, followup=target.planned_on)
    else:
        result = lean_training.save_target(db, actor, command, preserve_scoped=False)
    if preview.matrix_id:
        skills_matrix_plans.append(db, target, result[1], matrix_id=preview.matrix_id, planned_on=preview.planned_on)
    return result

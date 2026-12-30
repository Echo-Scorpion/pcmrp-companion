"""Read models for training. The personal scope always comes from the authenticated account."""

from datetime import date

from psycopg.types.json import Jsonb

from . import skills_certificates, skills_course_policy, skills_manuals, sop_link_pause
from .history_names import history_names
from .lean_instructions import approved_versions
from .lean_skills import Assessment, SkillsQuery, SkillTarget, TrainingEvent
from .lean_training import _active_names, _latest, _skill_name, coverage
from .lean_values import LeanConflict, scan_grid, stored
from .skills_coverage import goals
from .skills_people import personal_id, roster
from .skills_replacement import impact
from .skills_values import (
    SkillsAssignment,
    SkillsAudit,
    SkillsCourse,
    SkillsEvent,
    SkillsEvidence,
    SkillsProgress,
    SkillsSlip,
)
from .sop_access import approval_policy, blocked_ids, missing_permissions
from .sop_sites import hidden_for
from .systems import employee_systems, require_system

# Assignments pin both the course edition and the training roster at the time of issue.
# Access and archive checks always use the current person and grants.
_CURRENT = """
    FROM companion_service.skills_assignments a
    JOIN companion_service.skills_courses c ON c.course_id=a.course_id AND c.version=a.revision
    JOIN companion_service.skills_people assigned
      ON assigned.employee_id=a.employee_id AND assigned.version=a.employee_version
    JOIN LATERAL (SELECT archived,account_sid FROM companion_service.skills_people
                  WHERE employee_id=a.employee_id ORDER BY version DESC LIMIT 1) p ON true
    JOIN LATERAL (SELECT progress,version,recorded_at FROM companion_service.skills_events
                  WHERE code=a.code ORDER BY version DESC LIMIT 1) e ON true
"""
_COLUMNS = """
    SELECT a.*, c.course->>'title' AS title, assigned.employee,assigned.station,assigned.shift,assigned.account_sid AS assigned_sid,
           p.account_sid,p.archived,e.version,e.progress,e.recorded_at
"""


def assignment_rows(db, *, query=None, employees=None, codes=None, hidden=(), slips=False, documents=True):
    clauses = ["true"]
    args = []
    if not documents:
        clauses.append(
            "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.course->'sections') section, "
            "jsonb_array_elements(section->'items') item WHERE item ? 'manual')"
        )
    if hidden:
        clauses.append(
            "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.course->'sections') section, "
            "jsonb_array_elements(section->'items') item WHERE item->>'procedure_id'=ANY(%s::text[]))"
        )
        args.append(list(hidden))
    if employees is not None:
        clauses.append("a.employee_id=ANY(%s::text[])")
        args.append(list(employees))
    if codes is not None:
        clauses.append("a.code=ANY(%s::text[])")
        args.append(list(codes))
    if query:
        for field, column in (
            ("employee_id", "a.employee_id"),
            ("course_id", "a.course_id"),
            ("station", "assigned.station"),
            ("shift", "assigned.shift"),
        ):
            value = getattr(query, field, None)
            if value:
                clauses.append(column + "=%s")
                args.append(value)
        if query.skill_id:
            clauses.append("a.target_versions ? %s")
            args.append(query.skill_id)
        if query.procedure_id:
            clauses.append("c.course->'sections' @> %s")
            args.append(Jsonb([{"items": [{"procedure_id": query.procedure_id}]}]))
    rows = db.execute(
        _COLUMNS
        + (",c.course " if slips else "")
        + _CURRENT
        + " WHERE "
        + " AND ".join(clauses)
        + " ORDER BY a.assigned_at DESC,a.code LIMIT 5001",
        args,
    ).fetchall()
    if len(rows) > 5000:
        raise LeanConflict("skills_narrow")
    return rows


def summary(row, *, notice=False):
    progress = stored(SkillsProgress, row["progress"])
    return SkillsAssignment(
        station_pass=progress.station_pass,
        failure_notice=notice,
        code=row["code"],
        version=str(row["version"]),
        course_id=row["course_id"],
        revision=str(row["revision"]),
        title=row["title"],
        employee_id=row["employee_id"],
        employee=row["employee"],
        station=row["station"],
        shift=row["shift"],
        due_on=progress.due_on,
        planned_on=progress.planned_on,
        assigned_at=row["assigned_at"].isoformat(),
        updated_at=row["recorded_at"].isoformat(),
        done=sum(item.state == "done" for item in progress.results),
        waiting=sum(item.state == "waiting" for item in progress.results),
        locked=sum(item.state == "locked" for item in progress.results),
        total=len(progress.results),
        cancelled=progress.cancelled,
        archived=row["archived"],
        skill_ids=tuple(item.skill_id for item in progress.results),
    )


def current(db, actor, code, *, review):
    where = " WHERE a.code=%s"
    args = [code]
    if not review:
        where += " AND p.account_sid=%s AND NOT p.archived"
        args.append(actor.sid)
    row = db.execute(_COLUMNS + ",c.course " + _CURRENT + where, args).fetchone()
    if not row:
        raise LeanConflict("lean_missing")
    course = stored(SkillsCourse, row["course"])
    if skills_manuals.attached(course):
        skills_manuals.require(db, actor)
    if any(item.procedure_id for item in course.items) and {item.procedure_id for item in course.items}.intersection(
        hidden_for(db, actor)
    ):
        raise LeanConflict("lean_missing")
    return row, course, stored(SkillsProgress, row["progress"])


def append_event(db, actor, code, version, progress, action, skill_id=None, evidence=None):
    db.execute(
        "INSERT INTO companion_service.skills_events "
        "(code,version,action,skill_id,progress,evidence,actor_sid) VALUES (%s,%s,%s,%s,%s,%s,%s)",
        (
            code,
            version,
            action,
            skill_id,
            Jsonb(progress.model_dump(mode="json")),
            Jsonb((evidence or SkillsEvidence()).model_dump(mode="json")),
            actor.sid,
        ),
    )


def queue(db, actor, query, role):
    hidden = hidden_for(db, actor)
    documents = skills_manuals.enabled(db, actor, role)
    rows = assignment_rows(db, query=query, hidden=hidden, documents=documents)
    notices = skills_course_policy.notifications(db, actor, rows)
    result = {
        "today": date.today(),
        "assignments": tuple(summary(row, notice=row["code"] in notices) for row in rows),
    }
    if getattr(query, "impact_revision", None):
        latest = db.execute(
            "SELECT course,version FROM companion_service.skills_courses WHERE course_id=%s ORDER BY version DESC LIMIT 1",
            (query.course_id,),
        ).fetchone()
        if not latest or latest["version"] != int(query.impact_revision):
            raise LeanConflict("stale_lean")
        if not documents and skills_manuals.contains_manual(latest["course"]):
            raise LeanConflict("lean_missing")
        if hidden and any(item.procedure_id in hidden for item in stored(SkillsCourse, latest["course"]).items):
            raise LeanConflict("lean_missing")
        people = {person.employee_id: person for person in roster(db, actor, query, role)["people"]}
        result["impact"] = impact(
            db, actor, rows, stored(SkillsCourse, latest["course"]), query.impact_revision, people
        )
    return result


def slips(db, actor, query, role):
    sites = bool(approval_policy(db).sites)
    rows = {
        row["code"]: row
        for row in assignment_rows(
            db,
            codes=query.codes,
            hidden=hidden_for(db, actor) if sites else (),
            slips=True,
            documents=skills_manuals.enabled(db, actor, role),
        )
    }
    if any(code not in rows or rows[code]["archived"] or rows[code]["progress"]["cancelled"] for code in query.codes):
        raise LeanConflict("lean_missing")
    managed = [r for r in rows.values() if skills_manuals.contains_manual(r["course"])]
    if any(not r["account_sid"] or r["account_sid"] != r["assigned_sid"] for r in managed) or skills_manuals.denied(
        db, {r["account_sid"] for r in managed}
    ):
        raise LeanConflict("lean_missing")
    if sites:
        keys = {
            code: {item.procedure_id for item in stored(SkillsCourse, r["course"]).items if item.procedure_id}
            for code, r in rows.items()
        }
        denied = missing_permissions(
            db, set().union(*keys.values()), {r["account_sid"] for r in rows.values() if r["account_sid"]}
        )
        for code, row in rows.items():
            if keys[code] and (
                not row["account_sid"]
                or row["account_sid"] != row["assigned_sid"]
                or row["progress"].get("station_pass")
                or keys[code].intersection(denied.get(row["account_sid"], ()))
            ):
                raise LeanConflict("lean_missing")
    return {
        "slips": tuple(SkillsSlip(assignment=summary(rows[code]), qr=scan_grid("TR/" + code)) for code in query.codes)
    }


def _targets(db, actor, role, employee_id, query, *, include_archived=False, employee_ids=None, skill_ids=None):
    rows = []
    for archived in (False, True) if include_archived else (False,):
        page = SkillsQuery(
            expected_context=query.expected_context,
            shift=getattr(query, "shift", None),
            station=getattr(query, "station", None),
            archived=archived,
        )
        while True:
            data = coverage(
                db,
                actor,
                page,
                role,
                employee_id=employee_id,
                employee_ids=employee_ids,
                skill_ids=skill_ids,
                skill_id=getattr(query, "skill_id", None),
                procedure_id=getattr(query, "procedure_id", None),
            )
            rows.extend(data["items"])
            if len(rows) > 3000:
                raise LeanConflict("skills_narrow")
            if data["next_offset"] is None:
                break
            page = page.model_copy(update={"offset": data["next_offset"]})
    return tuple(rows)


def mine(db, actor, query, role):
    employee_id = personal_id(db, actor)
    if employee_id is None:
        return {"today": date.today(), "linked": False, "assignments": (), "targets": ()}
    return {
        "today": date.today(),
        "linked": True,
        "assignments": tuple(
            summary(row)
            for row in assignment_rows(
                db,
                employees=[employee_id],
                hidden=hidden_for(db, actor),
                documents=skills_manuals.enabled(db, actor, role),
            )
        ),
        "targets": _targets(db, actor, role, employee_id, query),
    }


def _history(db, query, hidden=(), *, documents=True):
    clauses = ["true"]
    args = []
    if not documents:
        clauses.append("NOT (target ? 'manual')")
    if hidden:
        clauses.append("NOT coalesce(target->>'procedure_id','')=ANY(%s::text[])")
        args.append(list(hidden))
    for field in ("employee_id", "skill_id", "station", "shift", "procedure_id"):
        value = getattr(query, field)
        if value:
            clauses.append(f"target->>'{field}'=%s")
            args.append(value)
    rows = db.execute(
        "SELECT target,version,assessment - 'original' - 'signatures' AS evidence,actor_sid,recorded_at,"
        "assessment->>'signatures' IS NOT NULL AS has_signatures "
        "FROM companion_service.lean_training WHERE "
        + " AND ".join(clauses)
        + " ORDER BY recorded_at DESC,employee_id,skill_id,version DESC LIMIT 5001",
        args,
    ).fetchall()
    if len(rows) > 5000:
        raise LeanConflict("skills_narrow")
    names = history_names(db, (row["actor_sid"] for row in rows))

    def key(row):
        return row["target"]["employee_id"], row["target"]["skill_id"], row["version"]

    addenda = skills_certificates.additions(
        db, [key(row) for row in rows if row["evidence"] and not row["evidence"].get("certificate")]
    )
    return tuple(
        TrainingEvent(
            version=str(row["version"]),
            certificate_addendum=addenda.get(key(row)),
            target=stored(SkillTarget, row["target"]),
            assessment=stored(Assessment, row["evidence"]) if row["evidence"] else None,
            has_signatures=row["has_signatures"],
            recorded_by=row["actor_sid"],
            recorded_by_name=names.get(row["actor_sid"]),
            recorded_at=row["recorded_at"].isoformat(),
        )
        for row in rows
    )


def _activity(db, assignments, query):
    if not assignments:
        return ()
    # Keep signatures and photos on the service. The workbook records that an original exists.
    params = [[a.code for a in assignments]]
    where = ""
    if query.skill_id:
        where = " AND (e.skill_id IS NULL OR e.skill_id=%s)"
        params.append(query.skill_id)
    if query.procedure_id:
        where += (
            " AND (e.skill_id IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(c.course->'sections') s,"
            "jsonb_array_elements(s->'items') i WHERE i->>'skill_id'=e.skill_id AND i->>'procedure_id'=%s))"
        )
        params.append(query.procedure_id)
    rows = db.execute(
        "SELECT a.employee_id,e.code,e.version,e.action,e.skill_id,e.actor_sid,e.recorded_at,"
        "e.evidence->'signature'->>'name' AS signed_name,"
        "coalesce(jsonb_array_length(e.evidence->'signature'->'ink'),0)>0 AS has_ink,"
        "e.evidence->>'photo' IS NOT NULL AS has_photo,e.evidence->>'note' AS note,"
        "(e.evidence->>'score')::int AS score,jsonb_array_length(e.evidence->'answers') AS questions,"
        "(e.evidence->>'planned_on')::date AS planned_on,(e.evidence->>'due_on')::date AS due_on "
        "FROM companion_service.skills_events e JOIN companion_service.skills_assignments a ON a.code=e.code "
        "JOIN companion_service.skills_courses c ON c.course_id=a.course_id AND c.version=a.revision "
        "WHERE a.code=ANY(%s::text[])" + where + " ORDER BY e.recorded_at DESC,e.code,e.version DESC LIMIT 5001",
        params,
    ).fetchall()
    if len(rows) > 5000:
        raise LeanConflict("skills_narrow")
    names = history_names(db, (row["actor_sid"] for row in rows))
    events = []
    for row in rows:
        sid = row.pop("actor_sid")
        events.append(
            SkillsAudit(
                **(row | {"version": str(row["version"]), "recorded_at": row["recorded_at"].isoformat()}),
                recorded_by_name=names.get(sid),
                recorded_by=sid,
            )
        )
    return tuple(events)


def report(db, actor, query, role):
    # One repeatable-read service transaction for all sheets. Large selections never silently truncate.
    assignments = queue(db, actor, query, role)
    return {
        **assignments,
        "activity": _activity(db, assignments["assignments"], query),
        "goals": goals(db, query),
        "targets": _targets(db, actor, role, query.employee_id, query, include_archived=True),
        "history": _history(db, query, hidden_for(db, actor), documents=skills_manuals.enabled(db, actor, role)),
    }


def missing_learner_access(db, sid, keys, *, station_pass):
    if station_pass:
        # The terminal must never confer its own privileged reading groups on a visitor.
        locked = keys.intersection(blocked_ids(db, None, False))
        if sid is None:
            return locked
    else:
        locked = set()
    return locked.union(missing_permissions(db, keys, {sid}).get(sid, set()))


def blocked_items(db, actor, role, row, course, progress):
    pending = {
        r.skill_id: r.target_version or row["target_versions"][r.skill_id]
        for r in progress.results
        if r.state != "done"
    }
    items = [item for item in course.items if item.skill_id in pending]
    manuals = {item.manual for item in items if item.manual}
    available = skills_manuals.current(db, manuals)
    denied = bool(
        manuals
        and (
            progress.station_pass
            or not row["account_sid"]
            or row["account_sid"] != row["assigned_sid"]
            or skills_manuals.denied(db, {row["account_sid"]})
        )
    )
    keys = {i.procedure_id for i in items if i.procedure_id}
    versions = {}
    unavailable = set()
    if keys:
        access = employee_systems(db, actor, role)
        if "procedures" in access.enabled:
            keys.difference_update(blocked_ids(db, actor.sid, "procedures" in access.supervised))
            versions = approved_versions(db, keys) if keys else {}
            sid = row["account_sid"]
            if sid != actor.sid or progress.station_pass:
                unavailable = missing_learner_access(db, sid, keys, station_pass=progress.station_pass)
    paused = sop_link_pause.paused(
        db,
        [
            (i.procedure_id, i.procedure_revision)
            for i in items
            if i.procedure_id in versions and i.procedure_id not in unavailable
        ],
    )
    names = _active_names(db, pending)
    blocked = {}
    for item in items:
        key = item.skill_id
        target = _latest(db, row["employee_id"], key)
        if (
            not target
            or target["version"] != pending[key]
            or target["target"]["archived"]
            or names.get(key) != {_skill_name(item.skill)}
        ):
            blocked[key] = "The target or assessment changed. Ask your supervisor to check it and reassign the course."
        elif item.manual and (item.manual not in available or denied):
            blocked[key] = "Check the approved document revision and the learner’s Documents access."
        elif item.procedure_id:
            approved = versions.get(item.procedure_id)
            if not approved:
                blocked[key] = "Check Procedures access and the approved instruction with your supervisor."
            elif item.procedure_id in unavailable:
                blocked[key] = "Check the learner’s reading access to this procedure before approving the result."
            elif (item.procedure_id, item.procedure_revision) in paused:
                blocked[key] = (
                    "A linked instruction changed. Ask your supervisor to review this procedure before continuing."
                )
            elif approved.reverify_since and int(approved.reverify_since) > int(item.procedure_revision):
                blocked[key] = "A new procedure requires training. Ask your supervisor for the updated course."
    return blocked


def _events(db, row, query, course, progress):
    # Failed attempts always remain in the append-only trainer audit. The course controls
    # whether they are also shown in the trainee's history.
    where = "" if query.review or course.show_failures else " AND action<>'fail'"
    fields = "*" if query.review else "version,action,skill_id,recorded_at,evidence - 'photo' - 'signature' AS evidence"
    records = db.execute(
        f"SELECT {fields} FROM companion_service.skills_events WHERE code=%s"
        + where
        + " ORDER BY version DESC LIMIT 21 OFFSET %s",
        (row["code"], query.offset),
    ).fetchall()
    earlier = ()
    if query.review and not query.offset:
        # A busy course can have more than one page of history. The supervisor must see
        # the actual submission for every pending decision before they can sign.
        needed = {r.skill_id for r in progress.results if r.state in {"waiting", "locked"}}
        needed.difference_update(r["skill_id"] for r in records[:20] if r["action"] in {"pass", "fail"})
        if needed:
            earlier = db.execute(
                "SELECT DISTINCT ON (skill_id) version,action,skill_id,recorded_at,actor_sid,evidence "
                "FROM companion_service.skills_events WHERE code=%s AND skill_id=ANY(%s::text[]) "
                "AND action IN ('pass','fail') ORDER BY skill_id,version DESC",
                (row["code"], list(needed)),
            ).fetchall()
    events = _event_rows(db, records[:20], review=query.review)
    return events, query.offset + 20 if len(records) > 20 else None, _event_rows(db, earlier, review=True)


def _event_rows(db, records, *, review):
    if not records:
        return ()
    names = history_names(db, (r["actor_sid"] for r in records)) if review else {}
    events = []
    for record in records:
        evidence = stored(SkillsEvidence, record["evidence"])
        events.append(
            SkillsEvent(
                **evidence.model_dump(),
                version=str(record["version"]),
                action=record["action"],
                skill_id=record["skill_id"],
                recorded_at=record["recorded_at"].isoformat(),
                recorded_by=record.get("actor_sid"),
                recorded_by_name=names.get(record.get("actor_sid")),
            )
        )
    return tuple(events)


def learner_course(course):
    return stored(
        SkillsCourse,
        course.model_dump(
            mode="json",
            exclude={
                "manager_name": True,
                "sections": {"__all__": {"items": {"__all__": {"questions": {"__all__": {"correct"}}}}}},
            },
        ),
    )


def learner_results(course, progress):
    """Keep the remaining tries and trainer feedback, even when a failed grade is private."""
    if course.show_failures:
        return progress.results
    questions = {item.skill_id: len(item.questions) for item in course.items}
    # A passed quiz may return to open for another trainer check. Its score is still visible.
    return tuple(
        result.model_copy(update={"score": None})
        if result.score is not None and result.score != questions.get(result.skill_id)
        else result
        for result in progress.results
    )


def detail(db, actor, query, role):
    if query.review:
        require_system(db, actor, "skills", supervise=True)
    row, course, progress = current(db, actor, query.code, review=query.review)
    blocked = blocked_items(db, actor, role, row, course, progress)
    events, next_offset, earlier = _events(db, row, query, course, progress)
    if not query.review:
        course = learner_course(course)
    return {
        "today": date.today(),
        "assignment": summary(row),
        "course": course,
        "results": progress.results if query.review else learner_results(course, progress),
        "events": events,
        "earlier_submissions": earlier,
        "next_offset": next_offset,
        "qr": scan_grid("TR/" + query.code),
        "blocked": blocked,
        "own": row["assigned_sid"] == actor.sid,
    }

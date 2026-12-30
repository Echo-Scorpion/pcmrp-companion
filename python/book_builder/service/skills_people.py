"""Sign-in links are explicit. Never infer an employee from a name or a printed code."""

from datetime import UTC

from psycopg.types.json import Jsonb

from . import skills_catalog
from .company_catalog import require_tags
from .lean_values import LeanConflict, stored
from .skills_evidence_schema import has_skills_evidence
from .skills_evidence_values import SkillsEmployeeDetails
from .skills_values import SkillsAccount, SkillsProfile

_LATEST_PEOPLE = (
    "SELECT DISTINCT ON (employee_id) employee_id,version,employee,station,shift,account_sid,archived "
    "FROM companion_service.skills_people ORDER BY employee_id,version DESC"
)


def _accounts(db):
    rows = db.execute(
        "WITH rules AS (SELECT mode,members FROM companion_service.system_changes WHERE system_id='skills' "
        "ORDER BY revision DESC LIMIT 1) "
        "SELECT p.sid,coalesce(nullif(c.display_name,''),nullif(p.account_name,''),p.sid) AS name "
        "FROM companion_service.principals p LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid "
        "CROSS JOIN rules WHERE p.enabled AND rules.mode<>'off' "
        "AND (p.role='Administrator' OR rules.mode='everyone' OR p.sid=ANY(rules.members)) ORDER BY name,p.sid"
    )
    return {row["sid"]: SkillsAccount(**row) for row in rows}


def _latest(db, employee):
    return db.execute(
        "SELECT * FROM companion_service.skills_people WHERE employee_id=%s ORDER BY version DESC LIMIT 1",
        (employee,),
    ).fetchone()


def is_archived(db, employee):
    row = _latest(db, employee)
    return bool(row and row["archived"])


def personal_id(db, actor):
    # Read the current link only. A disconnected or archived account has no personal reads.
    row = db.execute(
        "SELECT employee_id FROM (" + _LATEST_PEOPLE + ") p WHERE p.account_sid=%s AND NOT p.archived",
        (actor.sid,),
    ).fetchone()
    return row["employee_id"] if row else None


def roster(db, actor, query, role):
    accounts = _accounts(db)
    profiles = {}
    rows = _LATEST_PEOPLE
    scope = None
    hidden = set()
    dates = getattr(query, "include_dates", False)
    if dates:
        rows = (
            "SELECT latest.*, original.recorded_at AS created_at, updated.recorded_at AS updated_at "
            "FROM (" + rows + ") latest "
            "JOIN companion_service.skills_people original ON original.employee_id=latest.employee_id "
            "AND original.version=1 JOIN companion_service.skills_people updated ON "
            "(updated.employee_id,updated.version)=(latest.employee_id,latest.version)"
        )
    extended = has_skills_evidence(db)
    if extended:
        rows = (
            "SELECT p.*,d.details,d.photo_version IS NOT NULL AS has_photo FROM (" + rows + ") p "
            "LEFT JOIN companion_service.skills_profile_details d USING(employee_id,version) ORDER BY p.employee_id"
        )
    for row in db.execute(rows):
        if dates:
            for key in ("created_at", "updated_at"):
                row[key] = row[key].astimezone(UTC).isoformat()
        if row.get("details"):
            row["details"] = stored(SkillsEmployeeDetails, row["details"])
            details = row["details"]
            if details.site or details.tags:
                scope = scope or skills_catalog.Scope(db, actor)
                if not scope.permits(details.site, details.tags):
                    hidden.add(row["employee_id"])
                    continue
        profiles[row["employee_id"]] = SkillsProfile(
            **(row | {"version": str(row["version"])}), active_access=row["account_sid"] in accounts
        )
    # Existing matrix-only associates are suggested for a supervisor to review and link explicitly.
    for row in db.execute(
        "SELECT DISTINCT ON (employee_id) employee_id,target FROM companion_service.lean_training "
        "ORDER BY employee_id,recorded_at DESC,skill_id,version DESC"
    ):
        target = row["target"]
        if row["employee_id"] not in profiles and row["employee_id"] not in hidden:
            profiles[row["employee_id"]] = SkillsProfile(
                employee_id=row["employee_id"],
                employee=target["employee"],
                station=target["station"],
                shift=target["shift"],
                version="0",
                active_access=False,
            )
    return {"people": tuple(profiles.values()), "accounts": tuple(accounts.values())}


def _profile(db, person):
    # A roster edit or archive from an older client never erases a portrait or extra fields.
    old = db.execute(
        "SELECT details,photo_version FROM companion_service.skills_profile_details WHERE employee_id=%s AND version=%s",
        (person.employee_id, int(person.expected_version)),
    ).fetchone()
    version = int(person.expected_version) + 1
    previous = old or {}
    details = person.details.model_dump(mode="json") if person.details else previous.get("details")
    if person.details:
        require_tags(db, person.details.tags, (previous.get("details") or {}).get("tags", ()))
    if details and person.details and "site" not in person.details.model_fields_set:
        site = (previous.get("details") or {}).get("site")
        if site:
            details["site"] = site
    original = None if person.remove_photo else previous.get("photo_version")
    if person.photo:
        original = version
    if details or original:
        db.execute(
            "INSERT INTO companion_service.skills_profile_details (employee_id,version,details,photo_version,photo) "
            "VALUES (%s,%s,%s,%s,%s)",
            (
                person.employee_id,
                version,
                Jsonb(details) if details else None,
                original,
                Jsonb(person.photo.model_dump(mode="json")) if person.photo else None,
            ),
        )


def save_people(db, actor, command):
    accounts = _accounts(db)
    extended = has_skills_evidence(db)
    for person in command.people:
        if not extended and (person.details or person.photo or person.remove_photo):
            raise LeanConflict("skills_install")
        previous = _latest(db, person.employee_id)
        if (previous["version"] if previous else 0) != int(person.expected_version):
            raise LeanConflict("stale_lean")
        sid = person.account_sid
        if sid is not None:
            # A supervisor may disconnect and restore the same link. A reused ID must never give
            # a different sign-in access to this person's original evidence or unfinished work.
            if (not previous or previous["account_sid"] != sid) and sid not in accounts:
                raise LeanConflict("skills_account")
            if db.execute(
                "SELECT 1 FROM companion_service.skills_people WHERE "
                "(employee_id=%s AND account_sid<>%s) OR (account_sid=%s AND employee_id<>%s) LIMIT 1",
                (person.employee_id, sid, sid, person.employee_id),
            ).fetchone():
                raise LeanConflict("skills_link")
        db.execute(
            "INSERT INTO companion_service.skills_people "
            "(employee_id,version,employee,station,shift,account_sid,archived,actor_sid) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                person.employee_id,
                int(person.expected_version) + 1,
                person.employee,
                person.station,
                person.shift,
                sid,
                person.archived,
                actor.sid,
            ),
        )
        if extended:
            _profile(db, person)
    return "saved", int(command.people[0].expected_version) + 1, f"{len(command.people)} training record(s)"

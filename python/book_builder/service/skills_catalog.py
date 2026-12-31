"""Independent, versioned training subjects. Naming an item never issues a target or evidence."""

from datetime import UTC, date

from psycopg.types.json import Jsonb

from .company_catalog import require_tags
from .lean_values import LeanConflict, stored
from .skills_catalog_schema import installed
from .skills_registry_values import SkillsDefinition, SkillsDefinitionView
from .sop_access import approval_policy
from .sop_scope import normalized
from .sop_sites import Sites, administrators

_LATEST = """
SELECT DISTINCT ON (skill_id) skill_id,revision,definition,recorded_at,
       min(recorded_at) OVER (PARTITION BY skill_id) AS created
FROM companion_service.skills_definitions ORDER BY skill_id,revision DESC
"""

# An active course, assignment or matrix is a separate review. Never rename it
# while editing the catalogue, or allow a second ID to take its label.
_RESERVED = """
WITH targets AS (
  SELECT DISTINCT ON (employee_id,skill_id) target FROM companion_service.lean_training
  ORDER BY employee_id,skill_id,version DESC
), courses AS (
  SELECT DISTINCT ON (course_id) course FROM companion_service.skills_courses ORDER BY course_id,version DESC
), matrices AS (
  SELECT DISTINCT ON (matrix_id) definition FROM companion_service.skills_matrices ORDER BY matrix_id,version DESC
)
SELECT target->>'skill_id' AS key, target->>'skill' AS name FROM targets WHERE target->>'archived'='false'
UNION
SELECT i->>'skill_id',i->>'skill' FROM courses
CROSS JOIN LATERAL jsonb_array_elements(course->'sections') s
CROSS JOIN LATERAL jsonb_array_elements(s->'items') i WHERE course->>'archived'='false'
UNION
SELECT i->>'skill_id',i->>'skill' FROM matrices
CROSS JOIN LATERAL jsonb_array_elements(definition->'skills') i WHERE definition->>'archived'='false'
"""


def fold(value):
    return " ".join(value.split()).casefold()


def _word(needle, word):
    """One keyboard error at a word prefix. Never guess identifiers or numbers."""
    if needle in word:
        return True
    if len(needle) < 4 or not needle.isalpha() or not word.isalpha() or len(word) + 1 < len(needle):
        return False
    i = 0
    while i < min(len(needle), len(word)) and needle[i] == word[i]:
        i += 1
    # An omitted character, an extra character, a substitution or a transposition.
    return (
        word[i:].startswith(needle[i + 1 :])
        or word[i + 1 :].startswith(needle[i:])
        or (i < len(word) and word[i + 1 :].startswith(needle[i + 1 :]))
        or word[i:].startswith(needle[i : i + 2][::-1] + needle[i + 2 :])
    )


def similar(text, query):
    words = fold(text).split()
    return all(any(_word(token, word) for word in words) for token in fold(query).split())


class Scope:
    """Apply current company boundaries to new, explicitly classified Skills entries."""

    def __init__(self, db, actor):
        policy = approval_policy(db)
        admins = administrators(db)
        self.admin = actor.sid in admins
        self.sites = {normalized(site.name): site.name for site in policy.sites}
        sites = Sites(policy, admins, ())
        self.allowed = sites.allowed(actor.sid, True) | sites.allowed(actor.sid, False)
        self.blocked = {
            (normalized(group.site) if group.site else "", normalized(tag))
            for group in policy.groups
            if actor.sid not in group.members and not self.admin
            for tag in group.tags
        }

    def permits(self, site, tags):
        key = normalized(site or "ALL")
        if key != "all" and key not in self.allowed:
            return False
        return not any(("", normalized(t)) in self.blocked or (key, normalized(t)) in self.blocked for t in tags)

    def require(self, site, tags):
        key = normalized(site or "ALL")
        if (self.sites and key == "all" and not self.admin) or not self.permits(site, tags):
            raise LeanConflict("lean_missing")
        return "ALL" if key == "all" else self.sites[key]


def definitions(db, actor):
    """Return readable rows plus the IDs that must stay out of combined reports."""
    if not installed(db):
        return {}, set()
    scope = Scope(db, actor)
    visible, hidden = {}, set()
    for row in db.execute(_LATEST):
        value = row["definition"]
        if not scope.permits(value["site"], value["tags"]):
            hidden.add(row["skill_id"])
            continue
        visible[row["skill_id"]] = stored(
            SkillsDefinitionView,
            value
            | {
                "revision": str(row["revision"]),
                "created_at": row["created"].astimezone(UTC).isoformat(),
                "updated_at": row["recorded_at"].astimezone(UTC).isoformat(),
            },
        )
    return visible, hidden


def authorize(db, actor, command):
    scope = Scope(db, actor)
    scope.require(command.site, command.tags or ())
    row = db.execute(
        "SELECT definition FROM companion_service.skills_definitions WHERE skill_id=%s ORDER BY revision DESC LIMIT 1",
        (command.skill_id,),
    ).fetchone()
    if row and not scope.permits(row["definition"]["site"], row["definition"]["tags"]):
        raise LeanConflict("lean_missing")


def require_subjects(db, actor, items):
    if not items or not installed(db):
        return
    requested = {item.skill_id: item for item in items}
    rows = db.execute(
        "SELECT DISTINCT ON (skill_id) definition FROM companion_service.skills_definitions "
        "WHERE skill_id=ANY(%s::text[]) ORDER BY skill_id,revision DESC",
        (list(requested),),
    ).fetchall()
    if not rows:
        return
    scope = Scope(db, actor)
    for row in rows:
        definition = row["definition"]
        if not scope.permits(definition["site"], definition["tags"]):
            raise LeanConflict("lean_missing")
        if fold(definition["skill"]) != fold(requested[definition["skill_id"]].skill):
            raise LeanConflict("lean_skill_identity")


def save(db, actor, command):
    available, _ = definitions(db, actor)
    current = available.get(command.skill_id)
    if (current.revision if current else "0") != command.expected_version:
        raise LeanConflict("stale_lean")
    tags = command.tags if command.tags is not None else current.tags if current else ()
    require_tags(db, tags, current.tags if current else ())
    definition = SkillsDefinition(
        skill_id=command.skill_id,
        skill=command.skill,
        site=Scope(db, actor).require(command.site, tags),
        tags=tags,
    )
    if current and definition == SkillsDefinition(**current.model_dump(include={"skill_id", "skill", "site", "tags"})):
        raise LeanConflict("stale_lean")
    name = fold(command.skill)
    for row in db.execute(_LATEST):
        if row["skill_id"] != command.skill_id and fold(row["definition"]["skill"]) == name:
            raise LeanConflict("lean_skill_identity")
    for row in db.execute(_RESERVED):
        if row["key"] == command.skill_id:
            if not current or name != fold(row["name"]):
                raise LeanConflict("lean_skill_identity")
        elif name == fold(row["name"]):
            raise LeanConflict("lean_skill_identity")
    revision = int(command.expected_version) + 1
    db.execute(
        "INSERT INTO companion_service.skills_definitions (skill_id,revision,definition,actor_sid) VALUES (%s,%s,%s,%s)",
        (definition.skill_id, revision, Jsonb(definition.model_dump(mode="json")), actor.sid),
    )
    return "saved", revision, definition.skill_id


def within(value, start, end):
    if not start and not end:
        return True
    return value is not None and (not start or start <= value) and (not end or value <= end)


def page(items, offset, limit):
    return {
        "items": tuple(items[offset : offset + limit]),
        "total": len(items),
        "next_offset": offset + limit if offset + limit < len(items) else None,
    }


def library(db, actor, query, role):
    entries, _ = definitions(db, actor)
    matches = []
    approximate = set()
    for item in entries.values():
        if (
            (query.skill_id and query.skill_id != item.skill_id)
            or (query.tag and fold(query.tag) not in {fold(t) for t in item.tags})
            or (query.site and fold(query.site) != fold(item.site))
            or not within(date.fromisoformat(item.created_at[:10]), query.created_from, query.created_to)
            or not within(date.fromisoformat(item.updated_at[:10]), query.updated_from, query.updated_to)
        ):
            continue
        if query.search and fold(query.search) not in fold(item.skill + " " + item.skill_id):
            if not similar(item.skill, query.search):
                continue
            approximate.add(item.skill_id)
        matches.append(item)
    field = {"id": "skill_id", "skill": "skill", "created": "created_at", "updated": "updated_at"}[query.sort]
    matches.sort(key=lambda row: (fold(getattr(row, field)), row.skill_id), reverse=query.descending)
    if approximate:
        matches.sort(key=lambda row: row.skill_id in approximate)
    return page(matches, query.offset, query.limit)

"""Owner-installed independent Skills definitions. Existing assignments stay append-only."""

from hashlib import sha256

from psycopg import sql

from . import skills_matrix_plans
from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.skills_definition_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.skills_definitions (
    skill_id text NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition)='object' AND definition->>'skill_id'=skill_id),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (skill_id,revision)
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()


def installed(db):
    row = db.execute(
        "SELECT to_regclass('companion_service.skills_definition_schema') AS receipt,"
        "to_regclass('companion_service.skills_definitions') AS items"
    ).fetchone()
    receipt, items = row.values() if isinstance(row, dict) else row
    if bool(receipt) != bool(items):
        raise EnrollmentMismatch("Incomplete training item storage")
    return bool(receipt)


def _verified(db):
    if not db.execute(
        "SELECT 1 FROM companion_service.skills_definition_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Different training item schema")


def install_catalog(db, role):
    if installed(db):
        _verified(db)
        return skills_matrix_plans.install(db, role)
    db.execute(_SCHEMA)
    db.execute("INSERT INTO companion_service.skills_definition_schema VALUES (true,%s)", (_DIGEST,))
    runtime = sql.Identifier(role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.skills_definition_schema TO {}").format(runtime))
    db.execute(sql.SQL("GRANT SELECT, INSERT ON companion_service.skills_definitions TO {}").format(runtime))
    skills_matrix_plans.install(db, role)
    return True


def verify_catalog(db):
    skills_matrix_plans.verify(db)
    if not installed(db):
        return
    _verified(db)
    for name in ("skills_definition_schema", "skills_definitions"):
        writable = name == "skills_definitions"
        if not db.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS r) t WHERE has_table_privilege(r,'SELECT') "
            "AND has_table_privilege(r,'INSERT')=%s AND has_any_column_privilege(r,'INSERT')=%s "
            "AND NOT has_any_column_privilege(r,'UPDATE') AND NOT has_table_privilege(r,'DELETE') "
            "AND NOT has_table_privilege(r,'TRUNCATE')",
            ("companion_service." + name, writable, writable),
        ).fetchone():
            raise EnrollmentMismatch("Unexpected training item privileges")

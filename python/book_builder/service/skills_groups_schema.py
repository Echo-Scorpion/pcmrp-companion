"""Append-only named groups and links to existing training records."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_GROUPS_SQL = """
CREATE TABLE companion_service.skills_groups_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_groups (
    group_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    name text NOT NULL,
    members text[] NOT NULL CHECK (cardinality(members) BETWEEN 1 AND 100),
    archived boolean NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (group_id,version)
);
CREATE TABLE companion_service.skills_sessions (
    session_id text PRIMARY KEY,
    group_id text NOT NULL,
    group_version bigint NOT NULL,
    planned_on date NOT NULL,
    skill_id text,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (group_id,group_version) REFERENCES companion_service.skills_groups(group_id,version)
);
CREATE INDEX skills_group_dates ON companion_service.skills_sessions(group_id,recorded_at DESC,session_id);
CREATE TABLE companion_service.skills_session_entries (
    session_id text NOT NULL REFERENCES companion_service.skills_sessions(session_id),
    employee_id text NOT NULL,
    code text UNIQUE REFERENCES companion_service.skills_assignments(code),
    skill_id text,
    version bigint,
    PRIMARY KEY (session_id,employee_id),
    CHECK ((code IS NOT NULL AND skill_id IS NULL AND version IS NULL) OR
           (code IS NULL AND skill_id IS NOT NULL AND version IS NOT NULL)),
    FOREIGN KEY (employee_id,skill_id,version) REFERENCES companion_service.lean_training(employee_id,skill_id,version)
);
"""
_DIGEST = sha256(_GROUPS_SQL.encode()).hexdigest()
_TABLES = ("skills_groups", "skills_sessions", "skills_session_entries")


def has_skills_groups(db):
    row = db.execute("SELECT to_regclass('companion_service.skills_groups_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_skills_groups(connection, runtime_role):
    if has_skills_groups(connection):
        return False
    connection.execute(_GROUPS_SQL)
    connection.execute("INSERT INTO companion_service.skills_groups_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.skills_groups_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    return True


def verify_skills_groups(connection):
    if not has_skills_groups(connection):
        return  # Previous courses and the matrix remain available until owner installation.
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.skills_groups_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.skills_groups_schema') AND "
        "(t='companion_service.skills_groups_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("skills_groups_schema", *_TABLES)],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Skills group schema or runtime permissions differ")

"""Explicit enrollment for Skills courses. Leave the original lean ledger and its digest intact."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SKILLS_SQL = """
CREATE TABLE companion_service.skills_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_people (
    employee_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    employee text NOT NULL,
    station text NOT NULL,
    shift text NOT NULL,
    account_sid text REFERENCES companion_service.principals(sid),
    archived boolean NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (employee_id,version)
);
CREATE INDEX skills_link ON companion_service.skills_people(account_sid,employee_id,version DESC);
CREATE TABLE companion_service.skills_courses (
    course_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    course jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (course_id,version)
);
CREATE TABLE companion_service.skills_goals (
    station text NOT NULL,
    shift text NOT NULL,
    skill_id text NOT NULL,
    skill text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    level integer NOT NULL CHECK (level BETWEEN 1 AND 4),
    minimum integer NOT NULL CHECK (minimum BETWEEN 0 AND 9999),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (station,shift,skill_id,version)
);
CREATE TABLE companion_service.skills_assignments (
    code text PRIMARY KEY,
    course_id text NOT NULL,
    revision bigint NOT NULL,
    employee_id text NOT NULL,
    employee_version bigint NOT NULL,
    target_versions jsonb NOT NULL,
    assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (employee_id,employee_version) REFERENCES companion_service.skills_people(employee_id,version),
    FOREIGN KEY (course_id,revision) REFERENCES companion_service.skills_courses(course_id,version)
);
CREATE INDEX skills_person ON companion_service.skills_assignments(employee_id,assigned_at DESC);
CREATE INDEX skills_course ON companion_service.skills_assignments(course_id,revision);
CREATE TABLE companion_service.skills_events (
    code text NOT NULL REFERENCES companion_service.skills_assignments(code),
    version bigint NOT NULL CHECK (version>0),
    action text NOT NULL CHECK (action IN ('assign','pass','fail','retry','approve','return','cancel','reschedule')),
    skill_id text,
    progress jsonb NOT NULL,
    evidence jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (code,version)
);
"""
SKILLS_DIGEST = sha256(SKILLS_SQL.encode("utf-8")).hexdigest()
_TABLES = ("skills_people", "skills_courses", "skills_goals", "skills_assignments", "skills_events")


def has_skills(connection):
    row = connection.execute("SELECT to_regclass('companion_service.skills_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_skills(connection, runtime_role):
    if has_skills(connection):
        return False
    connection.execute(SKILLS_SQL)
    connection.execute("INSERT INTO companion_service.skills_schema VALUES (true,1,%s)", (SKILLS_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.skills_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    return True


def verify_skills(connection):
    if not has_skills(connection):
        return  # The previous matrix remains available until the owner installs this extension.
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.skills_schema WHERE singleton"
    ).fetchone()
    valid = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.skills_schema') AND "
        "(t='companion_service.skills_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("skills_schema", *_TABLES)],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != SKILLS_DIGEST or not valid["allowed"]:
        raise EnrollmentMismatch("Skills course schema or runtime permissions differ")

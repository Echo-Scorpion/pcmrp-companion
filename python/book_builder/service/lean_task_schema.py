"""Add task schedules without changing the enrolled Procedures schema or its digest."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

TASK_SQL = """
CREATE TABLE companion_service.lean_task_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.lean_task_plans (
    task_id text PRIMARY KEY,
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    title text NOT NULL,
    station text NOT NULL,
    worker_sid text NOT NULL REFERENCES companion_service.principals(sid),
    schedule jsonb NOT NULL,
    job text NOT NULL,
    operation text NOT NULL,
    operation_id integer,
    serial text,
    instruction text,
    search_key text NOT NULL,
    scope_key text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE INDEX lean_task_scope ON companion_service.lean_task_plans(scope_key);
CREATE TABLE companion_service.lean_task_dates (
    task_id text NOT NULL REFERENCES companion_service.lean_task_plans(task_id),
    due_on date NOT NULL,
    due_at timestamptz NOT NULL,
    PRIMARY KEY(task_id,due_on)
);
CREATE INDEX lean_task_deadlines ON companion_service.lean_task_dates(due_at,task_id);
CREATE TABLE companion_service.lean_task_events (
    task_id text NOT NULL,
    due_on date NOT NULL,
    event bigint NOT NULL CHECK (event>0),
    action text NOT NULL CHECK (action IN ('started','failed','done','moved','cancelled')),
    worker_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    record_id text UNIQUE REFERENCES companion_service.lean_records(record_id),
    reason text,
    photo jsonb,
    PRIMARY KEY(task_id,due_on,event),
    FOREIGN KEY(task_id,due_on) REFERENCES companion_service.lean_task_dates(task_id,due_on),
    CHECK ((action IN ('failed','done'))=(record_id IS NOT NULL)),
    CHECK ((action IN ('moved','cancelled'))=(reason IS NOT NULL)),
    CHECK (action IN ('failed','done') OR photo IS NULL)
);
CREATE UNIQUE INDEX lean_task_pass ON companion_service.lean_task_events(task_id,due_on)
    WHERE action='done';
"""
TASK_DIGEST = sha256(TASK_SQL.encode()).hexdigest()
_TABLES = ("lean_task_plans", "lean_task_dates", "lean_task_events")

# Keep the original task receipt and the strict calendar JSON readable after
# rollback. Only the service owner installs this optional, append-only extension.
_QUICK_SQL = """
CREATE TABLE companion_service.lean_task_quick_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.lean_task_quick (
    task_id text PRIMARY KEY REFERENCES companion_service.lean_task_plans(task_id),
    language text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$')
);
"""
_QUICK_DIGEST = sha256(_QUICK_SQL.encode()).hexdigest()


def has_quick(connection):
    row = connection.execute(
        "SELECT to_regclass('companion_service.lean_task_quick_schema') IS NOT NULL AS marker, "
        "to_regclass('companion_service.lean_task_quick') IS NOT NULL AS plans"
    ).fetchone()
    marker, plans = (row["marker"], row["plans"]) if isinstance(row, dict) else row
    if marker != plans:
        raise EnrollmentMismatch("Incomplete procedure task quick completion schema")
    return marker


def install_quick(connection, runtime_role):
    if has_quick(connection):
        return False
    connection.execute(_QUICK_SQL)
    connection.execute("INSERT INTO companion_service.lean_task_quick_schema VALUES (true,1,%s)", (_QUICK_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.lean_task_quick_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.lean_task_quick TO {}").format(role))
    return True


def create_task_extension(connection, runtime_role):
    connection.execute(TASK_SQL)
    connection.execute("INSERT INTO companion_service.lean_task_schema VALUES (true,1,%s)", (TASK_DIGEST,))
    role = sql.Identifier(runtime_role)
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.lean_task_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    install_quick(connection, runtime_role)


def _verify(connection, marker, tables, digest):
    row = connection.execute(
        sql.SQL("SELECT version,sql_sha256 FROM {} WHERE singleton").format(sql.Identifier("companion_service", marker))
    ).fetchone()
    name = "companion_service." + marker
    valid = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (name, name, ["companion_service." + table for table in (marker, *tables)]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != digest or not valid["allowed"]:
        raise EnrollmentMismatch("Procedure task schema or runtime permissions differ")


def verify_task_extension(connection):
    _verify(connection, "lean_task_schema", _TABLES, TASK_DIGEST)
    if has_quick(connection):
        _verify(connection, "lean_task_quick_schema", ("lean_task_quick",), _QUICK_DIGEST)

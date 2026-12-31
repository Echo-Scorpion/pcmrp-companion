"""Append-only Companion customer profiles and supplements to imported accounts."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.sales_directory_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sales_customer_revisions (
    customer_id text NOT NULL CHECK (customer_id ~ '^[a-f0-9]{64}$'),
    revision bigint NOT NULL CHECK(revision>0),
    generation_id text NOT NULL REFERENCES companion_service.source_generations(generation_id),
    additions jsonb NOT NULL CHECK(jsonb_typeof(additions)='object'),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text NOT NULL,
    assertion_id uuid NOT NULL,
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(customer_id,revision),
    UNIQUE(actor_sid,command_id)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.sales_directory_schema"
_HISTORY = "companion_service.sales_customer_revisions"


def has_directory(db):
    row = db.execute("SELECT to_regclass('companion_service.sales_directory_schema') AS name").fetchone()
    return bool(row["name"] if isinstance(row, dict) else row[0])


def install_directory(db, runtime_role):
    if has_directory(db):
        return False
    db.execute(_SQL)
    db.execute("INSERT INTO companion_service.sales_directory_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.sales_directory_schema TO {}").format(role))
    db.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.sales_customer_revisions TO {}").format(role))
    return True


def verify_directory(db):
    if not has_directory(db):
        return
    row = db.execute(
        "SELECT version,sql_sha256 FROM companion_service.sales_directory_schema WHERE singleton"
    ).fetchone()
    grants = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, _HISTORY]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Sales address book schema or runtime permissions differ")

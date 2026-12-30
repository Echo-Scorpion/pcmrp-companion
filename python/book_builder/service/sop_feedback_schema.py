"""Additive, append-only feedback controls, independent of signed revisions."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.sop_feedback_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_feedback_changes (
    revision bigint PRIMARY KEY CHECK (revision>0),
    scope text NOT NULL CHECK (scope IN ('procedure','future','existing','all')),
    procedure_id text,
    enabled boolean NOT NULL,
    future_enabled boolean NOT NULL,
    existing_total bigint NOT NULL CHECK (existing_total>=0),
    note text NOT NULL CHECK (length(note) BETWEEN 1 AND 1200),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((scope='procedure')=(procedure_id IS NOT NULL))
);
CREATE TABLE companion_service.sop_feedback_targets (
    procedure_id text NOT NULL,
    initial_revision bigint NOT NULL DEFAULT 1 CHECK (initial_revision=1),
    revision bigint NOT NULL REFERENCES companion_service.sop_feedback_changes(revision),
    enabled boolean NOT NULL,
    PRIMARY KEY (procedure_id,revision),
    FOREIGN KEY (procedure_id,initial_revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.sop_feedback_schema"
_TABLES = ["companion_service.sop_feedback_changes", "companion_service.sop_feedback_targets"]


def has_sop_feedback(db):
    row = db.execute("SELECT to_regclass('companion_service.sop_feedback_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_sop_feedback(connection, runtime_role):
    if has_sop_feedback(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.sop_feedback_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_feedback_schema TO {}").format(role))
    connection.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.sop_feedback_changes,companion_service.sop_feedback_targets TO {}"
        ).format(role)
    )
    return True


def verify_sop_feedback(connection):
    if not has_sop_feedback(connection):
        return
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.sop_feedback_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, *_TABLES]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Procedure feedback schema or runtime permissions differ")

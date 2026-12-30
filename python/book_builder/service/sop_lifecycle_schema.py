"""Append-only retirement decisions. Released content and its approval stay intact."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.sop_lifecycle_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_lifecycle (
    procedure_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    revision bigint NOT NULL,
    archived boolean NOT NULL CHECK (archived = (version % 2 = 1)),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 160),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (procedure_id,version),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE VIEW companion_service.archived_procedures AS
    SELECT procedure_id FROM (
        SELECT DISTINCT ON (procedure_id) procedure_id, archived
        FROM companion_service.sop_lifecycle ORDER BY procedure_id,version DESC
    ) latest WHERE archived;
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.sop_lifecycle_schema"
_TABLE = "companion_service.sop_lifecycle"
_VIEW = "companion_service.archived_procedures"


def install_lifecycle(db, runtime_role):
    if db.execute("SELECT 1 WHERE to_regclass('companion_service.sop_lifecycle_schema') IS NOT NULL").fetchone():
        return False
    db.execute(_SQL)
    db.execute("INSERT INTO companion_service.sop_lifecycle_schema VALUES (true,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(
        sql.SQL(
            "GRANT SELECT ON companion_service.sop_lifecycle_schema,companion_service.archived_procedures TO {}"
        ).format(role)
    )
    db.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.sop_lifecycle TO {}").format(role))
    return True


def verify_lifecycle(db):
    installed = db.execute("SELECT sql_sha256 FROM companion_service.sop_lifecycle_schema WHERE singleton").fetchone()
    rights = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t=%s) AND (t<>%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE,TRUNCATE')) AS valid "
        "FROM unnest(%s::text[]) AS tables(t)",
        (_TABLE, _TABLE, [_MARKER, _TABLE, _VIEW]),
    ).fetchone()
    if not installed or installed["sql_sha256"] != _DIGEST or not rights["valid"]:
        raise EnrollmentMismatch("Procedure retirement evidence or runtime rights differ")

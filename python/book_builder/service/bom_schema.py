"""Append-only engineering Preliminary revisions, independent of ERP source tables."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

BOM_SQL = """
CREATE TABLE companion_service.bom_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.preliminary_bom_revisions (
    parent_part_number text NOT NULL,
    source_revision text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    source_fingerprint text NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
    source jsonb NOT NULL CHECK (jsonb_typeof(source)='object'),
    lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array'),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL,
    PRIMARY KEY (parent_part_number,source_revision,revision),
    UNIQUE (actor_sid,command_id)
);
"""
BOM_SQL_SHA256 = sha256(BOM_SQL.encode()).hexdigest()


def create_bom_extension(connection, runtime_role):
    connection.execute(BOM_SQL)
    connection.execute("INSERT INTO companion_service.bom_schema VALUES (true,%s)", (BOM_SQL_SHA256,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.bom_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.preliminary_bom_revisions TO {}").format(role))


def verify_bom_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256, has_table_privilege('companion_service.preliminary_bom_revisions','SELECT') "
        "AND has_table_privilege('companion_service.preliminary_bom_revisions','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.preliminary_bom_revisions','UPDATE') "
        "AND NOT has_table_privilege('companion_service.preliminary_bom_revisions','DELETE,TRUNCATE') AS valid "
        "FROM companion_service.bom_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != BOM_SQL_SHA256 or not row["valid"]:
        raise EnrollmentMismatch("Preliminary BOM schema or runtime permissions differ")

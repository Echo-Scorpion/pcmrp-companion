"""Additive, immutable records for reviewed paper and its physical placement."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.sop_copy_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    version smallint NOT NULL CHECK(version=1),
    sql_sha256 text NOT NULL CHECK(sql_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE companion_service.sop_copies (
    copy_id text PRIMARY KEY CHECK(copy_id ~ '^P[0-9A-F]{24}$'),
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    language text NOT NULL,
    paper jsonb NOT NULL,
    location text NOT NULL,
    sha256 text UNIQUE NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
    pages integer NOT NULL CHECK(pages BETWEEN 1 AND 64),
    bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 8388608),
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE INDEX sop_copies_index ON companion_service.sop_copies(procedure_id,issued_at DESC,copy_id);
CREATE TABLE companion_service.sop_copy_events (
    copy_id text NOT NULL REFERENCES companion_service.sop_copies(copy_id),
    version smallint NOT NULL CHECK(version BETWEEN 1 AND 3),
    action text NOT NULL CHECK(
        (version=1 AND action='issued') OR
        (version=2 AND action='placed') OR
        (version>1 AND action='withdrawn')),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    note text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(copy_id,version),
    UNIQUE(copy_id,action)
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()
_TABLES = ("sop_copies", "sop_copy_events")


def has_copy_schema(db):
    row = db.execute("SELECT to_regclass('companion_service.sop_copy_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_copies(connection, runtime_role):
    if has_copy_schema(connection):
        return False
    connection.execute(_SCHEMA)
    connection.execute("INSERT INTO companion_service.sop_copy_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_copy_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    return True


def verify_copies(connection):
    if not has_copy_schema(connection):
        return  # Existing installations can keep using the normal print action until upgraded.
    stamp = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.sop_copy_schema WHERE singleton"
    ).fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.sop_copy_schema') AND "
        "(t='companion_service.sop_copy_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("sop_copy_schema", *_TABLES)],),
    ).fetchone()
    if not stamp or stamp["version"] != 1 or stamp["sql_sha256"] != _DIGEST or not rights["allowed"]:
        raise EnrollmentMismatch("Unexpected procedure copy schema")

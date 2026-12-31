"""Immutable history for shared choices used by employees."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.company_catalog_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.company_catalog_changes (
    catalog text NOT NULL,
    revision bigint NOT NULL CHECK (revision>0),
    settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object'),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(catalog,revision),
    UNIQUE(actor_sid,command_id)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.company_catalog_schema"
_HISTORY = "companion_service.company_catalog_changes"


def has_company_catalog(db):
    row = db.execute("SELECT to_regclass('companion_service.company_catalog_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_company_catalog(connection, runtime_role):
    if has_company_catalog(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.company_catalog_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.company_catalog_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.company_catalog_changes TO {}").format(role))
    return True


def verify_company_catalog(connection):
    if not has_company_catalog(connection):
        return
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.company_catalog_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, _HISTORY]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Company catalog schema or runtime permissions differ")

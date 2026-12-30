"""Append-only placement history for the approved directory, with no content writes."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.sop_order_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.sop_placements (
    revision bigint PRIMARY KEY CHECK (revision>0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    item text NOT NULL,
    parent text NOT NULL,
    promoted boolean NOT NULL,
    siblings text[] NOT NULL CHECK(item=ANY(siblings))
);
CREATE INDEX sop_placement_scope ON companion_service.sop_placements(parent,(left(item,7)='FOLDER/'),revision DESC);
CREATE INDEX sop_promotions ON companion_service.sop_placements(item,revision DESC) WHERE promoted;
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.sop_order_schema"
_HISTORY = "companion_service.sop_placements"


def installed(db):
    row = db.execute("SELECT to_regclass('companion_service.sop_order_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_sop_order(connection, runtime_role):
    if installed(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.sop_order_schema VALUES (true,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_order_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.sop_placements TO {}").format(role))
    return True


def verify_sop_order(connection):
    if not installed(connection):
        return
    row = connection.execute("SELECT sql_sha256 FROM companion_service.sop_order_schema WHERE singleton").fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, _HISTORY]),
    ).fetchone()
    if not row or row["sql_sha256"] != _DIGEST or not rights["allowed"]:
        raise EnrollmentMismatch("Procedure directory schema or runtime permissions differ")

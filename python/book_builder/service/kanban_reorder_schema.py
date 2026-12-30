"""Additive, owner-installed proof of buyer consent and one handoff per pull."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.kanban_reorder_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.kanban_reorders (
    operation_id uuid PRIMARY KEY,
    card_id text NOT NULL,
    version bigint NOT NULL,
    request bigint NOT NULL,
    event bigint NOT NULL CHECK (event>=request),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    preview_sha256 text NOT NULL CHECK (preview_sha256 ~ '^[a-f0-9]{64}$'),
    confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (card_id,version,request),
    FOREIGN KEY (card_id,version,event) REFERENCES companion_service.lean_refills(card_id,version,event)
);
CREATE TABLE companion_service.kanban_reorder_results (
    operation_id uuid PRIMARY KEY REFERENCES companion_service.kanban_reorders(operation_id),
    status text NOT NULL CHECK (status IN ('accepted','refused','blocked','uncertain')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.kanban_reorder_schema"


def available(connection):
    return bool(
        connection.execute(
            "SELECT 1 WHERE to_regclass('companion_service.kanban_reorder_schema') IS NOT NULL"
        ).fetchone()
    )


def install_reorders(connection, runtime_role):
    if available(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.kanban_reorder_schema VALUES (true,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.kanban_reorder_schema TO {}").format(role))
    connection.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.kanban_reorders,companion_service.kanban_reorder_results TO {}"
        ).format(role)
    )
    return True


def verify_reorders(connection):
    if not available(connection):
        return  # A pre-upgrade owner can still use the separate unsent draft path.
    receipt = connection.execute(
        "SELECT sql_sha256 FROM companion_service.kanban_reorder_schema WHERE singleton"
    ).fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE,TRUNCATE')) AS valid "
        "FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, "companion_service.kanban_reorders", "companion_service.kanban_reorder_results"]),
    ).fetchone()
    if not receipt or receipt["sql_sha256"] != _DIGEST or not rights["valid"]:
        raise EnrollmentMismatch("Kanban reorder proof or runtime permissions differ")

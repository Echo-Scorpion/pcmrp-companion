"""Optional append-only count notes, installed by the existing owner-only service upgrade."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

RECOUNT_SQL = """
CREATE TABLE companion_service.recount_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.inventory_recounts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL CHECK (command_id <> '00000000-0000-0000-0000-000000000000'),
    request jsonb NOT NULL,
    generation_id text NOT NULL REFERENCES companion_service.source_generations,
    part_number text NOT NULL,
    area text NOT NULL,
    balance text NOT NULL,
    position jsonb NOT NULL,
    case_id bigint UNIQUE REFERENCES companion_service.inventory_recounts(id),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_sid,command_id),
    CHECK ((case_id IS NULL AND request->>'operation'='request')
        OR (case_id IS NOT NULL AND request->>'operation'='observe'))
);
CREATE INDEX inventory_recounts_by_part ON companion_service.inventory_recounts(part_number,id DESC)
    WHERE case_id IS NULL;
"""
RECOUNT_DIGEST = sha256(RECOUNT_SQL.encode("utf-8")).hexdigest()


def install_recounts(connection, runtime_role):
    installed = connection.execute(
        "SELECT 1 WHERE to_regclass('companion_service.recount_schema') IS NOT NULL"
    ).fetchone()
    if installed:
        return False
    connection.execute(RECOUNT_SQL)
    connection.execute("INSERT INTO companion_service.recount_schema VALUES (true,%s)", (RECOUNT_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.recount_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.inventory_recounts TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))
    return True


def verify_recounts(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.inventory_recounts','INSERT') "
        "AND has_table_privilege('companion_service.inventory_recounts','SELECT') "
        "AND NOT has_any_column_privilege('companion_service.inventory_recounts','UPDATE') "
        "AND NOT has_table_privilege('companion_service.inventory_recounts','DELETE,TRUNCATE') AS valid "
        "FROM companion_service.recount_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != RECOUNT_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Inventory count schema or runtime permissions differ")

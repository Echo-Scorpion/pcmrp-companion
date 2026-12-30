"""Append-only company rollout decisions, installed alongside employee access."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SYSTEMS_SQL = """
CREATE TABLE companion_service.systems_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.system_changes (
    revision bigint PRIMARY KEY CHECK (revision > 0),
    system_id text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('off','pilot','everyone')),
    members text[] NOT NULL,
    supervisors text[] NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_sid, command_id),
    CHECK (mode='pilot' OR cardinality(members)=0),
    CHECK (mode<>'off' OR cardinality(supervisors)=0),
    CHECK (mode<>'pilot' OR supervisors <@ members),
    CHECK (system_id<>'agent-api' OR mode<>'everyone')
);
CREATE INDEX current_system_change ON companion_service.system_changes(system_id, revision DESC);
"""
SYSTEMS_DIGEST = sha256(SYSTEMS_SQL.encode("utf-8")).hexdigest()


def create_systems_extension(connection, runtime_role):
    connection.execute(SYSTEMS_SQL)
    connection.execute("INSERT INTO companion_service.systems_schema VALUES (true,%s)", (SYSTEMS_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.systems_schema TO {}",
        "GRANT SELECT, INSERT ON companion_service.system_changes TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_systems_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.system_changes','SELECT') "
        "AND has_table_privilege('companion_service.system_changes','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.system_changes','UPDATE') "
        "AND NOT has_table_privilege('companion_service.system_changes','DELETE') "
        "AND NOT has_table_privilege('companion_service.system_changes','TRUNCATE') AS allowed "
        "FROM companion_service.systems_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != SYSTEMS_DIGEST or not row["allowed"]:
        raise EnrollmentMismatch("Shared system settings schema or runtime permissions differ")

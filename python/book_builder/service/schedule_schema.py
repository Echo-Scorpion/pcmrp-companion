"""Additive, maintenance-installed history of private scenarios and decisions."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SCHEDULE_SQL = """
CREATE TABLE companion_service.schedule_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.schedule_events (
    scenario_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    plan_revision bigint NOT NULL CHECK (plan_revision > 0 AND plan_revision <= revision),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 512),
    action text NOT NULL CHECK (action IN ('save','review','firm','withdraw')),
    source_check jsonb CHECK (jsonb_typeof(source_check)='object'),
    needs text[] NOT NULL,
    plan jsonb CHECK (jsonb_typeof(plan)='object'),
    booking jsonb CHECK (jsonb_typeof(booking)='object'),
    PRIMARY KEY (scenario_id,revision),
    FOREIGN KEY (scenario_id,plan_revision) REFERENCES companion_service.schedule_events(scenario_id,revision),
    UNIQUE (actor_sid,command_id),
    CHECK ((action='save') = (plan IS NOT NULL)),
    CHECK ((action='save') = (revision=plan_revision)),
    CHECK ((action='firm') = (booking IS NOT NULL))
);
CREATE VIEW companion_service.schedule_current AS
    SELECT DISTINCT ON (scenario_id) * FROM companion_service.schedule_events
    ORDER BY scenario_id,revision DESC;
"""
SCHEDULE_DIGEST = sha256(SCHEDULE_SQL.encode()).hexdigest()


def create_schedule_extension(connection, runtime_role):
    connection.execute(SCHEDULE_SQL)
    connection.execute("INSERT INTO companion_service.schedule_schema VALUES (true,%s)", (SCHEDULE_DIGEST,))
    role = sql.Identifier(runtime_role)
    for statement in (
        "GRANT SELECT ON companion_service.schedule_schema,companion_service.schedule_current TO {}",
        "GRANT SELECT, INSERT ON companion_service.schedule_events TO {}",
    ):
        connection.execute(sql.SQL(statement).format(role))


def verify_schedule_extension(connection):
    result = connection.execute(
        "SELECT sql_sha256, has_table_privilege('companion_service.schedule_current','SELECT') "
        "AND has_table_privilege('companion_service.schedule_events','SELECT') "
        "AND has_table_privilege('companion_service.schedule_events','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.schedule_events','UPDATE') "
        "AND NOT has_table_privilege('companion_service.schedule_events','DELETE') "
        "AND NOT has_table_privilege('companion_service.schedule_events','TRUNCATE') "
        "AND NOT has_any_column_privilege('companion_service.schedule_schema','UPDATE') "
        "AND NOT has_table_privilege('companion_service.schedule_schema','DELETE') AS allowed "
        "FROM companion_service.schedule_schema WHERE singleton"
    ).fetchone()
    if not result or result["sql_sha256"] != SCHEDULE_DIGEST or not result["allowed"]:
        raise EnrollmentMismatch("Planning history or runtime permissions differ")

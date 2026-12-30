"""Explicit schema-5 extension for personal plan baselines and active shift handoffs."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

REVIEW_SQL = """
CREATE TABLE companion_service.plan_review_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.plan_review_commands (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    action text NOT NULL CHECK (action IN ('review','assign','resolve')),
    input_sha256 text NOT NULL,
    UNIQUE (actor_sid, command_id)
);
CREATE TABLE companion_service.plan_baselines (
    actor_sid text PRIMARY KEY REFERENCES companion_service.principals(sid),
    revision bigint NOT NULL REFERENCES companion_service.plan_review_commands,
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object')
);
CREATE TABLE companion_service.plan_handoffs (
    part_number text NOT NULL,
    link_key text NOT NULL,
    revision bigint NOT NULL REFERENCES companion_service.plan_review_commands,
    details jsonb NOT NULL CHECK (jsonb_typeof(details)='object'),
    PRIMARY KEY (part_number, link_key)
);
"""
REVIEW_DIGEST = sha256(REVIEW_SQL.encode()).hexdigest()


def create_review_extension(connection, runtime_role):
    connection.execute(REVIEW_SQL)
    connection.execute("INSERT INTO companion_service.plan_review_schema VALUES (true,%s)", (REVIEW_DIGEST,))
    for statement in (
        "GRANT SELECT ON companion_service.plan_review_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.plan_review_commands TO {}",
        "GRANT SELECT,INSERT,UPDATE ON companion_service.plan_baselines TO {}",
        "GRANT SELECT,INSERT,UPDATE,DELETE ON companion_service.plan_handoffs TO {}",
    ):
        connection.execute(sql.SQL(statement).format(sql.Identifier(runtime_role)))


def verify_review_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256 FROM companion_service.plan_review_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != REVIEW_DIGEST:
        raise EnrollmentMismatch("Plan review schema differs")
    allowed = {
        "plan_review_schema": {"SELECT"},
        "plan_review_commands": {"SELECT", "INSERT"},
        "plan_baselines": {"SELECT", "INSERT", "UPDATE"},
        "plan_handoffs": {"SELECT", "INSERT", "UPDATE", "DELETE"},
    }
    for table, expected in allowed.items():
        rows = connection.execute(
            "SELECT grant_name FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) "
            "AS rights(grant_name) "
            "WHERE has_table_privilege(%s, grant_name)",
            ("companion_service." + table,),
        ).fetchall()
        if {row["grant_name"] for row in rows} != expected:
            raise EnrollmentMismatch("Plan review privileges differ")

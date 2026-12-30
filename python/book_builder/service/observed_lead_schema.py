"""Enrollment-only installation of append-only reviews, independent from Planning policy."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

LEAD_SQL = """
CREATE TABLE companion_service.observed_lead_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.observed_lead_reviews (
    kind text NOT NULL CHECK (kind IN ('buy','make')),
    part_number text NOT NULL CHECK (length(part_number) BETWEEN 1 AND 256),
    supplier_id text NOT NULL CHECK ((kind='make')=(supplier_id='')),
    revision bigint NOT NULL CHECK (revision>0),
    basis jsonb NOT NULL CHECK (jsonb_typeof(basis)='object'),
    estimate jsonb NOT NULL CHECK (jsonb_typeof(estimate)='object'),
    evidence text NOT NULL CHECK (evidence ~ '^[a-f0-9]{64}$'),
    action text NOT NULL CHECK (action IN ('publish','withdraw')),
    days integer CHECK (days BETWEEN 0 AND 3650),
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 256),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (kind,part_number,supplier_id,revision),
    UNIQUE (actor_sid,command_id),
    CHECK ((action='publish')=(days IS NOT NULL)),
    CHECK (basis->>'kind'=kind AND basis->>'part_number'=part_number
           AND COALESCE(basis->>'supplier_id','')=supplier_id)
);
CREATE INDEX observed_lead_latest ON companion_service.observed_lead_reviews
    (kind,part_number,supplier_id,revision DESC);
"""
LEAD_DIGEST = sha256(LEAD_SQL.encode()).hexdigest()


def create_observed_leads(connection, runtime_role):
    connection.execute(LEAD_SQL)
    connection.execute("INSERT INTO companion_service.observed_lead_schema VALUES (true,%s)", (LEAD_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.observed_lead_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.observed_lead_reviews TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_observed_leads(connection):
    row = connection.execute(
        """SELECT sql_sha256,
            has_table_privilege('companion_service.observed_lead_reviews','SELECT') AND
            has_table_privilege('companion_service.observed_lead_reviews','INSERT') AND
            NOT has_any_column_privilege('companion_service.observed_lead_reviews','UPDATE') AND
            NOT has_table_privilege('companion_service.observed_lead_reviews','DELETE,TRUNCATE') AND
            NOT has_any_column_privilege('companion_service.observed_lead_schema','INSERT,UPDATE') AND
            NOT has_table_privilege('companion_service.observed_lead_schema','DELETE,TRUNCATE') AS allowed
        FROM companion_service.observed_lead_schema WHERE singleton"""
    ).fetchone()
    if not row or row["sql_sha256"] != LEAD_DIGEST or not row["allowed"]:
        raise EnrollmentMismatch("Observed lead review schema or runtime permissions differ")

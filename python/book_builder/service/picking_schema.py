"""Installed with employee access. The service may append, never rewrite, a stock transaction."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

PICKING_SQL = """
CREATE TABLE companion_service.picking_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.pick_journal (
    revision bigint PRIMARY KEY CHECK (revision > 0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    assertion_id uuid NOT NULL,
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
    generation_id text NOT NULL REFERENCES companion_service.source_generations(generation_id),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    movement jsonb NOT NULL CHECK (jsonb_typeof(movement)='object'),
    job_id text GENERATED ALWAYS AS (movement->>'job_id') STORED NOT NULL,
    part_number text GENERATED ALWAYS AS (movement->>'part_number') STORED NOT NULL,
    area text GENERATED ALWAYS AS (movement->>'area') STORED CHECK (area IN ('STORES','AREA2')),
    stock_change numeric GENERATED ALWAYS AS ((movement->>'stock_change')::numeric) STORED NOT NULL,
    scan_id text GENERATED ALWAYS AS (movement->>'scan_id') STORED UNIQUE,
    serial_number text GENERATED ALWAYS AS (movement->>'serial') STORED,
    original bigint GENERATED ALWAYS AS ((movement->>'reference')::bigint) STORED
        REFERENCES companion_service.pick_journal(revision),
    reversed_revision bigint GENERATED ALWAYS AS
        (CASE WHEN movement->>'action'='reverse' THEN (movement->>'reference')::bigint END) STORED UNIQUE,
    CHECK (original < revision),
    CHECK (stock_change=0 OR area IS NOT NULL),
    UNIQUE (actor_sid, command_id)
);
CREATE INDEX pick_job_history ON companion_service.pick_journal(job_id, revision);
CREATE INDEX pick_stock ON companion_service.pick_journal(part_number, area) WHERE stock_change<>0;
CREATE INDEX pick_trace ON companion_service.pick_journal(part_number, serial_number, revision DESC)
    WHERE serial_number IS NOT NULL;
"""
PICKING_DIGEST = sha256(PICKING_SQL.encode("utf-8")).hexdigest()


def create_picking_extension(connection, runtime_role):
    connection.execute(PICKING_SQL)
    connection.execute("INSERT INTO companion_service.picking_schema VALUES (true,%s)", (PICKING_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.picking_schema TO {}",
        "GRANT SELECT, INSERT ON companion_service.pick_journal TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_picking_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.pick_journal','SELECT') "
        "AND has_table_privilege('companion_service.pick_journal','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.pick_journal','UPDATE') "
        "AND NOT has_table_privilege('companion_service.pick_journal','DELETE') "
        "AND NOT has_table_privilege('companion_service.pick_journal','TRUNCATE') "
        "AND NOT has_any_column_privilege('companion_service.picking_schema','UPDATE') "
        "AND NOT has_table_privilege('companion_service.picking_schema','INSERT,DELETE,TRUNCATE') AS allowed "
        "FROM companion_service.picking_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != PICKING_DIGEST or not row["allowed"]:
        raise EnrollmentMismatch("Pick journal schema or runtime permissions differ")

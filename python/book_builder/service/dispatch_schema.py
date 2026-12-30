"""Append-only production releases and labor evidence. Installed through employee enrollment only."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

DISPATCH_SQL = """
CREATE TABLE companion_service.dispatch_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE companion_service.dispatch_jobs (
    job_id text PRIMARY KEY CHECK (job_id ~ '^WO-[0-9A-F]{16}$'),
    demand_id text NOT NULL,
    part_number text NOT NULL,
    quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
    required_on date NOT NULL,
    released_at timestamptz NOT NULL,
    generation_id text NOT NULL REFERENCES companion_service.source_generations(generation_id),
    packet_id text,
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    UNIQUE (packet_id,part_number)
);
CREATE INDEX dispatch_due ON companion_service.dispatch_jobs(required_on,released_at,job_id);
CREATE INDEX dispatch_demand ON companion_service.dispatch_jobs(demand_id);
CREATE TABLE companion_service.dispatch_events (
    job_id text NOT NULL REFERENCES companion_service.dispatch_jobs(job_id),
    version bigint NOT NULL CHECK (version > 0),
    occurred_at timestamptz NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text NOT NULL,
    assertion_id uuid NOT NULL,
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
    action jsonb NOT NULL CHECK (jsonb_typeof(action) = 'object' AND action ? 'kind'),
    progress jsonb NOT NULL CHECK (jsonb_typeof(progress) = 'object'),
    assigned_sids text[] NOT NULL,
    active_sids text[] NOT NULL,
    PRIMARY KEY(job_id,version),
    UNIQUE(actor_sid,command_id),
    CHECK ((version = 1) = (action->>'kind' = 'release')),
    CHECK (active_sids <@ assigned_sids)
);
CREATE VIEW companion_service.dispatch_current AS
SELECT j.*, latest.version,latest.progress,latest.assigned_sids,latest.active_sids
FROM companion_service.dispatch_jobs j
JOIN LATERAL (
    SELECT version,progress,assigned_sids,active_sids FROM companion_service.dispatch_events
    WHERE job_id=j.job_id ORDER BY version DESC LIMIT 1
) latest ON true;
"""
DISPATCH_DIGEST = sha256(DISPATCH_SQL.encode("utf-8")).hexdigest()


def create_dispatch_extension(connection, runtime_role):
    connection.execute(DISPATCH_SQL)
    connection.execute("INSERT INTO companion_service.dispatch_schema VALUES (true,%s)", (DISPATCH_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.dispatch_schema,companion_service.dispatch_current TO {}",
        "GRANT SELECT,INSERT ON companion_service.dispatch_jobs,companion_service.dispatch_events TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_dispatch_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.dispatch_current','SELECT') AND "
        "NOT has_table_privilege('companion_service.dispatch_schema','INSERT,UPDATE,DELETE,TRUNCATE') AND "
        "NOT has_table_privilege('companion_service.dispatch_current','INSERT,UPDATE,DELETE') AS valid "
        "FROM companion_service.dispatch_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != DISPATCH_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("My Work schema or projection rights differ")
    for table in ("dispatch_jobs", "dispatch_events"):
        grants = connection.execute(
            "SELECT has_table_privilege(%s,'SELECT') AND has_table_privilege(%s,'INSERT') AND "
            "NOT has_any_column_privilege(%s,'UPDATE') AND NOT has_table_privilege(%s,'DELETE,TRUNCATE') AS valid",
            ("companion_service." + table,) * 4,
        ).fetchone()
        if not grants["valid"]:
            raise EnrollmentMismatch("My Work releases and history must be append-only")

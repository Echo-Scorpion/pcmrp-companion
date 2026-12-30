"""Append-only consent and audit. Install only through explicit employee-schema maintenance."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

AGENT_SQL = """
CREATE TABLE companion_service.agent_access_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.agent_connections (
    employee_sid text NOT NULL REFERENCES companion_service.principals(sid),
    revision bigint NOT NULL CHECK (revision>0),
    connection_id uuid NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('connect','revoke')),
    scopes text[] NOT NULL CHECK (scopes <@ ARRAY['find_inventory','part_details','explain_demand','work_order_components']),
    system_revision bigint NOT NULL CHECK (system_revision>0),
    access_revision bigint NOT NULL CHECK (access_revision>0),
    session_tag text CHECK (session_tag ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz,
    PRIMARY KEY(employee_sid,revision),
    UNIQUE(actor_sid,command_id),
    UNIQUE(connection_id,action),
    CHECK ((action='connect' AND actor_sid=employee_sid AND cardinality(scopes) BETWEEN 1 AND 4
            AND expires_at IS NOT NULL AND expires_at<=recorded_at+interval '10 minutes')
        OR (action='revoke' AND cardinality(scopes)=0 AND expires_at IS NULL AND session_tag IS NULL))
);
CREATE INDEX agent_unexpired ON companion_service.agent_connections(expires_at DESC) WHERE action='connect';
CREATE TABLE companion_service.agent_access_audit (
    event_id uuid PRIMARY KEY,
    actor_sid text NOT NULL,
    assertion_id uuid NOT NULL,
    connection_id uuid,
    request_id uuid,
    operation text NOT NULL CHECK (operation IN (
        'find_inventory','part_details','explain_demand','work_order_components','connect','revoke','review','invalid')),
    outcome text NOT NULL CHECK (outcome IN (
        'started','released','denied','changed','replayed','limited','not_found','unavailable','invalid')),
    generation_id text CHECK (generation_id ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX agent_request_once ON companion_service.agent_access_audit(actor_sid,request_id)
    WHERE outcome='started';
CREATE INDEX agent_history ON companion_service.agent_access_audit(actor_sid,recorded_at DESC);
CREATE INDEX agent_recent ON companion_service.agent_access_audit(recorded_at DESC);
CREATE INDEX agent_usage ON companion_service.agent_access_audit(connection_id)
    WHERE outcome='started';
"""
AGENT_DIGEST = sha256(AGENT_SQL.encode("utf-8")).hexdigest()

# Keep the original schema receipt and every consent, lifetime and audit
# constraint. Only these two closed lists change during owner maintenance.
_SHOP_SQL = """
ALTER TABLE companion_service.agent_connections
    DROP CONSTRAINT agent_connections_scopes_check,
    ADD CONSTRAINT agent_named_read_scopes CHECK (scopes <@ ARRAY[
        'find_inventory','part_details','explain_demand','work_order_components',
        'find_procedures','procedure_steps','skills_coverage','kanban_card']);
ALTER TABLE companion_service.agent_access_audit
    DROP CONSTRAINT agent_access_audit_operation_check,
    ADD CONSTRAINT agent_named_read_audit CHECK (operation IN (
        'find_inventory','part_details','explain_demand','work_order_components',
        'find_procedures','procedure_steps','skills_coverage','kanban_card','connect','revoke','review','invalid'));
"""
_ORIGINAL = {"agent_connections_scopes_check", "agent_access_audit_operation_check"}
_EXTENDED = {"agent_named_read_scopes", "agent_named_read_audit"}


def _named_reads(connection):
    rows = connection.execute(
        "SELECT c.conname FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a "
        "ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum] "
        "WHERE c.contype='c' AND c.convalidated AND "
        "((c.conrelid='companion_service.agent_connections'::regclass AND a.attname='scopes' "
        "AND c.conname IN ('agent_connections_scopes_check','agent_named_read_scopes')) OR "
        "(c.conrelid='companion_service.agent_access_audit'::regclass AND a.attname='operation' "
        "AND c.conname IN ('agent_access_audit_operation_check','agent_named_read_audit')))"
    )
    return {row["conname"] if isinstance(row, dict) else row[0] for row in rows}


def install_agent_shop(connection):
    if not connection.execute(
        "SELECT 1 FROM companion_service.agent_access_schema WHERE singleton AND sql_sha256=%s", (AGENT_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Agent access receipt differs")
    guards = _named_reads(connection)
    if guards == _EXTENDED:
        return False
    if guards != _ORIGINAL:
        raise EnrollmentMismatch("Unexpected agent consent or audit constraints")
    connection.execute(_SHOP_SQL)
    return True


def create_agent_extension(connection, runtime_role):
    connection.execute(AGENT_SQL)
    connection.execute("INSERT INTO companion_service.agent_access_schema VALUES (true,%s)", (AGENT_DIGEST,))
    install_agent_shop(connection)
    for grant in (
        "GRANT SELECT ON companion_service.agent_access_schema TO {}",
        "GRANT SELECT, INSERT ON companion_service.agent_connections,companion_service.agent_access_audit TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_agent_extension(connection):
    if _named_reads(connection) != _EXTENDED:
        raise EnrollmentMismatch("Agent consent and audit scopes differ")
    row = connection.execute(
        "SELECT sql_sha256, (SELECT bool_and(has_table_privilege(name,'SELECT') "
        "AND has_table_privilege(name,'INSERT') = writable "
        "AND NOT has_any_column_privilege(name,'UPDATE') "
        "AND NOT has_table_privilege(name,'DELETE') AND NOT has_table_privilege(name,'TRUNCATE')) "
        "FROM (VALUES ('companion_service.agent_connections',true),('companion_service.agent_access_audit',true),"
        "('companion_service.agent_access_schema',false)) AS expected(name,writable)) AS allowed, "
        "EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('companion_service.agent_request_once') "
        "AND indisunique AND indisvalid) AS guarded "
        "FROM companion_service.agent_access_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != AGENT_DIGEST or not row["allowed"] or not row["guarded"]:
        raise EnrollmentMismatch("Agent access schema or runtime permissions differ")

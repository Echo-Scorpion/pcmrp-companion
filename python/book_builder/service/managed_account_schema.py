"""Additive enrollment for Companion-only employees and revocable desktop sessions."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SQL = """
CREATE TABLE companion_service.managed_schema (
    singleton boolean PRIMARY KEY CHECK(singleton), digest text NOT NULL
);
CREATE SEQUENCE companion_service.employee_id MAXVALUE 4294967295;
CREATE TABLE companion_service.employee_credentials (
    sid text PRIMARY KEY REFERENCES companion_service.principals(sid),
    username text UNIQUE NOT NULL CHECK(username ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 128),
    salt bytea NOT NULL CHECK(octet_length(salt)=16),
    verifier bytea NOT NULL CHECK(octet_length(verifier)=32),
    temporary_until timestamptz,
    failures integer NOT NULL DEFAULT 0,
    locked_until timestamptz,
    CHECK(sid ~ '^S-1-5-21-0-0-1-[1-9][0-9]{0,9}$')
);
CREATE TABLE companion_service.employee_sessions (
    digest text PRIMARY KEY CHECK(digest ~ '^[a-f0-9]{64}$'),
    sid text NOT NULL REFERENCES companion_service.employee_credentials,
    expires_at timestamptz NOT NULL
);
CREATE INDEX employee_sessions_sid ON companion_service.employee_sessions(sid);
CREATE FUNCTION companion_service.revoke_employee_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    PERFORM 1 FROM companion_service.employee_credentials WHERE sid=NEW.sid FOR UPDATE;
    DELETE FROM companion_service.employee_sessions WHERE sid=NEW.sid;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.revoke_employee_sessions() FROM PUBLIC;
CREATE TRIGGER employee_access_changed AFTER UPDATE OF enabled ON companion_service.principals
FOR EACH ROW WHEN (OLD.enabled IS DISTINCT FROM NEW.enabled)
EXECUTE FUNCTION companion_service.revoke_employee_sessions();
CREATE TABLE companion_service.employee_commands (
    actor_sid text NOT NULL, command_id uuid NOT NULL, assertion_id uuid NOT NULL,
    details jsonb NOT NULL, salt bytea NOT NULL, verifier bytea NOT NULL,
    status text NOT NULL, sid text, revision bigint,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,command_id)
);
"""
DIGEST = sha256(SQL.encode()).hexdigest()


def create_managed_schema(connection, runtime_role):
    connection.execute(SQL)
    connection.execute("INSERT INTO companion_service.managed_schema VALUES (true,%s)", (DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.managed_schema TO {}",
        "GRANT USAGE ON SEQUENCE companion_service.employee_id TO {}",
        "GRANT SELECT,INSERT,UPDATE ON companion_service.employee_credentials TO {}",
        "GRANT SELECT,INSERT,DELETE ON companion_service.employee_sessions TO {}",
        "GRANT SELECT,INSERT ON companion_service.employee_commands TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_managed_schema(connection):
    row = connection.execute(
        "SELECT digest, has_table_privilege('companion_service.employee_sessions','DELETE') "
        "AND has_table_privilege('companion_service.employee_credentials','UPDATE') "
        "AND NOT has_table_privilege('companion_service.employee_commands','UPDATE') AS valid "
        "FROM companion_service.managed_schema WHERE singleton"
    ).fetchone()
    if not row or row["digest"] != DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Employee sign-in schema differs from package")

"""Add personal display preferences without rewriting the installed contact schema or its receipt."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

PERSONAL_SQL = """
CREATE TABLE companion_service.account_personal_schema (
    singleton boolean PRIMARY KEY CHECK(singleton), digest text NOT NULL
);
CREATE TABLE companion_service.account_personal (
    sid text PRIMARY KEY REFERENCES companion_service.account_profiles ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision>1),
    display_name text CHECK (length(display_name) BETWEEN 1 AND 80),
    picture bytea CHECK (octet_length(picture)=49152)
);
CREATE TABLE companion_service.account_personal_events (
    actor_sid text NOT NULL REFERENCES companion_service.principals,
    command_id uuid NOT NULL,
    assertion_id uuid NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint)=32),
    status text NOT NULL CHECK (status IN ('saved','stale_profile')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,command_id)
);
"""
DIGEST = sha256(PERSONAL_SQL.encode()).hexdigest()


def _present(db):
    row = db.execute(
        "SELECT num_nonnulls(to_regclass('companion_service.account_personal_schema'),"
        "to_regclass('companion_service.account_personal'),to_regclass('companion_service.account_personal_events')) "
        "AS objects"
    ).fetchone()
    total = row["objects"] if isinstance(row, dict) else row[0]
    if not total:
        return False
    if total != 3:
        raise EnrollmentMismatch("Incomplete personal profile schema")
    row = db.execute(
        "SELECT count(*)=1 AND bool_and(to_jsonb(m)->'singleton'='true'::jsonb AND "
        "to_jsonb(m)->>'digest'=%s) AS valid FROM companion_service.account_personal_schema m",
        (DIGEST,),
    ).fetchone()
    if not (row["valid"] if isinstance(row, dict) else row[0]):
        raise EnrollmentMismatch("Personal profile schema receipt missing or changed")
    return True


def install_personal(db, runtime_role):
    if _present(db):
        return False
    db.execute(PERSONAL_SQL)
    db.execute("INSERT INTO companion_service.account_personal_schema VALUES(true,%s)", (DIGEST,))
    for statement in (
        "GRANT SELECT ON companion_service.account_personal_schema TO {}",
        "GRANT SELECT,INSERT,UPDATE ON companion_service.account_personal TO {}",
        "GRANT SELECT,INSERT ON companion_service.account_personal_events TO {}",
    ):
        db.execute(sql.SQL(statement).format(sql.Identifier(runtime_role)))
    return True


def verify_personal(db):
    if not _present(db):
        raise EnrollmentMismatch("Missing personal profile schema")
    row = db.execute(
        "SELECT bool_and(has_table_privilege(name,'SELECT') AND "
        "has_table_privilege(name,'INSERT')=can_add AND has_any_column_privilege(name,'UPDATE')=can_edit "
        "AND NOT has_table_privilege(name,'DELETE') AND NOT has_table_privilege(name,'TRUNCATE')) AS valid "
        "FROM (VALUES ('companion_service.account_personal_schema',false,false),"
        "('companion_service.account_personal',true,true),"
        "('companion_service.account_personal_events',true,false)) AS allowed(name,can_add,can_edit)"
    ).fetchone()
    if not (row["valid"] if isinstance(row, dict) else row[0]):
        raise EnrollmentMismatch("Personal profile runtime permissions differ")

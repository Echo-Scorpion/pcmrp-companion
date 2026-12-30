"""Private portraits and uploaded certificates. Existing profile and assessment ledgers stay intact."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.skills_evidence_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_profile_details (
    employee_id text NOT NULL,
    version bigint NOT NULL,
    details jsonb,
    photo_version bigint CHECK (photo_version <= version),
    photo jsonb,
    PRIMARY KEY (employee_id,version),
    FOREIGN KEY (employee_id,version) REFERENCES companion_service.skills_people(employee_id,version),
    FOREIGN KEY (employee_id,photo_version) REFERENCES companion_service.skills_profile_details(employee_id,version),
    CHECK ((photo IS NOT NULL) = coalesce(photo_version=version,false))
);
CREATE TABLE companion_service.skills_cert_chunks (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    upload_id uuid NOT NULL,
    employee_id text NOT NULL,
    skill_id text NOT NULL,
    target_version bigint NOT NULL,
    file jsonb NOT NULL,
    position integer NOT NULL CHECK (position >= 0 AND position % 184320=0),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 184320),
    verified boolean NOT NULL,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_sid,upload_id,position),
    FOREIGN KEY (employee_id,skill_id,target_version)
        REFERENCES companion_service.lean_training(employee_id,skill_id,version)
);
CREATE INDEX skills_cert_received ON companion_service.skills_cert_chunks(actor_sid,received_at);
CREATE TABLE companion_service.skills_certificates (
    employee_id text NOT NULL,
    skill_id text NOT NULL,
    version bigint NOT NULL,
    actor_sid text NOT NULL,
    upload_id uuid NOT NULL,
    last_position integer NOT NULL,
    PRIMARY KEY (employee_id,skill_id,version),
    UNIQUE (actor_sid,upload_id),
    FOREIGN KEY (employee_id,skill_id,version)
        REFERENCES companion_service.lean_training(employee_id,skill_id,version),
    FOREIGN KEY (actor_sid,upload_id,last_position)
        REFERENCES companion_service.skills_cert_chunks(actor_sid,upload_id,position)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_TABLES = ("skills_profile_details", "skills_cert_chunks", "skills_certificates")


def has_skills_evidence(connection):
    row = connection.execute("SELECT to_regclass('companion_service.skills_evidence_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_skills_evidence(connection, runtime_role):
    if has_skills_evidence(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.skills_evidence_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.skills_evidence_schema TO {}").format(role))
    for table in _TABLES:
        connection.execute(
            sql.SQL("GRANT SELECT,INSERT ON companion_service.{} TO {}").format(sql.Identifier(table), role)
        )
    return True


def verify_skills_evidence(connection):
    if not has_skills_evidence(connection):
        return
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.skills_evidence_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.skills_evidence_schema') AND "
        "(t='companion_service.skills_evidence_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("skills_evidence_schema", *_TABLES)],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Skills evidence schema or runtime permissions differ")

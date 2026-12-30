"""Optional, additive Procedures enrollment. Only incomplete transfers can expire."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SOP_SQL = """
CREATE TABLE companion_service.sop_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_staging (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    purpose text NOT NULL CHECK (purpose IN ('instruction', 'evidence')),
    part integer NOT NULL CHECK (part BETWEEN 0 AND 46),
    bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 180000),
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,sha256,purpose,part)
);
CREATE INDEX sop_staging_expiry ON companion_service.sop_staging(uploaded_at);
CREATE TABLE companion_service.sop_media (
    sha256 text PRIMARY KEY CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 8388608)
);
CREATE TABLE companion_service.sop_reviewers (
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    sid text NOT NULL REFERENCES companion_service.principals(sid),
    PRIMARY KEY(procedure_id, revision, sid),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE TABLE companion_service.sop_starts (
    start_id text PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    work jsonb NOT NULL,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE UNIQUE INDEX sop_run_once ON companion_service.lean_records ((details->>'start_id'))
    WHERE details ? 'start_id';
CREATE TABLE companion_service.sop_requests (
    request_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    requester text NOT NULL REFERENCES companion_service.principals(sid),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    assignee text REFERENCES companion_service.principals(sid),
    status text NOT NULL CHECK (status IN ('requested','assigned','completed','declined')),
    title text NOT NULL,
    station text NOT NULL,
    reason text NOT NULL,
    note text,
    procedure_id text,
    revision bigint,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(request_id,version),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE TABLE companion_service.sop_assignments (
    record_id text NOT NULL REFERENCES companion_service.lean_records(record_id),
    version bigint NOT NULL CHECK (version>0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    assignee text NOT NULL REFERENCES companion_service.principals(sid),
    assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(record_id,version)
);
"""

SOP_DIGEST = sha256(SOP_SQL.encode()).hexdigest()
TABLES = ("sop_media", "sop_reviewers", "sop_starts", "sop_requests", "sop_assignments", "sop_staging")


def has_sop_extension(connection):
    return bool(connection.execute("SELECT to_regclass('companion_service.sop_schema') AS name").fetchone()["name"])


def create_sop_extension(connection, runtime_role):
    connection.execute(SOP_SQL)
    connection.execute("INSERT INTO companion_service.sop_schema VALUES (true,1,%s)", (SOP_DIGEST,))
    role = sql.Identifier(runtime_role)
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in TABLES)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    connection.execute(sql.SQL("GRANT DELETE ON companion_service.sop_staging TO {}").format(role))


def verify_sop_extension(connection):
    row = connection.execute("SELECT version,sql_sha256 FROM companion_service.sop_schema WHERE singleton").fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.sop_schema') AND "
        "(t='companion_service.sop_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND "
        "has_table_privilege(t,'DELETE')=(t='companion_service.sop_staging') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("sop_schema", *TABLES)],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != SOP_DIGEST or not rights["allowed"]:
        raise EnrollmentMismatch("Procedure media or review schema or runtime permissions differ")

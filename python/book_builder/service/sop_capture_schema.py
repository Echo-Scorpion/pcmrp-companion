"""Optional staff capture relay. Closed codes retain no images, words, folder or raw ticket."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.sop_capture_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_capture_claims (
    pair_id text PRIMARY KEY CHECK (pair_id ~ '^C[A-F0-9]{24}$'),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    scope_sha256 text NOT NULL CHECK (scope_sha256 ~ '^[a-f0-9]{64}$'),
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (pair_id,actor_sid)
);
CREATE TABLE companion_service.sop_capture_inbox (
    pair_id text PRIMARY KEY,
    actor_sid text NOT NULL UNIQUE,
    ticket_sha256 text NOT NULL UNIQUE CHECK (ticket_sha256 ~ '^[a-f0-9]{64}$'),
    destination jsonb NOT NULL CHECK (jsonb_typeof(destination)='object'),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '15 minutes'),
    FOREIGN KEY (pair_id,actor_sid) REFERENCES companion_service.sop_capture_claims(pair_id,actor_sid)
);
CREATE INDEX sop_capture_expiry ON companion_service.sop_capture_inbox(expires_at);
CREATE TABLE companion_service.sop_capture_parts (
    pair_id text NOT NULL REFERENCES companion_service.sop_capture_inbox(pair_id) ON DELETE CASCADE,
    transfer_id text NOT NULL CHECK (transfer_id ~ '^T[A-F0-9]{24}$'),
    sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 200),
    sha256 text,
    size integer,
    part integer,
    bytes bytea,
    manifest jsonb,
    PRIMARY KEY (pair_id,sequence),
    UNIQUE(pair_id,sha256,part),
    CHECK (
      (manifest IS NULL AND sha256 IS NOT NULL AND sha256 ~ '^[a-f0-9]{64}$' AND size IS NOT NULL
       AND size BETWEEN 1 AND 8388608 AND part IS NOT NULL AND part BETWEEN 0 AND 46
       AND bytes IS NOT NULL AND octet_length(bytes) BETWEEN 1 AND 180000)
      OR (manifest IS NOT NULL AND jsonb_typeof(manifest)='array' AND jsonb_array_length(manifest) BETWEEN 1 AND 40
          AND sha256 IS NULL AND size IS NULL AND part IS NULL AND bytes IS NULL)
    )
);
CREATE UNIQUE INDEX sop_capture_complete ON companion_service.sop_capture_parts(pair_id) WHERE manifest IS NOT NULL;
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_TABLES = ["companion_service.sop_capture_" + name for name in ("schema", "claims", "inbox", "parts")]


def has_sop_capture(connection):
    row = connection.execute("SELECT to_regclass('companion_service.sop_capture_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_sop_capture(connection, runtime_role):
    if has_sop_capture(connection):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.sop_capture_schema VALUES(true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_capture_schema TO {}").format(role))
    connection.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.sop_capture_claims,companion_service.sop_capture_parts TO {}"
        ).format(role)
    )
    connection.execute(sql.SQL("GRANT SELECT,INSERT,DELETE ON companion_service.sop_capture_inbox TO {}").format(role))
    return True


def verify_sop_capture(connection):
    if not has_sop_capture(connection):
        return
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.sop_capture_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.sop_capture_schema') AND "
        "(t='companion_service.sop_capture_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND "
        "has_table_privilege(t,'DELETE')=(t='companion_service.sop_capture_inbox') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_TABLES,),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("SOP capture schema or runtime permissions differ")

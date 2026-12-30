"""Optional immutable site binding for instruction requests, including requests without a procedure."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.sop_site_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL CHECK(sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_request_sites (
    request_id text PRIMARY KEY,
    version bigint NOT NULL DEFAULT 1 CHECK(version=1),
    site text NOT NULL CHECK(length(site) BETWEEN 1 AND 96),
    policy_revision bigint NOT NULL CHECK(policy_revision>0),
    FOREIGN KEY(request_id,version) REFERENCES companion_service.sop_requests(request_id,version)
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()


def has_sop_sites(db):
    return (
        db.execute("SELECT 1 WHERE to_regclass('companion_service.sop_site_schema') IS NOT NULL").fetchone() is not None
    )


def install_sop_sites(connection, runtime_role):
    if has_sop_sites(connection):
        return False
    connection.execute(_SCHEMA)
    connection.execute("INSERT INTO companion_service.sop_site_schema VALUES (true,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_site_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT, INSERT ON companion_service.sop_request_sites TO {}").format(role))
    return True


def verify_sop_sites(connection):
    if not has_sop_sites(connection):
        return
    if not connection.execute(
        "SELECT 1 FROM companion_service.sop_site_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Unexpected procedure site schema")
    for name in ("sop_site_schema", "sop_request_sites"):
        if not connection.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS rel) t WHERE has_table_privilege(rel,'SELECT') "
            "AND has_any_column_privilege(rel,'INSERT')=%s AND has_table_privilege(rel,'INSERT')=%s "
            "AND NOT has_any_column_privilege(rel,'UPDATE') AND NOT has_table_privilege(rel,'DELETE') "
            "AND NOT has_table_privilege(rel,'TRUNCATE')",
            ("companion_service." + name, name == "sop_request_sites", name == "sop_request_sites"),
        ).fetchone():
            raise EnrollmentMismatch("Unexpected procedure site permissions")

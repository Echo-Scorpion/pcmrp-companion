"""Opt-in read-only visitor links. No grants to operational tables or the desktop user."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.sop_posts_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.sop_posts (
    target text NOT NULL,
    version bigint NOT NULL CHECK(version>0),
    token text UNIQUE CHECK(token ~ '^[A-F0-9]{32}$'),
    folder text,
    salt bytea CHECK(octet_length(salt)=16),
    verifier bytea CHECK(octet_length(verifier)=32),
    approved_revision bigint CHECK(approved_revision>0),
    expires_at timestamptz,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(target,version),
    CHECK ((token IS NULL)=(expires_at IS NULL)),
    CHECK ((salt IS NULL)=(verifier IS NULL))
);
CREATE TABLE companion_service.sop_post_visitors (
    token text NOT NULL REFERENCES companion_service.sop_posts(token),
    visitor_hash text NOT NULL CHECK(visitor_hash ~ '^[a-f0-9]{64}$'),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY(token,visitor_hash)
);
CREATE INDEX sop_post_time ON companion_service.sop_post_visitors(expires_at);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()


def available(db):
    return (
        db.execute("SELECT 1 WHERE to_regclass('companion_service.sop_posts_schema') IS NOT NULL").fetchone()
        is not None
    )


def install_posts(db, role):
    if available(db):
        return False
    db.execute(_SCHEMA)
    db.execute("INSERT INTO companion_service.sop_posts_schema VALUES(true,%s)", (_DIGEST,))
    for name, rights in (
        ("sop_posts_schema", "SELECT"),
        ("sop_posts", "SELECT, INSERT"),
        ("sop_post_visitors", "SELECT, INSERT, DELETE"),
    ):
        db.execute(
            sql.SQL("GRANT {} ON companion_service.{} TO {}").format(
                sql.SQL(rights), sql.Identifier(name), sql.Identifier(role)
            )
        )
    return True


def verify_posts(db):
    if not available(db):
        return
    if not db.execute(
        "SELECT 1 FROM companion_service.sop_posts_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Unexpected posted guide schema")
    for name in ("sop_posts_schema", "sop_posts", "sop_post_visitors"):
        if not db.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS rel) t WHERE has_table_privilege(rel,'SELECT') "
            "AND has_table_privilege(rel,'INSERT')=%s AND has_any_column_privilege(rel,'INSERT')=%s "
            "AND NOT has_any_column_privilege(rel,'UPDATE') AND has_table_privilege(rel,'DELETE')=%s "
            "AND NOT has_table_privilege(rel,'TRUNCATE')",
            (
                "companion_service." + name,
                name != "sop_posts_schema",
                name != "sop_posts_schema",
                name == "sop_post_visitors",
            ),
        ).fetchone():
            raise EnrollmentMismatch("Unexpected posted guide permissions")

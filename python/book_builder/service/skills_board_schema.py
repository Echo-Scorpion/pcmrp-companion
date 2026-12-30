"""Optional append-only approval for a single, bounded skills display."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.skills_boards_schema(
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.skills_boards(
    matrix_id text NOT NULL,
    version bigint NOT NULL CHECK(version>0),
    edition bigint CHECK(edition>0),
    token text UNIQUE CHECK(token ~ '^[A-F0-9]{32}$'),
    scope_hash text CHECK(scope_hash ~ '^[a-f0-9]{64}$'),
    names text CHECK(names IN ('initials','full')),
    expires_at timestamptz,
    owner_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(matrix_id,version),
    CHECK ((token IS NULL)=(scope_hash IS NULL) AND (token IS NULL)=(expires_at IS NULL) AND (token IS NULL)=(edition IS NULL) AND (token IS NULL)=(names IS NULL))
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()


def installed(db):
    row = db.execute(
        "SELECT to_regclass('companion_service.skills_boards_schema') AS receipt,to_regclass('companion_service.skills_boards') AS boards"
    ).fetchone()
    receipt, boards = row.values() if isinstance(row, dict) else row
    if bool(receipt) != bool(boards):
        raise EnrollmentMismatch("Incomplete skills board schema")
    return bool(receipt)


def install_boards(db, role):
    if installed(db):
        _check_schema(db)
        return False
    db.execute(_SCHEMA)
    db.execute("INSERT INTO companion_service.skills_boards_schema VALUES (true,%s)", (_DIGEST,))
    for name, access in (("skills_boards_schema", "SELECT"), ("skills_boards", "SELECT, INSERT")):
        db.execute(
            sql.SQL("GRANT {} ON companion_service.{} TO {}").format(
                sql.SQL(access), sql.Identifier(name), sql.Identifier(role)
            )
        )
    return True


def _check_schema(db):
    if not db.execute(
        "SELECT 1 FROM companion_service.skills_boards_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Unexpected skills board schema")


def verify_boards(db):
    if not installed(db):
        return
    _check_schema(db)
    for name in ("skills_boards", "skills_boards_schema"):
        if not db.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS r) t WHERE has_table_privilege(r,'SELECT') "
            "AND has_table_privilege(r,'INSERT')=%s AND has_any_column_privilege(r,'INSERT')=%s "
            "AND NOT has_any_column_privilege(r,'UPDATE') AND NOT has_table_privilege(r,'DELETE') "
            "AND NOT has_table_privilege(r,'TRUNCATE')",
            ("companion_service." + name, name == "skills_boards", name == "skills_boards"),
        ).fetchone():
            raise EnrollmentMismatch("Unexpected skills board permissions")

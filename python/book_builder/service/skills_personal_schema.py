"""Owner-installed individual training links, independent of printed passes and shared desks."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.skills_personal_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_personal_links (
    code text NOT NULL REFERENCES companion_service.skills_assignments,
    version bigint NOT NULL CHECK(version > 0),
    fingerprint text UNIQUE CHECK(fingerprint IS NULL OR fingerprint ~ '^[a-f0-9]{64}$'),
    binding text CHECK(binding IS NULL OR binding ~ '^[a-f0-9]{64}$'),
    granted_by text NOT NULL REFERENCES companion_service.principals,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz,
    CHECK((fingerprint IS NULL)=(binding IS NULL) AND (fingerprint IS NULL)=(expires_at IS NULL)),
    PRIMARY KEY(code,version)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()


def has_personal_links(db):
    row = db.execute(
        "SELECT num_nonnulls(to_regclass('companion_service.skills_personal_schema'),"
        "to_regclass('companion_service.skills_personal_links')) AS objects"
    ).fetchone()
    count = row["objects"] if isinstance(row, dict) else row[0]
    if count not in (0, 2):
        raise EnrollmentMismatch("Incomplete personal training link extension")
    return bool(count)


def _receipt(db):
    row = db.execute(
        "SELECT count(*)=1 AND bool_and(to_jsonb(m)->'singleton'='true'::jsonb "
        "AND to_jsonb(m)->>'digest'=%s) AS valid FROM companion_service.skills_personal_schema m",
        (_DIGEST,),
    ).fetchone()
    if not (row["valid"] if isinstance(row, dict) else row[0]):
        raise EnrollmentMismatch("Personal training link receipt differs")


def install_personal_links(db, runtime_role):
    if has_personal_links(db):
        _receipt(db)
        return False
    db.execute(_SQL)
    db.execute("INSERT INTO companion_service.skills_personal_schema VALUES (true,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.skills_personal_schema TO {}").format(role))
    db.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.skills_personal_links TO {}").format(role))
    return True


def verify_personal_links(db):
    if not has_personal_links(db):
        return
    _receipt(db)
    row = db.execute(
        "SELECT bool_and(has_table_privilege(name,'SELECT') "
        "AND has_any_column_privilege(name,'INSERT')=writable AND has_table_privilege(name,'INSERT')=writable "
        "AND NOT has_any_column_privilege(name,'UPDATE') AND NOT has_table_privilege(name,'DELETE') "
        "AND NOT has_table_privilege(name,'TRUNCATE')) AS valid "
        "FROM (VALUES ('companion_service.skills_personal_schema',false),"
        "('companion_service.skills_personal_links',true)) rights(name,writable)"
    ).fetchone()
    if not row["valid"]:
        raise EnrollmentMismatch("Personal training link permissions differ")

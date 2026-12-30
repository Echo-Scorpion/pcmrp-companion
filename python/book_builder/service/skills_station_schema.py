"""Optional append-only authorization records for shared training stations."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.skills_pass_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_passes (
    subject text NOT NULL CHECK(subject = 'STATION' OR subject ~ '^[A-F0-9]{12}$'),
    version bigint NOT NULL CHECK(version>0),
    fingerprint text UNIQUE CHECK(fingerprint IS NULL OR fingerprint ~ '^[a-f0-9]{64}$'),
    person_version bigint CHECK(person_version>0),
    expires_at timestamptz,
    granted_by text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((fingerprint IS NULL) = (expires_at IS NULL)),
    CHECK (subject='STATION' OR fingerprint IS NULL OR person_version IS NOT NULL),
    PRIMARY KEY(subject,version)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()


def has_skills_station(db):
    row = db.execute("SELECT to_regclass('companion_service.skills_pass_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_skills_station(db, runtime_role):
    if has_skills_station(db):
        return False
    db.execute(_SQL)
    db.execute("INSERT INTO companion_service.skills_pass_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.skills_pass_schema TO {}").format(role))
    db.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.skills_passes TO {}").format(role))
    return True


def verify_skills_station(db):
    if not has_skills_station(db):
        return
    row = db.execute("SELECT version,sql_sha256 FROM companion_service.skills_pass_schema WHERE singleton").fetchone()
    grants = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t='companion_service.skills_passes') AND "
        "(t='companion_service.skills_pass_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service.skills_pass_schema", "companion_service.skills_passes"],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Training station schema or runtime permissions differ")

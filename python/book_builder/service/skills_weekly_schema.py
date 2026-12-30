"""Optional opt-ins and one claim per recipient per local week. No training or personnel data."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.skills_weekly_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_weekly_choices (
    sid text NOT NULL,
    revision bigint NOT NULL,
    PRIMARY KEY(sid,revision),
    FOREIGN KEY(sid,revision) REFERENCES companion_service.task_alert_choices(sid,revision)
);
CREATE TABLE companion_service.skills_weekly_items (
    delivery_id uuid NOT NULL,
    sid text NOT NULL,
    week_of date NOT NULL CHECK (EXTRACT(ISODOW FROM week_of)=1),
    PRIMARY KEY (sid,week_of),
    UNIQUE(delivery_id),
    FOREIGN KEY(delivery_id,sid) REFERENCES companion_service.task_alert_batches(delivery_id,sid)
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.skills_weekly_schema"
_TABLES = ["companion_service.skills_weekly_choices", "companion_service.skills_weekly_items"]


def installed(db):
    row = db.execute("SELECT to_regclass('companion_service.skills_weekly_schema') AS name").fetchone()
    return bool(row["name"] if isinstance(row, dict) else row[0])


def install(db, runtime_role):
    if installed(db):
        return False
    db.execute(_SQL)
    db.execute("INSERT INTO companion_service.skills_weekly_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.skills_weekly_schema TO {}").format(role))
    db.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.skills_weekly_choices,companion_service.skills_weekly_items TO {}"
        ).format(role)
    )
    return True


def verify(db):
    if not installed(db):
        return
    row = db.execute("SELECT version,sql_sha256 FROM companion_service.skills_weekly_schema WHERE singleton").fetchone()
    grants = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, *_TABLES]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Weekly training schema or runtime permissions differ")

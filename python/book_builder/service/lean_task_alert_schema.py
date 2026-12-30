"""Separate, append-only opt-ins and private relay handoffs for Track tasks."""

from hashlib import sha256

from psycopg import sql

from . import skills_weekly_schema, task_topic_schema
from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.task_alert_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.task_alert_choices (
    sid text NOT NULL REFERENCES companion_service.principals(sid),
    revision bigint NOT NULL CHECK (revision>0),
    scope text NOT NULL CHECK (scope IN ('off','mine','team')),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (sid,revision)
);
CREATE TABLE companion_service.task_alert_batches (
    delivery_id uuid PRIMARY KEY,
    sid text NOT NULL,
    revision bigint NOT NULL,
    UNIQUE(delivery_id,sid),
    FOREIGN KEY (sid,revision) REFERENCES companion_service.task_alert_choices(sid,revision)
);
CREATE INDEX task_alert_owner ON companion_service.task_alert_batches(sid,revision);
CREATE TABLE companion_service.task_alert_items (
    delivery_id uuid NOT NULL,
    sid text NOT NULL,
    task_id text NOT NULL,
    due_on date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('missed','held')),
    PRIMARY KEY(sid,task_id,due_on,kind),
    FOREIGN KEY(delivery_id,sid) REFERENCES companion_service.task_alert_batches(delivery_id,sid),
    FOREIGN KEY(task_id,due_on) REFERENCES companion_service.lean_task_dates(task_id,due_on)
);
CREATE INDEX task_alert_members ON companion_service.task_alert_items(delivery_id);
CREATE TABLE companion_service.task_alert_attempts (
    delivery_id uuid NOT NULL REFERENCES companion_service.task_alert_batches(delivery_id),
    attempt integer NOT NULL CHECK (attempt>0),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(delivery_id,attempt)
);
CREATE TABLE companion_service.task_alert_acceptances (
    delivery_id uuid PRIMARY KEY REFERENCES companion_service.task_alert_batches(delivery_id),
    accepted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.task_alert_schema"
_NAMES = ("choices", "batches", "items", "attempts", "acceptances")
_TABLES = ["companion_service.task_alert_" + name for name in _NAMES]


def has_task_alerts(db):
    row = db.execute("SELECT to_regclass('companion_service.task_alert_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_task_alerts(connection, runtime_role):
    if has_task_alerts(connection):
        topics = task_topic_schema.install(connection, runtime_role)
        weekly = skills_weekly_schema.install(connection, runtime_role)
        return topics or weekly
    # Existing Procedures installations can predate Track tasks. The owner's
    # normal upgrade installs task dates before this optional dependent schema.
    prior = connection.execute("SELECT to_regclass('companion_service.lean_task_schema') AS name").fetchone()
    if not (prior["name"] if isinstance(prior, dict) else prior[0]):
        return False
    connection.execute(_SQL)
    connection.execute("INSERT INTO companion_service.task_alert_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    tables = sql.SQL(",").join(sql.Identifier("companion_service", "task_alert_" + name) for name in _NAMES)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.task_alert_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    task_topic_schema.install(connection, runtime_role)
    skills_weekly_schema.install(connection, runtime_role)
    return True


def verify_task_alerts(connection):
    if not has_task_alerts(connection):
        return
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.task_alert_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, *_TABLES]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Task alert schema or runtime permissions differ")
    task_topic_schema.verify(connection)
    skills_weekly_schema.verify(connection)

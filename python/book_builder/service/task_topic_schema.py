"""Add optional private topic choices and receipts without changing existing task digests."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SQL = """
CREATE TABLE companion_service.task_topic_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.task_topic_choices (
    sid text NOT NULL,
    revision bigint NOT NULL,
    topic text NOT NULL CHECK (topic IN ('approvals','returns','reviews','training_due','training_expired')),
    training_link text CHECK (training_link ~ '^[a-f0-9]{64}$'),
    CHECK ((topic IN ('training_due','training_expired')) = (training_link IS NOT NULL)),
    PRIMARY KEY(sid,revision,topic),
    FOREIGN KEY(sid,revision) REFERENCES companion_service.task_alert_choices(sid,revision)
);
CREATE TABLE companion_service.task_topic_items (
    delivery_id uuid NOT NULL,
    sid text NOT NULL,
    source_token text NOT NULL CHECK (source_token ~ '^[a-f0-9]{64}$'),
    due_on date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('approvals','returns','reviews','training_due','training_expired')),
    PRIMARY KEY (sid,source_token,due_on,kind),
    FOREIGN KEY(delivery_id,sid) REFERENCES companion_service.task_alert_batches(delivery_id,sid)
);
CREATE INDEX task_topic_members ON companion_service.task_topic_items(delivery_id);
"""
_DIGEST = sha256(_SQL.encode()).hexdigest()
_MARKER = "companion_service.task_topic_schema"
_TABLES = ["companion_service.task_topic_choices", "companion_service.task_topic_items"]

# Preserve the original enrollment receipt, opt-ins and reserved deliveries.
# Only the owner can expand the two topic checks, together in one transaction.
_FEEDBACK_SQL = """
ALTER TABLE companion_service.task_topic_choices
    DROP CONSTRAINT task_topic_choices_topic_check,
    ADD CONSTRAINT task_topic_choices_with_feedback CHECK (
        topic IN ('approvals','returns','reviews','feedback','training_due','training_expired'));
ALTER TABLE companion_service.task_topic_items
    DROP CONSTRAINT task_topic_items_kind_check,
    ADD CONSTRAINT task_topic_items_with_feedback CHECK (
        kind IN ('approvals','returns','reviews','feedback','training_due','training_expired'));
"""


def installed(db):
    row = db.execute("SELECT to_regclass('companion_service.task_topic_schema') AS name").fetchone()
    return bool(row["name"] if isinstance(row, dict) else row[0])


def has_feedback(db):
    rows = db.execute(
        """
        SELECT c.conname FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a
        ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
        WHERE c.contype='c' AND c.convalidated AND (
            (c.conrelid='companion_service.task_topic_choices'::regclass AND a.attname='topic'
             AND c.conname IN ('task_topic_choices_topic_check','task_topic_choices_with_feedback')) OR
            (c.conrelid='companion_service.task_topic_items'::regclass AND a.attname='kind'
             AND c.conname IN ('task_topic_items_kind_check','task_topic_items_with_feedback')))
        """
    )
    names = {row["conname"] if isinstance(row, dict) else row[0] for row in rows}
    if names == {"task_topic_choices_with_feedback", "task_topic_items_with_feedback"}:
        return True
    if names == {"task_topic_choices_topic_check", "task_topic_items_kind_check"}:
        return False
    raise EnrollmentMismatch("Task topic choice and delivery checks differ")


def install(db, runtime_role):
    if installed(db):
        if not db.execute(
            "SELECT 1 FROM companion_service.task_topic_schema WHERE singleton AND version=1 AND sql_sha256=%s",
            (_DIGEST,),
        ).fetchone():
            raise EnrollmentMismatch("Task topic schema receipt differs")
        if has_feedback(db):
            return False
        db.execute(_FEEDBACK_SQL)
        return True
    db.execute(_SQL)
    db.execute(_FEEDBACK_SQL)
    db.execute("INSERT INTO companion_service.task_topic_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.task_topic_schema TO {}").format(role))
    db.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.task_topic_choices,companion_service.task_topic_items TO {}"
        ).format(role)
    )
    return True


def verify(db):
    if not installed(db):
        return
    row = db.execute("SELECT version,sql_sha256 FROM companion_service.task_topic_schema WHERE singleton").fetchone()
    grants = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>%s) AND (t=%s OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (_MARKER, _MARKER, [_MARKER, *_TABLES]),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Task topic schema or runtime permissions differ")
    has_feedback(db)

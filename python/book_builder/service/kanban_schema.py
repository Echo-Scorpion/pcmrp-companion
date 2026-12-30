"""Owner-installed Kanban extension. Existing publications, labels and requests stay intact."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch
from .kanban_reorder_schema import install_reorders, verify_reorders

KANBAN_SQL = """
CREATE TABLE companion_service.kanban_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.kanban_settings (
    revision bigint PRIMARY KEY CHECK (revision > 0),
    policy jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE companion_service.kanban_submissions (
    submission bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    card_id text NOT NULL,
    base_version bigint NOT NULL CHECK (base_version >= 0),
    card jsonb NOT NULL,
    note text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX kanban_by_card ON companion_service.kanban_submissions(card_id, submission DESC);
CREATE TABLE companion_service.kanban_decisions (
    submission bigint PRIMARY KEY REFERENCES companion_service.kanban_submissions,
    decision text NOT NULL CHECK (decision IN ('approve','return','withdraw')),
    note text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE companion_service.kanban_publications (
    card_id text NOT NULL,
    version bigint NOT NULL,
    note text,
    tags text[] NOT NULL,
    submission bigint UNIQUE REFERENCES companion_service.kanban_decisions,
    PRIMARY KEY(card_id, version),
    FOREIGN KEY(card_id,version) REFERENCES companion_service.lean_cards(card_id,version)
);
CREATE TABLE companion_service.kanban_prints (
    print_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    card_id text NOT NULL,
    version bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('queue','unqueue','printed','place')),
    status text NOT NULL CHECK (status IN ('due','queued','printed','placed')),
    size text,
    layout text,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(card_id,version) REFERENCES companion_service.lean_cards(card_id,version)
);
CREATE INDEX kanban_print_log ON companion_service.kanban_prints(card_id,version,print_id DESC);
"""
KANBAN_DIGEST = sha256(KANBAN_SQL.encode("utf-8")).hexdigest()
_TABLES = (
    "kanban_settings",
    "kanban_submissions",
    "kanban_decisions",
    "kanban_publications",
    "kanban_prints",
)


def install_kanban(connection, runtime_role):
    exists = connection.execute("SELECT 1 WHERE to_regclass('companion_service.kanban_schema') IS NOT NULL").fetchone()
    if exists:
        return install_reorders(connection, runtime_role)
    connection.execute(KANBAN_SQL)
    connection.execute("INSERT INTO companion_service.kanban_schema VALUES (true,%s)", (KANBAN_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.kanban_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    install_reorders(connection, runtime_role)
    return True


def verify_kanban(connection):
    receipt = connection.execute("SELECT sql_sha256 FROM companion_service.kanban_schema WHERE singleton").fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.kanban_schema') AND "
        "(t='companion_service.kanban_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE,TRUNCATE')) AS valid "
        "FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("kanban_schema", *_TABLES)],),
    ).fetchone()
    if not receipt or receipt["sql_sha256"] != KANBAN_DIGEST or not rights["valid"]:
        raise EnrollmentMismatch("Kanban publication, approval or print history permissions differ")
    verify_reorders(connection)

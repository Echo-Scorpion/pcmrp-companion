"""Additive enrollment for append-only shop records. No permissions on stock, orders or users."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

LEAN_SQL = """
CREATE TABLE companion_service.lean_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.lean_commands (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
    receipt jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,command_id)
);
CREATE TABLE companion_service.lean_cards (
    card_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    part_number text NOT NULL,
    retired boolean NOT NULL,
    search_key text NOT NULL,
    card jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(card_id,version)
);
CREATE INDEX lean_cards_part ON companion_service.lean_cards(part_number, card_id, version DESC);
CREATE TABLE companion_service.lean_labels (
    card_id text NOT NULL,
    version bigint NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(card_id,version),
    FOREIGN KEY(card_id,version) REFERENCES companion_service.lean_cards(card_id,version)
);
CREATE TABLE companion_service.lean_refills (
    card_id text NOT NULL,
    version bigint NOT NULL,
    event bigint NOT NULL CHECK (event>0),
    state text NOT NULL CHECK (state IN ('requested','reordered','refilled','cancelled')),
    details jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(card_id,version,event),
    FOREIGN KEY(card_id,version) REFERENCES companion_service.lean_cards(card_id,version)
);
CREATE TABLE companion_service.lean_procedures (
    procedure_id text NOT NULL,
    revision bigint NOT NULL CHECK (revision>0),
    search_key text NOT NULL,
    part_number text,
    operation text,
    content jsonb NOT NULL,
    summary jsonb NOT NULL,
    reverify boolean NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(procedure_id,revision)
);
CREATE TABLE companion_service.lean_reviews (
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal IN (1,2)),
    outcome text NOT NULL CHECK (outcome IN ('approved','reviewing','returned')),
    note text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(procedure_id,revision,ordinal),
    UNIQUE(procedure_id,revision,actor_sid),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE UNIQUE INDEX lean_review_decisions ON companion_service.lean_reviews(procedure_id,revision)
    WHERE outcome <> 'reviewing';
CREATE TABLE companion_service.lean_records (
    record_id text PRIMARY KEY,
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('read','feedback','run')),
    job text,
    operation text,
    details jsonb NOT NULL,
    held boolean NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE INDEX lean_record_history ON companion_service.lean_records(procedure_id,recorded_at DESC,record_id);
CREATE INDEX lean_operation_holds ON companion_service.lean_records(procedure_id,job,operation) WHERE held;
CREATE TABLE companion_service.lean_resolutions (
    record_id text PRIMARY KEY REFERENCES companion_service.lean_records(record_id),
    resolution text NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    resolved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE companion_service.lean_training (
    employee_id text NOT NULL,
    skill_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    search_key text NOT NULL,
    target jsonb NOT NULL,
    assessment jsonb,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(employee_id,skill_id,version)
);
CREATE INDEX lean_last_assessment ON companion_service.lean_training(employee_id,skill_id,version DESC)
    WHERE assessment IS NOT NULL;
"""

LEAN_DIGEST = sha256(LEAN_SQL.encode("utf-8")).hexdigest()
TABLES = (
    "lean_commands",
    "lean_cards",
    "lean_labels",
    "lean_refills",
    "lean_procedures",
    "lean_reviews",
    "lean_records",
    "lean_resolutions",
    "lean_training",
)


def create_lean_extension(connection, runtime_role):
    connection.execute(LEAN_SQL)
    connection.execute("INSERT INTO companion_service.lean_schema VALUES (true,1,%s)", (LEAN_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.lean_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))


def verify_lean_extension(connection):
    row = connection.execute("SELECT version,sql_sha256 FROM companion_service.lean_schema WHERE singleton").fetchone()
    valid = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.lean_schema') AND "
        "(t='companion_service.lean_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("lean_schema", *TABLES)],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != LEAN_DIGEST or not valid["allowed"]:
        raise EnrollmentMismatch("Production card, procedure or training schema or runtime permissions differ")

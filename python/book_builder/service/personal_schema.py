"""Owner-installed, append-only personal settings and private suggestion history."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

PREVIOUS_PERSONAL_SQL = """
CREATE TABLE companion_service.personal_settings_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.suggestion_reviews (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    suggestion_id bigint NOT NULL REFERENCES companion_service.suggestions(suggestion_id),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid,
    request jsonb,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    state text NOT NULL CHECK (state IN ('received','reviewing','resolved')),
    sender_visible boolean NOT NULL,
    reply text CHECK (length(reply) BETWEEN 1 AND 800),
    internal_note text CHECK (length(internal_note) BETWEEN 1 AND 800),
    linked_to bigint REFERENCES companion_service.suggestions(suggestion_id),
    CHECK (linked_to IS NULL OR linked_to <> suggestion_id),
    CHECK ((command_id IS NOT NULL AND request IS NOT NULL)
        OR (command_id IS NULL AND request IS NULL AND linked_to IS NOT NULL AND sender_visible
            AND reply IS NULL AND internal_note IS NULL)),
    UNIQUE (actor_sid,command_id)
);
CREATE INDEX suggestion_history ON companion_service.suggestion_reviews(suggestion_id,revision DESC);
CREATE INDEX suggestion_updates ON companion_service.suggestion_reviews(suggestion_id,revision DESC)
    WHERE sender_visible;
CREATE INDEX suggestion_links ON companion_service.suggestion_reviews(linked_to,suggestion_id)
    WHERE linked_to IS NOT NULL;
CREATE INDEX suggestions_by_sender ON companion_service.suggestions(actor_sid,suggestion_id DESC);
CREATE TABLE companion_service.personal_menus (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    expected_revision bigint,
    layout text CHECK (layout IN ('side','compact','top')),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_sid,command_id)
);
CREATE INDEX personal_menus_by_actor ON companion_service.personal_menus(actor_sid,revision DESC);
"""
PREVIOUS_PERSONAL_DIGEST = sha256(PREVIOUS_PERSONAL_SQL.encode()).hexdigest()
OUTCOME_SQL = """
ALTER TABLE companion_service.suggestion_reviews
    DROP CONSTRAINT suggestion_reviews_state_check,
    ADD CONSTRAINT suggestion_reviews_state_check
    CHECK (state IN ('received','reviewing','resolved','in_progress','complete','not_doing'));
"""
PERSONAL_SQL = PREVIOUS_PERSONAL_SQL + OUTCOME_SQL
PERSONAL_DIGEST = sha256(PERSONAL_SQL.encode()).hexdigest()


def supports_outcomes(connection):
    row = connection.execute(
        "SELECT sql_sha256 FROM companion_service.personal_settings_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] not in (PERSONAL_DIGEST, PREVIOUS_PERSONAL_DIGEST):
        raise EnrollmentMismatch("Personal settings schema differs")
    return row["sql_sha256"] == PERSONAL_DIGEST


def install_suggestion_outcomes(connection):
    """Only the enrolled owner can extend the existing constraint. Keep every earlier review intact."""
    if supports_outcomes(connection):
        return False
    connection.execute(OUTCOME_SQL)
    connection.execute(
        "UPDATE companion_service.personal_settings_schema SET sql_sha256=%s WHERE singleton", (PERSONAL_DIGEST,)
    )
    return True


def has_personal_settings(connection):
    return connection.execute(
        "SELECT to_regclass('companion_service.personal_settings_schema') IS NOT NULL AS installed"
    ).fetchone()["installed"]


def create_personal_settings(connection, runtime_role):
    connection.execute(PERSONAL_SQL)
    connection.execute("INSERT INTO companion_service.personal_settings_schema VALUES (true,%s)", (PERSONAL_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.personal_settings_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.suggestion_reviews,companion_service.personal_menus TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_personal_settings(connection):
    supports_outcomes(connection)  # Both the previous and current owner receipts can still serve existing states.
    for table in ("companion_service.suggestion_reviews", "companion_service.personal_menus"):
        rights = connection.execute(
            "SELECT has_table_privilege(%s,'SELECT') AND has_table_privilege(%s,'INSERT') "
            "AND NOT has_any_column_privilege(%s,'UPDATE') AND NOT has_table_privilege(%s,'DELETE') "
            "AND NOT has_table_privilege(%s,'TRUNCATE') AS valid",
            (table,) * 5,
        ).fetchone()
        if not rights["valid"]:
            raise EnrollmentMismatch("Personal settings runtime permissions differ")

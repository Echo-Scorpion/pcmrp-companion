"""Private handovers are immutable and outside printed and exported instruction content."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_HANDOFF_SQL = """
CREATE TABLE companion_service.sop_handoff_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.sop_handoffs (
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    contributors text[] NOT NULL CHECK (cardinality(contributors) BETWEEN 0 AND 8),
    note text CHECK (cardinality(contributors)>0 AND length(note) BETWEEN 1 AND 1200),
    stages text[] NOT NULL CHECK (cardinality(stages) IN (0,2)),
    CHECK (cardinality(contributors)>0 OR cardinality(stages)>0),
    PRIMARY KEY (procedure_id,revision),
    FOREIGN KEY (procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
"""
_DIGEST = sha256(_HANDOFF_SQL.encode()).hexdigest()

# Keep the original enrollment receipt and all historical handovers. The
# original check evaluates FALSE AND NULL for an ordered review without a
# separate invitation. A note is only addressed to invited contributors.
_OPTIONAL_NOTE = """
ALTER TABLE companion_service.sop_handoffs
    DROP CONSTRAINT sop_handoffs_check,
    ADD CONSTRAINT sop_handoffs_optional_note CHECK (
        note IS NULL OR (cardinality(contributors)>0 AND length(note) BETWEEN 1 AND 1200)
    )
"""


def has_optional_note(db):
    return (
        db.execute(
            "SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='companion_service.sop_handoffs'::regclass "
            "AND conname='sop_handoffs_optional_note' AND contype='c' AND convalidated"
        ).fetchone()
        is not None
    )


def _install_optional_note(db):
    if has_optional_note(db):
        return False
    if (
        not db.execute(
            "SELECT 1 FROM companion_service.sop_handoff_schema WHERE singleton AND version=1 AND sql_sha256=%s",
            (_DIGEST,),
        ).fetchone()
        or not db.execute(
            "SELECT 1 FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a "
            "ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) WHERE c.conrelid='companion_service.sop_handoffs'::regclass "
            "AND c.conname='sop_handoffs_check' AND c.contype='c' AND c.convalidated AND a.attname='note'"
        ).fetchone()
    ):
        raise EnrollmentMismatch("Unexpected instruction handover note constraint")
    db.execute(_OPTIONAL_NOTE)
    return True


def has_sop_handoff(db):
    row = db.execute("SELECT to_regclass('companion_service.sop_handoff_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_sop_handoff(connection, runtime_role):
    if has_sop_handoff(connection):
        return _install_optional_note(connection)
    connection.execute(_HANDOFF_SQL)
    connection.execute("INSERT INTO companion_service.sop_handoff_schema VALUES (true,1,%s)", (_DIGEST,))
    _install_optional_note(connection)
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_handoff_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.sop_handoffs TO {}").format(role))
    return True


def verify_sop_handoff(connection):
    if not has_sop_handoff(connection):
        return  # Existing procedure work continues before an owner installs this optional extension.
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.sop_handoff_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t='companion_service.sop_handoffs') AND "
        "(t='companion_service.sop_handoff_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service.sop_handoff_schema", "companion_service.sop_handoffs"],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Instruction handover schema or runtime permissions differ")

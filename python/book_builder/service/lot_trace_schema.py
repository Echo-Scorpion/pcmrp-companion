"""Only an enrolled database owner may retain a source export. The service can only read it."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

TRACE_SQL = """
CREATE TABLE companion_service.lot_trace_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.inventory_lot_exports (
    generation_id text NOT NULL REFERENCES companion_service.source_generations,
    part_number text NOT NULL,
    evidence bytea NOT NULL CHECK (octet_length(evidence) BETWEEN 1 AND 1048576),
    evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (generation_id,part_number)
);
"""
TRACE_DIGEST = sha256(TRACE_SQL.encode("utf-8")).hexdigest()


def install_lot_trace(connection, runtime_role):
    if connection.execute("SELECT 1 WHERE to_regclass('companion_service.lot_trace_schema') IS NOT NULL").fetchone():
        return False
    connection.execute(TRACE_SQL)
    connection.execute("INSERT INTO companion_service.lot_trace_schema VALUES (true,%s)", (TRACE_DIGEST,))
    connection.execute(
        sql.SQL("GRANT SELECT ON companion_service.lot_trace_schema,companion_service.inventory_lot_exports TO {}").format(
            sql.Identifier(runtime_role)
        )
    )
    return True


def verify_lot_trace(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.inventory_lot_exports','SELECT') "
        "AND NOT has_any_column_privilege('companion_service.inventory_lot_exports','INSERT,UPDATE') "
        "AND NOT has_table_privilege('companion_service.inventory_lot_exports','DELETE,TRUNCATE') AS valid "
        "FROM companion_service.lot_trace_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != TRACE_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Lot evidence schema or runtime permissions differ")

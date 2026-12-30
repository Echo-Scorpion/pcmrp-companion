"""Immutable audit PDFs reference the exact final signature, never a physical placement."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_SCHEMA = """
CREATE TABLE companion_service.sop_approval_pdf_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    version smallint NOT NULL CHECK(version=1),
    sql_sha256 text NOT NULL CHECK(sql_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE companion_service.sop_approval_pdfs (
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    ordinal integer NOT NULL,
    language text NOT NULL,
    volume integer NOT NULL CHECK(volume > 0),
    pages integer NOT NULL CHECK(pages BETWEEN 1 AND 64),
    sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
    source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
    bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 8388608),
    PRIMARY KEY(procedure_id,revision,language,volume),
    FOREIGN KEY(procedure_id,revision,ordinal)
        REFERENCES companion_service.lean_reviews(procedure_id,revision,ordinal)
);
"""
_DIGEST = sha256(_SCHEMA.encode()).hexdigest()
_TABLES = ("sop_approval_pdfs",)


def has_approval_pdfs(db):
    row = db.execute("SELECT to_regclass('companion_service.sop_approval_pdf_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def install_approval_pdfs(connection, runtime_role):
    if has_approval_pdfs(connection):
        return False
    connection.execute(_SCHEMA)
    connection.execute("INSERT INTO companion_service.sop_approval_pdf_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.sop_approval_pdf_schema TO {}").format(role))
    tables = sql.SQL(",").join(sql.Identifier("companion_service", name) for name in _TABLES)
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(tables, role))
    return True


def verify_approval_pdfs(connection):
    if not has_approval_pdfs(connection):
        return  # Older installations have approval history but no stored approval PDFs.
    stamp = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.sop_approval_pdf_schema WHERE singleton"
    ).fetchone()
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.sop_approval_pdf_schema') AND "
        "(t='companion_service.sop_approval_pdf_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service." + name for name in ("sop_approval_pdf_schema", *_TABLES)],),
    ).fetchone()
    if not stamp or stamp["version"] != 1 or stamp["sql_sha256"] != _DIGEST or not rights["allowed"]:
        raise EnrollmentMismatch("Unexpected procedure approval PDF schema")

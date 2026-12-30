"""An append-only scope per approved revision. A label or link cannot escape by getting a new revision."""

from hashlib import sha256
from unicodedata import normalize

from psycopg import sql
from psycopg.rows import dict_row

from .database import EnrollmentMismatch

_TABLES = """
CREATE TABLE companion_service.sop_read_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL CHECK(sql_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE companion_service.sop_read_rules (
    revision bigint PRIMARY KEY CHECK(revision>0),
    policy jsonb NOT NULL,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    reason text NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE companion_service.sop_read_subjects (
    procedure_id text NOT NULL,
    revision bigint NOT NULL,
    selectors text[] NOT NULL,
    children text[] NOT NULL,
    PRIMARY KEY(procedure_id,revision),
    FOREIGN KEY(procedure_id,revision) REFERENCES companion_service.lean_procedures(procedure_id,revision)
);
CREATE INDEX sop_read_selectors ON companion_service.sop_read_subjects USING gin(selectors);
CREATE INDEX sop_read_children ON companion_service.sop_read_subjects USING gin(children);
"""
_RECEIPT = sha256(_TABLES.encode()).hexdigest()
_INSERT = (
    "INSERT INTO companion_service.sop_read_subjects(procedure_id,revision,selectors,children) VALUES (%s,%s,%s,%s)"
)


def normalized(text):
    return normalize("NFC", text.strip().casefold())


def path(value):
    return "/".join(normalized(part) for part in value.split("/") if part.strip())


def selectors(tags, folders):
    return sorted({"tag:" + normalized(t) for t in tags} | {"folder:" + path(f) for f in folders})


def subject_keys(tags, folder):
    parts = path(folder).split("/") if folder else []
    groups = ("/".join(parts[:end]) for end in range(1, len(parts) + 1))
    return selectors(tags, groups)


def _entry(key, version, tags, folder, links):
    return key, int(version), subject_keys(tags, folder), sorted(set(links))


def publish_scope(db, content, revision):
    links = (step.link.procedure_id for step in content.steps if step.link)
    db.execute(_INSERT, _entry(content.procedure_id, revision, content.tags, content.folder, links))


def install_sop_rules(db, runtime_role):
    if db.execute("SELECT 1 WHERE to_regclass('companion_service.sop_read_schema') IS NOT NULL").fetchone():
        return False
    db.execute(_TABLES)
    db.execute("INSERT INTO companion_service.sop_read_schema VALUES(true,%s)", (_RECEIPT,))
    role = sql.Identifier(runtime_role)
    db.execute(sql.SQL("GRANT SELECT ON companion_service.sop_read_schema TO {}").format(role))
    db.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.sop_read_rules,companion_service.sop_read_subjects TO {}"
        ).format(role)
    )
    # Existing approvals predate the new index. Backfill lightweight metadata,
    # including every earlier release referenced by a job, without copying images.
    with db.cursor(row_factory=dict_row) as source, db.cursor() as batch:
        rows = source.execute(
            "SELECT p.procedure_id,p.revision,p.summary->'tags' AS tags,p.summary->>'folder' AS folder,"
            "ARRAY(SELECT step->'link'->>'procedure_id' FROM jsonb_array_elements(p.content->'steps') step "
            "WHERE step->'link'->>'procedure_id' IS NOT NULL) AS children FROM companion_service.lean_procedures p "
            "JOIN companion_service.lean_reviews r USING(procedure_id,revision) WHERE r.outcome='approved'"
        )
        batch.executemany(
            _INSERT,
            (_entry(r["procedure_id"], r["revision"], r["tags"] or (), r["folder"], r["children"]) for r in rows),
        )
    return True


def verify_sop_rules(db):
    with db.cursor(row_factory=dict_row) as cursor:
        _verify(cursor)


def _verify(db):
    schema = db.execute("SELECT sql_sha256 FROM companion_service.sop_read_schema WHERE singleton").fetchone()
    access = db.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t<>'companion_service.sop_read_schema') AND "
        "(t='companion_service.sop_read_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') "
        "AND NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service.sop_read_" + s for s in ("schema", "rules", "subjects")],),
    ).fetchone()
    missing = db.execute(
        "SELECT 1 FROM companion_service.lean_reviews r LEFT JOIN companion_service.sop_read_subjects s "
        "USING(procedure_id, revision) WHERE r.outcome='approved' AND s.procedure_id IS NULL LIMIT 1"
    ).fetchone()
    if not schema or schema["sql_sha256"] != _RECEIPT or not access["allowed"] or missing:
        raise EnrollmentMismatch("Procedure rules, approval inventory or runtime permissions differ")

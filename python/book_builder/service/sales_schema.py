"""Sales commitments and eligibility history belong exclusively to Companion."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SALES_SQL = """
CREATE TABLE companion_service.sales_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.sales_orders (
    order_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid)
);
CREATE TABLE companion_service.sales_revisions (
    order_id bigint NOT NULL REFERENCES companion_service.sales_orders,
    revision bigint NOT NULL CHECK (revision > 0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text NOT NULL,
    assertion_id uuid NOT NULL,
    command_id uuid NOT NULL,
    input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    action text NOT NULL CHECK (action IN ('save','duplicate','confirm','hold','resume','amend','fulfill','cancel')),
    reason text NOT NULL,
    status text NOT NULL CHECK (status IN ('draft','open','held','fulfilled','cancelled')),
    reference_keys text[] NOT NULL,
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
    PRIMARY KEY (order_id,revision),
    UNIQUE (actor_sid,command_id),
    CHECK (action IN ('save','duplicate') OR length(trim(reason)) > 0)
);
CREATE INDEX sales_duplicate_references ON companion_service.sales_revisions USING gin(reference_keys);
CREATE VIEW companion_service.sales_current AS
    SELECT r.* FROM companion_service.sales_orders o
    CROSS JOIN LATERAL (
        SELECT * FROM companion_service.sales_revisions
        WHERE order_id=o.order_id ORDER BY revision DESC LIMIT 1
    ) r;
CREATE TABLE companion_service.sales_checks (
    order_id bigint NOT NULL,
    revision bigint NOT NULL,
    generation_id text NOT NULL REFERENCES companion_service.source_generations(generation_id),
    blocked jsonb NOT NULL CHECK (jsonb_typeof(blocked)='object'),
    PRIMARY KEY (order_id, revision, generation_id),
    FOREIGN KEY (order_id,revision) REFERENCES companion_service.sales_revisions
);
"""
SALES_DIGEST = sha256(SALES_SQL.encode()).hexdigest()


def create_sales_extension(connection, runtime_role):
    connection.execute(SALES_SQL)
    connection.execute("INSERT INTO companion_service.sales_schema VALUES (true,%s)", (SALES_DIGEST,))
    role = sql.Identifier(runtime_role)
    for grant in (
        "GRANT SELECT ON companion_service.sales_schema, companion_service.sales_current TO {}",
        "GRANT SELECT,INSERT ON companion_service.sales_orders, companion_service.sales_revisions,"
        " companion_service.sales_checks TO {}",
    ):
        connection.execute(sql.SQL(grant).format(role))


def verify_sales_extension(connection):
    row = connection.execute("SELECT sql_sha256 FROM companion_service.sales_schema WHERE singleton").fetchone()
    if not row or row["sql_sha256"] != SALES_DIGEST:
        raise EnrollmentMismatch("Sales order schema differs from its package")
    for name in ("sales_schema", "sales_current", "sales_orders", "sales_revisions", "sales_checks"):
        privilege = connection.execute(
            "SELECT has_table_privilege(%s,'SELECT') AND has_table_privilege(%s,'INSERT')=%s "
            "AND NOT has_any_column_privilege(%s,'UPDATE') AND NOT has_table_privilege(%s,'DELETE,TRUNCATE') AS valid",
            ("companion_service." + name,) * 2
            + (name not in ("sales_schema", "sales_current"),)
            + ("companion_service." + name,) * 2,
        ).fetchone()
        if not privilege["valid"]:
            raise EnrollmentMismatch("Sales order runtime permissions differ")

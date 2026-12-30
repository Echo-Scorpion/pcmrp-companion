"""Immutable purchase history. A draft never writes to inventory, supply or supplier records."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

ORDER_SQL = """
CREATE TABLE companion_service.order_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.purchase_orders (
    order_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid)
);
CREATE TABLE companion_service.purchase_revisions (
    order_id bigint NOT NULL REFERENCES companion_service.purchase_orders,
    revision bigint NOT NULL CHECK (revision>0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    actor_name text NOT NULL,
    action text NOT NULL,
    reason text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL,
    document jsonb NOT NULL CHECK (jsonb_typeof(document)='object'),
    issued_revision bigint,
    po_number text,
    intent jsonb CHECK (jsonb_typeof(intent)='object'),
    evidence jsonb CHECK (jsonb_typeof(evidence)='object'),
    previous_operation_id uuid,
    command_id uuid,
    input_sha256 text,
    PRIMARY KEY (order_id,revision),
    FOREIGN KEY (order_id,issued_revision) REFERENCES companion_service.purchase_revisions(order_id,revision),
    UNIQUE (actor_sid,command_id),
    CHECK ((command_id IS NULL)=(input_sha256 IS NULL)),
    CHECK ((issued_revision IS NULL)=(po_number IS NULL))
);
CREATE INDEX purchase_revisions_part_index ON companion_service.purchase_revisions
    USING gin ((document->'lines') jsonb_path_ops);
CREATE INDEX purchase_revisions_number_index ON companion_service.purchase_revisions (po_number)
    WHERE po_number IS NOT NULL;
-- Every occurrence refers to the same immutable proposal. The derived latest state
-- can be rebuilt from the ledger and never relies on a mutable pointer.
CREATE VIEW companion_service.purchase_current AS
    SELECT version.* FROM companion_service.purchase_orders p
    CROSS JOIN LATERAL (
        SELECT * FROM companion_service.purchase_revisions r
        WHERE r.order_id=p.order_id ORDER BY revision DESC LIMIT 1
    ) version;
"""
ORDER_DIGEST = sha256(ORDER_SQL.encode()).hexdigest()
TABLES = ("purchase_orders", "purchase_revisions")


def create_orders_extension(connection, runtime_role):
    connection.execute(ORDER_SQL)
    connection.execute("INSERT INTO companion_service.order_schema VALUES (true,%s)", (ORDER_DIGEST,))
    role = sql.Identifier(runtime_role)
    for statement in (
        "GRANT SELECT ON companion_service.order_schema,companion_service.purchase_current TO {}",
        "GRANT SELECT,INSERT ON companion_service.purchase_orders,companion_service.purchase_revisions TO {}",
    ):
        connection.execute(sql.SQL(statement).format(role))


def verify_orders_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_table_privilege('companion_service.purchase_current','SELECT') AND "
        "NOT has_table_privilege('companion_service.order_schema','INSERT,UPDATE,DELETE,TRUNCATE') AS valid "
        "FROM companion_service.order_schema WHERE singleton"
    ).fetchone()
    if not row or row["sql_sha256"] != ORDER_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Purchase order schema or projection rights differ")
    for table in TABLES:
        grants = connection.execute(
            "SELECT has_table_privilege(%s,'SELECT') AND has_table_privilege(%s,'INSERT') AND "
            "NOT has_table_privilege(%s,'UPDATE,DELETE,TRUNCATE') AS valid",
            ("companion_service." + table,) * 3,
        ).fetchone()
        if not grants["valid"]:
            raise EnrollmentMismatch("Purchase order history is not append-only")

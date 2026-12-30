"""Companion-owned, append-only purchasing requests, offer revisions and command receipts."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

QUOTE_SQL = """
CREATE TABLE companion_service.quote_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.quote_requests (
    request_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 25),
    suppliers jsonb NOT NULL CHECK (jsonb_typeof(suppliers)='array' AND jsonb_array_length(suppliers) BETWEEN 1 AND 10)
);
CREATE INDEX quote_request_part_index ON companion_service.quote_requests USING gin(lines jsonb_path_ops);
CREATE TABLE companion_service.quote_replies (
    request_id bigint NOT NULL REFERENCES companion_service.quote_requests,
    part_number text NOT NULL, supplier_id text NOT NULL, revision bigint NOT NULL CHECK (revision>0),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object'),
    PRIMARY KEY (request_id,part_number,supplier_id,revision)
);
CREATE TABLE companion_service.quote_commands (
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL, request_id bigint NOT NULL REFERENCES companion_service.quote_requests,
    input_sha256 text NOT NULL, PRIMARY KEY (actor_sid,command_id)
);
CREATE TABLE companion_service.quote_destinations (type_name text PRIMARY KEY);

-- The previous client and a restored 0.1.39 worker can read every retained workflow version.
-- Keep their fallback in the existing table and expose Quotes to new clients separately.
CREATE FUNCTION companion_service.legacy_quote_destination() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    SELECT jsonb_object_agg(key, CASE WHEN value->>'shortage_destination'='quotes'
        THEN value || '{"shortage_destination":"mrp"}'::jsonb ELSE value END)
        INTO NEW.preferences FROM jsonb_each(NEW.preferences);
    RETURN NEW;
END;
$$;
CREATE TRIGGER legacy_quote_destination BEFORE INSERT ON companion_service.part_type_workflow_versions
FOR EACH ROW WHEN (NEW.preferences @? '$.* ? (@.shortage_destination == "quotes")')
EXECUTE FUNCTION companion_service.legacy_quote_destination();

-- Also follows changes made by the restored older worker, which has no Quotes page.
CREATE FUNCTION companion_service.record_quote_destination() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
    route_quotes boolean;
    target text;
    edits jsonb;
BEGIN
    IF NEW.operation='create_part_type' THEN
        SELECT payload->'part_types'->-1->>'name' INTO STRICT target FROM companion_service.policy_versions
          WHERE revision=NEW.after_revision;
        edits := NEW.request->'value';
    ELSE
        target := NEW.request->>'name';
        DELETE FROM companion_service.quote_destinations WHERE type_name=target RETURNING true INTO route_quotes;
        IF NEW.operation='delete_part_type' THEN RETURN NULL; END IF;
        edits := NEW.request->'changes';
        IF edits ? 'new_name' THEN
            SELECT next.payload->'part_types'->((part.ordinality-1)::integer)->>'name' INTO STRICT target
              FROM companion_service.policy_versions prior, companion_service.policy_versions next,
                   jsonb_array_elements(prior.payload->'part_types') WITH ORDINALITY AS part
              WHERE prior.revision=NEW.before_revision AND next.revision=NEW.after_revision
                AND part.value->>'name'=NEW.request->>'name';
        END IF;
    END IF;
    IF COALESCE(edits->>'shortage_destination'='quotes',route_quotes,false) THEN
        INSERT INTO companion_service.quote_destinations VALUES (target);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.legacy_quote_destination(),companion_service.record_quote_destination()
FROM PUBLIC;
CREATE TRIGGER record_quote_destination AFTER INSERT ON companion_service.policy_audit
FOR EACH ROW WHEN (NEW.outcome='applied' AND NEW.operation IN ('create_part_type','update_part_type','delete_part_type'))
EXECUTE FUNCTION companion_service.record_quote_destination();
"""
QUOTE_SQL_SHA256 = sha256(QUOTE_SQL.encode("utf-8")).hexdigest()
QUOTE_TABLES = ("quote_requests", "quote_replies", "quote_commands")

# Keep the original extension receipt intact on an upgrade. Only the explicit
# maintenance path and the isolated database factory install this extension.
REVIEW_SQL = """
CREATE TABLE companion_service.quote_review_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.quote_tracking (
    request_id bigint PRIMARY KEY REFERENCES companion_service.quote_requests,
    response_due date NOT NULL,
    owner text NOT NULL CHECK (length(owner) BETWEEN 1 AND 80)
);
CREATE TABLE companion_service.quote_events (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id bigint NOT NULL REFERENCES companion_service.quote_requests,
    part_number text NOT NULL,
    supplier_id text NOT NULL,
    reply_revision bigint,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    kind text NOT NULL CHECK (kind IN ('decline', 'counter')),
    evidence text NOT NULL CHECK (length(evidence) BETWEEN 1 AND 240),
    counter_price text,
    CHECK ((kind = 'counter') = (counter_price IS NOT NULL)),
    FOREIGN KEY (request_id,part_number,supplier_id,reply_revision)
        REFERENCES companion_service.quote_replies(request_id,part_number,supplier_id,revision)
);
CREATE INDEX quote_events_by_supplier ON companion_service.quote_events
    (request_id,part_number,supplier_id,event_id DESC);
"""
REVIEW_DIGEST = sha256(REVIEW_SQL.encode("utf-8")).hexdigest()
REVIEW_TABLES = ("quote_tracking", "quote_events")


def install_quote_review(connection, runtime_role):
    if connection.execute("SELECT 1 WHERE to_regclass('companion_service.quote_review_schema') IS NOT NULL").fetchone():
        return
    connection.execute(REVIEW_SQL)
    connection.execute("INSERT INTO companion_service.quote_review_schema VALUES (true,%s)", (REVIEW_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.quote_review_schema TO {}").format(role))
    for name in REVIEW_TABLES:
        connection.execute(
            sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(sql.Identifier("companion_service", name), role)
        )


def index_quote_receipts(connection):
    """Use existing append-only command receipts to find competing RFQs."""
    connection.execute(
        "CREATE INDEX IF NOT EXISTS quote_receipts_by_request ON companion_service.quote_commands (request_id)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS quote_receipts_by_batch ON companion_service.quote_commands "
        "(actor_sid,input_sha256)"
    )


def create_quote_extension(connection, runtime_role):
    connection.execute(QUOTE_SQL)
    install_quote_review(connection, runtime_role)
    index_quote_receipts(connection)
    connection.execute("INSERT INTO companion_service.quote_schema VALUES (true,%s)", (QUOTE_SQL_SHA256,))
    role = sql.Identifier(runtime_role)
    connection.execute(
        sql.SQL("GRANT SELECT ON companion_service.quote_schema,companion_service.quote_destinations TO {}").format(
            role
        )
    )
    for name in QUOTE_TABLES:
        connection.execute(
            sql.SQL("GRANT SELECT,INSERT ON {} TO {}").format(sql.Identifier("companion_service", name), role)
        )


def verify_quote_extension(connection):
    row = connection.execute("SELECT sql_sha256 FROM companion_service.quote_schema WHERE singleton").fetchone()
    review = connection.execute(
        "SELECT sql_sha256, NOT has_table_privilege('companion_service.quote_review_schema',"
        "'INSERT,UPDATE,DELETE,TRUNCATE') AS protected FROM companion_service.quote_review_schema WHERE singleton"
    ).fetchone()
    if not review or review["sql_sha256"] != REVIEW_DIGEST or not review["protected"]:
        raise EnrollmentMismatch("Supplier quote review schema or runtime permissions differ")
    rights = connection.execute(
        "SELECT bool_and(has_table_privilege(name,'SELECT') AND has_table_privilege(name,'INSERT') "
        "AND NOT has_any_column_privilege(name,'UPDATE') AND NOT has_table_privilege(name,'DELETE,TRUNCATE')) AS valid "
        "FROM unnest(%s::text[]) name",
        ([f"companion_service.{table}" for table in (*QUOTE_TABLES, *REVIEW_TABLES)],),
    ).fetchone()
    destinations = connection.execute(
        "SELECT has_table_privilege('companion_service.quote_destinations','SELECT') "
        "AND NOT has_any_column_privilege('companion_service.quote_destinations','INSERT,UPDATE') "
        "AND NOT has_table_privilege('companion_service.quote_destinations','DELETE,TRUNCATE') "
        "AND (SELECT count(*)=2 FROM pg_trigger WHERE tgenabled IN ('O','A') AND "
        "((tgrelid='companion_service.policy_audit'::regclass AND tgname='record_quote_destination' AND "
        "tgfoid='companion_service.record_quote_destination()'::regprocedure) OR "
        "(tgrelid='companion_service.part_type_workflow_versions'::regclass AND tgname='legacy_quote_destination' AND "
        "tgfoid='companion_service.legacy_quote_destination()'::regprocedure))) AS valid"
    ).fetchone()
    if not row or row["sql_sha256"] != QUOTE_SQL_SHA256 or not rights["valid"] or not destinations["valid"]:
        raise EnrollmentMismatch("Supplier quote schema or runtime permissions differ")

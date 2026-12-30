"""Delegated draft editing and compatible Shortages links for the Engineering BOM editor."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SAVE_EMPLOYEE = "companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool)"
BOM_ACCESS_SQL = """
CREATE TABLE companion_service.bom_access_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
ALTER TABLE companion_service.principals ADD COLUMN edit_bom_drafts boolean NOT NULL DEFAULT false;
CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean, may_suggest boolean, may_edit_bom boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE updated bigint;
BEGIN
    SELECT companion_service.save_employee(manager,employee,expected,account,active,
        may_assign,may_catalog,may_manage,may_suggest) INTO updated;
    IF updated IS NOT NULL AND may_edit_bom IS NOT NULL THEN
        UPDATE companion_service.principals SET edit_bom_drafts=may_edit_bom WHERE sid=employee;
    END IF;
    RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool) FROM PUBLIC;

-- Older clients can still follow the chosen component to its inventory detail.
CREATE TABLE companion_service.bom_destinations (type_name text PRIMARY KEY);
CREATE FUNCTION companion_service.bom_route_fallback() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    SELECT jsonb_object_agg(key, CASE WHEN value->>'shortage_destination'='bom-editor'
        THEN value || '{"shortage_destination":"inventory"}'::jsonb ELSE value END)
        INTO NEW.preferences FROM jsonb_each(NEW.preferences);
    RETURN NEW;
END;
$$;
CREATE TRIGGER bom_route_fallback BEFORE INSERT ON companion_service.part_type_workflow_versions
FOR EACH ROW WHEN (NEW.preferences @? '$.* ? (@.shortage_destination == "bom-editor")')
EXECUTE FUNCTION companion_service.bom_route_fallback();

CREATE FUNCTION companion_service.track_bom_destination() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE was_bom boolean; target text; edits jsonb;
BEGIN
    IF NEW.operation='create_part_type' THEN
        SELECT payload->'part_types'->-1->>'name' INTO STRICT target
          FROM companion_service.policy_versions WHERE revision=NEW.after_revision;
        edits := NEW.request->'value';
    ELSE
        target := NEW.request->>'name';
        DELETE FROM companion_service.bom_destinations WHERE type_name=target RETURNING true INTO was_bom;
        IF NEW.operation='delete_part_type' THEN RETURN NULL; END IF;
        edits := NEW.request->'changes';
        IF edits ? 'new_name' THEN
            SELECT n.payload->'part_types'->((p.ordinality-1)::integer)->>'name' INTO STRICT target
              FROM companion_service.policy_versions previous, companion_service.policy_versions n,
                   jsonb_array_elements(previous.payload->'part_types') WITH ORDINALITY AS p
              WHERE previous.revision=NEW.before_revision AND n.revision=NEW.after_revision
                AND p.value->>'name'=NEW.request->>'name';
        END IF;
    END IF;
    IF COALESCE(edits->>'shortage_destination'='bom-editor',was_bom,false) THEN
        INSERT INTO companion_service.bom_destinations VALUES (target);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.bom_route_fallback(),companion_service.track_bom_destination() FROM PUBLIC;
CREATE TRIGGER track_bom_destination AFTER INSERT ON companion_service.policy_audit
FOR EACH ROW WHEN (NEW.outcome='applied' AND NEW.operation IN ('create_part_type','update_part_type','delete_part_type'))
EXECUTE FUNCTION companion_service.track_bom_destination();
"""
BOM_ACCESS_SHA256 = sha256(BOM_ACCESS_SQL.encode()).hexdigest()


def create_bom_access(connection, runtime_role):
    connection.execute(BOM_ACCESS_SQL)
    connection.execute("INSERT INTO companion_service.bom_access_schema VALUES (true,%s)", (BOM_ACCESS_SHA256,))
    role = sql.Identifier(runtime_role)
    connection.execute(
        sql.SQL("GRANT SELECT ON companion_service.bom_access_schema,companion_service.bom_destinations TO {}").format(
            role
        )
    )
    connection.execute(sql.SQL("GRANT EXECUTE ON FUNCTION {} TO {}").format(sql.SQL(SAVE_EMPLOYEE), role))


def verify_bom_access(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_function_privilege(%s,'EXECUTE') AND "
        "has_column_privilege('companion_service.principals','edit_bom_drafts','SELECT') AND "
        "NOT has_column_privilege('companion_service.principals','edit_bom_drafts','UPDATE') AND "
        "has_table_privilege('companion_service.bom_destinations','SELECT') AND "
        "NOT has_table_privilege('companion_service.bom_destinations','INSERT,UPDATE,DELETE,TRUNCATE') AND "
        "(SELECT count(*)=2 FROM pg_trigger WHERE tgenabled IN ('A','O') AND "
        "((tgrelid='companion_service.part_type_workflow_versions'::regclass AND tgname='bom_route_fallback' AND "
        "tgfoid='companion_service.bom_route_fallback()'::regprocedure) OR "
        "(tgrelid='companion_service.policy_audit'::regclass AND tgname='track_bom_destination' AND "
        "tgfoid='companion_service.track_bom_destination()'::regprocedure))) AS valid "
        "FROM companion_service.bom_access_schema WHERE singleton",
        (SAVE_EMPLOYEE,),
    ).fetchone()
    if not row or row["sql_sha256"] != BOM_ACCESS_SHA256 or not row["valid"]:
        raise EnrollmentMismatch("Engineering BOM access schema or runtime permissions differ")

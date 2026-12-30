"""Versioned display preferences alongside the immutable planning policy read by older workers."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch
from .policy_values import PartType

WORKFLOW_SQL = """
CREATE TABLE companion_service.part_type_workflow_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.part_type_workflow_versions (
    revision bigint PRIMARY KEY REFERENCES companion_service.policy_versions,
    preferences jsonb NOT NULL CHECK (jsonb_typeof(preferences) = 'object')
);
ALTER TABLE companion_service.policy_audit DROP CONSTRAINT policy_audit_role_check;
ALTER TABLE companion_service.policy_audit ADD CONSTRAINT policy_audit_role_check CHECK (
    role = 'Administrator' OR (role = 'Operator' AND (
        operation IN ('classify_parts','create_part_type','delete_part_type')
        OR (operation = 'update_part_type' AND COALESCE(
            jsonb_typeof(request->'changes') = 'object' AND request->'changes' <> '{}'::jsonb
            AND ((request->'changes') - ARRAY['show_in_mrp','show_in_shortages','shortage_destination']) = '{}'::jsonb,
            false
        ))
    ))
);

-- Applied commands already hold the service state lock and have written the canonical revision.
-- Even a restored older worker runs this trigger when renaming, deleting, or recreating a type.
CREATE FUNCTION companion_service.record_part_type_workflow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    previous jsonb;
    next_map jsonb;
    prefs jsonb;
    edits jsonb;
    old_name text;
    new_name text;
    position_index integer;
BEGIN
    SELECT preferences INTO previous FROM companion_service.part_type_workflow_versions
      WHERE revision < NEW.after_revision ORDER BY revision DESC LIMIT 1;
    previous := COALESCE(previous, '{}'::jsonb);
    next_map := previous;
    IF NEW.operation = 'create_part_type' THEN
        SELECT payload->'part_types'->-1->>'name' INTO STRICT new_name
          FROM companion_service.policy_versions WHERE revision = NEW.after_revision;
        edits := NEW.request->'value';
        prefs := '{}'::jsonb;
    ELSE
        old_name := NEW.request->>'name';
        next_map := previous - old_name;
        IF NEW.operation = 'update_part_type' THEN
            edits := NEW.request->'changes';
            prefs := COALESCE(previous->old_name, '{}'::jsonb);
            new_name := old_name;
            IF edits ? 'new_name' THEN
                SELECT (item.ordinality - 1)::integer INTO STRICT position_index
                  FROM companion_service.policy_versions prior,
                       jsonb_array_elements(prior.payload->'part_types') WITH ORDINALITY AS item
                  WHERE prior.revision = NEW.before_revision AND item.value->>'name' = old_name;
                SELECT payload->'part_types'->position_index->>'name' INTO STRICT new_name
                  FROM companion_service.policy_versions WHERE revision = NEW.after_revision;
            END IF;
        END IF;
    END IF;
    IF NEW.operation <> 'delete_part_type' THEN
        -- Default values have no entry, including explicit resets of a previous choice.
        SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO prefs
          FROM jsonb_each(prefs || edits)
          WHERE (key IN ('show_in_mrp','show_in_shortages') AND value = 'false'::jsonb)
             OR (key = 'shortage_destination' AND value <> '"auto"'::jsonb);
        IF prefs <> '{}'::jsonb THEN
            next_map := next_map || jsonb_build_object(new_name, prefs);
        END IF;
    END IF;
    IF next_map <> previous THEN
        INSERT INTO companion_service.part_type_workflow_versions VALUES (NEW.after_revision, next_map);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.record_part_type_workflow() FROM PUBLIC;
CREATE TRIGGER part_type_workflow_changed AFTER INSERT ON companion_service.policy_audit
FOR EACH ROW WHEN (NEW.outcome = 'applied' AND NEW.operation IN ('create_part_type','update_part_type','delete_part_type'))
EXECUTE FUNCTION companion_service.record_part_type_workflow();
"""
WORKFLOW_SQL_SHA256 = sha256(WORKFLOW_SQL.encode("utf-8")).hexdigest()


def create_workflow_extension(connection, runtime_role):
    connection.execute(WORKFLOW_SQL)
    connection.execute(
        "INSERT INTO companion_service.part_type_workflow_schema VALUES (true,%s)", (WORKFLOW_SQL_SHA256,)
    )
    connection.execute(
        sql.SQL(
            "GRANT SELECT ON companion_service.part_type_workflow_schema, "
            "companion_service.part_type_workflow_versions TO {}"
        ).format(sql.Identifier(runtime_role))
    )


def verify_workflow_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256 FROM companion_service.part_type_workflow_schema WHERE singleton"
    ).fetchone()
    rights = connection.execute(
        "SELECT has_table_privilege('companion_service.part_type_workflow_versions','SELECT') "
        "AND NOT has_any_column_privilege('companion_service.part_type_workflow_versions','INSERT,UPDATE') "
        "AND NOT has_table_privilege('companion_service.part_type_workflow_versions','DELETE,TRUNCATE') "
        "AND NOT has_function_privilege('companion_service.record_part_type_workflow()','EXECUTE') "
        "AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='companion_service.policy_audit'::regclass "
        "AND tgname='part_type_workflow_changed' AND tgenabled IN ('O','A') "
        "AND tgfoid='companion_service.record_part_type_workflow()'::regprocedure) AS valid"
    ).fetchone()
    if not row or row["sql_sha256"] != WORKFLOW_SQL_SHA256 or not rights["valid"]:
        raise EnrollmentMismatch("Part type workflow schema or runtime permissions differ")


def with_workflow_preferences(connection, revision, values):
    row = connection.execute(
        "SELECT preferences FROM companion_service.part_type_workflow_versions "
        "WHERE revision <= %s ORDER BY revision DESC LIMIT 1",
        (revision,),
    ).fetchone()
    if not row or not row["preferences"]:
        return values
    prefs = row["preferences"]
    types = tuple(
        PartType.model_validate(item.model_dump() | prefs[item.name]) if item.name in prefs else item
        for item in values.part_types
    )
    return values.model_copy(update={"part_types": types})

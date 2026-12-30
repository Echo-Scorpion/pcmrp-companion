"""Additive history, workflow and optional delegated release permission for the shared engineering workspace."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SCHEMA = """
CREATE TABLE companion_service.bom_workspace_schema (
    singleton boolean PRIMARY KEY CHECK(singleton), sql_sha256 text NOT NULL
);
ALTER TABLE companion_service.preliminary_bom_revisions ADD COLUMN header_comment text,
    ADD COLUMN unit_confirmations jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE FUNCTION companion_service.inherit_bom_header() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.header_comment IS NULL THEN
        SELECT header_comment INTO NEW.header_comment FROM companion_service.preliminary_bom_revisions
          WHERE parent_part_number=NEW.parent_part_number AND source_revision=NEW.source_revision
          ORDER BY revision DESC LIMIT 1;
        NEW.header_comment=coalesce(NEW.header_comment,'');
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER inherit_bom_header BEFORE INSERT ON companion_service.preliminary_bom_revisions
FOR EACH ROW EXECUTE FUNCTION companion_service.inherit_bom_header();
ALTER TABLE companion_service.principals ADD COLUMN release_boms boolean NOT NULL DEFAULT false;
CREATE FUNCTION companion_service.save_employee(
 manager text,employee text,expected bigint,account text,active boolean,may_assign boolean,
 may_catalog boolean,may_manage boolean,may_suggest boolean,may_edit boolean,may_release boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE updated bigint;
BEGIN
 SELECT companion_service.save_employee(manager,employee,expected,account,active,may_assign,may_catalog,
      may_manage,may_suggest,may_edit) INTO updated;
 IF updated IS NOT NULL AND may_release IS NOT NULL THEN
    UPDATE companion_service.principals SET release_boms=may_release WHERE sid=employee;
 END IF;
 RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool) FROM PUBLIC;
CREATE TABLE companion_service.bom_workspace_commands (
 actor_sid text REFERENCES companion_service.principals(sid), command_id uuid NOT NULL,
 input_sha256 text NOT NULL, receipt jsonb NOT NULL, PRIMARY KEY(actor_sid,command_id)
);
CREATE TABLE companion_service.bom_workspace_events (
 event_id uuid PRIMARY KEY, parent_part_number text NOT NULL, source_revision text NOT NULL,
 revision integer NOT NULL CHECK(revision>=0), action text NOT NULL, status text NOT NULL,
 actor_sid text NOT NULL REFERENCES companion_service.principals(sid), saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 details jsonb NOT NULL
);
CREATE INDEX bom_workspace_events_parent ON companion_service.bom_workspace_events(parent_part_number,source_revision,saved_at DESC);
CREATE TABLE companion_service.bom_proposal_events (
 proposal_id uuid NOT NULL, state text NOT NULL CHECK(state IN ('staged','applied','reversed')),
 actor_sid text NOT NULL REFERENCES companion_service.principals(sid), saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 proposal jsonb NOT NULL, PRIMARY KEY(proposal_id,state)
);
"""
SIGNATURE = "companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool)"
WORKSPACE_SQL_SHA256 = sha256(SCHEMA.encode()).hexdigest()


def create_workspace(connection, runtime_role):
    role = sql.Identifier(runtime_role)
    connection.execute(SCHEMA)
    connection.execute("INSERT INTO companion_service.bom_workspace_schema VALUES (true,%s)", (WORKSPACE_SQL_SHA256,))
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.bom_workspace_schema TO {}").format(role))
    connection.execute(
        sql.SQL(
            "GRANT SELECT,INSERT ON companion_service.bom_workspace_commands,"
            "companion_service.bom_workspace_events,companion_service.bom_proposal_events TO {}"
        ).format(role)
    )
    connection.execute(sql.SQL("GRANT EXECUTE ON FUNCTION {} TO {}").format(sql.SQL(SIGNATURE), role))


def verify_workspace(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_function_privilege(%s,'EXECUTE') AS allowed,"
        "has_column_privilege('companion_service.principals','release_boms','UPDATE') AS unsafe "
        "FROM companion_service.bom_workspace_schema WHERE singleton",
        (SIGNATURE,),
    ).fetchone()
    if not row or row["sql_sha256"] != WORKSPACE_SQL_SHA256 or not row["allowed"] or row["unsafe"]:
        raise EnrollmentMismatch("Engineering workspace schema or runtime permissions differ")
    for table in ("bom_workspace_events", "bom_workspace_commands", "bom_proposal_events"):
        privilege = connection.execute(
            "SELECT has_table_privilege(%s,'SELECT') AND has_table_privilege(%s,'INSERT') "
            "AND NOT has_any_column_privilege(%s,'UPDATE') AND NOT has_table_privilege(%s,'DELETE,TRUNCATE') AS valid",
            ("companion_service." + table,) * 4,
        ).fetchone()
        if not privilege["valid"]:
            raise EnrollmentMismatch("Engineering workspace history is not append-only")

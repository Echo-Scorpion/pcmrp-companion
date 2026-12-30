"""Add the private Suggestions inbox without changing the installed employee schema or its receipt."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SUGGESTIONS_SQL = """
CREATE TABLE companion_service.suggestions_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
ALTER TABLE companion_service.principals ADD COLUMN submit_suggestions boolean NOT NULL DEFAULT false;
CREATE TABLE companion_service.suggestions (
    suggestion_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    command_id uuid NOT NULL,
    submitted_by text NOT NULL CHECK (length(submitted_by) BETWEEN 1 AND 256),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    message text NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
    UNIQUE (actor_sid,command_id)
);

-- The existing eight-argument operation owns all manager, role and revision
-- checks. A legacy worker can continue to use it and preserves the new grant.
CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean, may_suggest boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE new_revision bigint;
BEGIN
    SELECT companion_service.save_employee(manager,employee,expected,account,active,may_assign,may_catalog,may_manage)
      INTO new_revision;
    IF new_revision IS NOT NULL AND may_suggest IS NOT NULL THEN
        UPDATE companion_service.principals SET submit_suggestions=may_suggest WHERE sid=employee;
    END IF;
    RETURN new_revision;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool) FROM PUBLIC;
"""
SUGGESTIONS_SQL_SHA256 = sha256(SUGGESTIONS_SQL.encode("utf-8")).hexdigest()


def create_suggestions_extension(connection, runtime_role):
    connection.execute(SUGGESTIONS_SQL)
    connection.execute("INSERT INTO companion_service.suggestions_schema VALUES (true,%s)", (SUGGESTIONS_SQL_SHA256,))
    for grant in (
        "GRANT SELECT ON companion_service.suggestions_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.suggestions TO {}",
        "GRANT EXECUTE ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool) TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def verify_suggestions_extension(connection):
    row = connection.execute("SELECT sql_sha256 FROM companion_service.suggestions_schema WHERE singleton").fetchone()
    rights = connection.execute(
        "SELECT has_function_privilege('companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool)',"
        "'EXECUTE') AND has_column_privilege('companion_service.principals','submit_suggestions','SELECT') "
        "AND has_table_privilege('companion_service.suggestions','SELECT') "
        "AND has_table_privilege('companion_service.suggestions','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.suggestions','UPDATE') "
        "AND NOT has_table_privilege('companion_service.suggestions','DELETE') AS valid"
    ).fetchone()
    if not row or row["sql_sha256"] != SUGGESTIONS_SQL_SHA256 or not rights["valid"]:
        raise EnrollmentMismatch("Suggestions schema or runtime permissions differ")

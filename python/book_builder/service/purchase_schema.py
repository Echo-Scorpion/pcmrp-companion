"""Reviewed, additive Purchasing access. Older Settings edits preserve these grants."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SAVE_EMPLOYEE = (
    "companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool)"
)
PURCHASE_SQL = """
CREATE TABLE companion_service.purchase_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);

-- Existing employees can continue buying. Authorization still checks the active
-- employee and session on every call, including reads and command replays.
ALTER TABLE companion_service.principals
    ADD COLUMN purchasing boolean NOT NULL DEFAULT true,
    ADD COLUMN approve_purchases boolean NOT NULL DEFAULT true,
    ADD COLUMN receive_purchases boolean NOT NULL DEFAULT true;

CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean, may_suggest boolean,
    may_edit_bom boolean, may_release boolean, may_buy boolean, may_approve_po boolean,
    may_receive boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE updated bigint;
BEGIN
    SELECT companion_service.save_employee(manager,employee,expected,account,active,
        may_assign,may_catalog,may_manage,may_suggest,may_edit_bom,may_release) INTO updated;
    IF updated IS NOT NULL THEN
        UPDATE companion_service.principals SET
            purchasing=COALESCE(may_buy,purchasing),
            approve_purchases=COALESCE(may_approve_po,approve_purchases),
            receive_purchases=COALESCE(may_receive,receive_purchases)
        WHERE sid=employee;
    END IF;
    RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(
    text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool
) FROM PUBLIC;
"""
PURCHASE_DIGEST = sha256(PURCHASE_SQL.encode()).hexdigest()


def create_purchase_extension(connection, runtime_role):
    connection.execute(PURCHASE_SQL)
    connection.execute("INSERT INTO companion_service.purchase_schema VALUES (true,%s)", (PURCHASE_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.purchase_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT EXECUTE ON FUNCTION {} TO {}").format(sql.SQL(SAVE_EMPLOYEE), role))


def verify_purchase_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_function_privilege(%s,'EXECUTE') AND "
        "has_column_privilege('companion_service.principals','purchasing','SELECT') AND "
        "has_column_privilege('companion_service.principals','approve_purchases','SELECT') AND "
        "has_column_privilege('companion_service.principals','receive_purchases','SELECT') AND "
        "NOT has_table_privilege('companion_service.purchase_schema','INSERT,UPDATE,DELETE,TRUNCATE') AS valid "
        "FROM companion_service.purchase_schema WHERE singleton",
        (SAVE_EMPLOYEE,),
    ).fetchone()
    if not row or row["sql_sha256"] != PURCHASE_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Purchasing access schema or runtime permissions differ")

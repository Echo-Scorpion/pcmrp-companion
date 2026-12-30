"""Separate buyer preparation from Purchasing reads without changing installed receipts."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SAVE_WITH_PREPARATION = (
    "companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,"
    "bool,text,numeric,bool)"
)
PREPARATION_SQL = """
CREATE TABLE companion_service.purchase_preparation_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
ALTER TABLE companion_service.principals
    ADD COLUMN prepare_purchases boolean NOT NULL DEFAULT true;

CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean, may_suggest boolean,
    may_edit_bom boolean, may_release boolean, may_buy boolean, may_approve_po boolean,
    may_receive boolean, update_limit boolean, limit_currency text, limit_amount numeric,
    may_prepare boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE updated bigint;
BEGIN
    SELECT companion_service.save_employee(manager,employee,expected,account,active,
        may_assign,may_catalog,may_manage,may_suggest,may_edit_bom,may_release,
        may_buy,may_approve_po,may_receive,update_limit,limit_currency,limit_amount) INTO updated;
    IF updated IS NOT NULL AND may_prepare IS NOT NULL THEN
        UPDATE companion_service.principals SET prepare_purchases=may_prepare WHERE sid=employee;
    END IF;
    RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(
    text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,text,numeric,bool
) FROM PUBLIC;
"""
PREPARATION_DIGEST = sha256(PREPARATION_SQL.encode()).hexdigest()


def create_preparation_extension(connection, runtime_role):
    connection.execute(PREPARATION_SQL)
    connection.execute(
        "INSERT INTO companion_service.purchase_preparation_schema VALUES (true,%s)", (PREPARATION_DIGEST,)
    )
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.purchase_preparation_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT EXECUTE ON FUNCTION {} TO {}").format(sql.SQL(SAVE_WITH_PREPARATION), role))


def verify_preparation_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_function_privilege(%s,'EXECUTE') AND "
        "has_column_privilege('companion_service.principals','prepare_purchases','SELECT') AND "
        "NOT has_table_privilege('companion_service.purchase_preparation_schema','INSERT,UPDATE,DELETE,TRUNCATE') AS valid "
        "FROM companion_service.purchase_preparation_schema WHERE singleton",
        (SAVE_WITH_PREPARATION,),
    ).fetchone()
    if not row or row["sql_sha256"] != PREPARATION_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Purchase preparation schema or runtime permissions differ")

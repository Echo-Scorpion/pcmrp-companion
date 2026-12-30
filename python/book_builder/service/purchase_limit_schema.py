"""Add optional per-approver ceilings without changing previously installed grant receipts."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

SAVE_WITH_LIMIT = "companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,text,numeric)"
LIMIT_SQL = """
CREATE TABLE companion_service.purchase_limit_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), sql_sha256 text NOT NULL
);
ALTER TABLE companion_service.principals
    ADD COLUMN purchase_limit_currency text,
    ADD COLUMN purchase_limit_amount numeric(16,2),
    ADD CONSTRAINT purchase_limit_pair CHECK (
        (purchase_limit_currency IS NULL AND purchase_limit_amount IS NULL) OR
        (purchase_limit_currency IS NOT NULL AND purchase_limit_currency ~ '^[A-Z]{3}$'
         AND purchase_limit_amount IS NOT NULL AND purchase_limit_amount>0 AND purchase_limit_amount<'Infinity')
    );

CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean, may_suggest boolean,
    may_edit_bom boolean, may_release boolean, may_buy boolean, may_approve_po boolean,
    may_receive boolean, update_limit boolean, limit_currency text, limit_amount numeric
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE updated bigint;
BEGIN
    SELECT companion_service.save_employee(manager,employee,expected,account,active,
        may_assign,may_catalog,may_manage,may_suggest,may_edit_bom,may_release,
        may_buy,may_approve_po,may_receive) INTO updated;
    IF updated IS NOT NULL AND update_limit THEN
        IF limit_amount IS NOT NULL AND limit_amount<>round(limit_amount,2) THEN
            RAISE EXCEPTION 'Invalid approval amount precision';
        END IF;
        UPDATE companion_service.principals SET
            purchase_limit_currency=limit_currency, purchase_limit_amount=limit_amount
            WHERE sid=employee;
    END IF;
    RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(
    text,text,bigint,text,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,bool,text,numeric
) FROM PUBLIC;
"""
LIMIT_DIGEST = sha256(LIMIT_SQL.encode()).hexdigest()


def create_limit_extension(connection, runtime_role):
    connection.execute(LIMIT_SQL)
    connection.execute("INSERT INTO companion_service.purchase_limit_schema VALUES (true,%s)", (LIMIT_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.purchase_limit_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT EXECUTE ON FUNCTION {} TO {}").format(sql.SQL(SAVE_WITH_LIMIT), role))


def verify_limit_extension(connection):
    row = connection.execute(
        "SELECT sql_sha256,has_function_privilege(%s,'EXECUTE') AND "
        "has_column_privilege('companion_service.principals','purchase_limit_currency','SELECT') AND "
        "has_column_privilege('companion_service.principals','purchase_limit_amount','SELECT') AND "
        "NOT has_table_privilege('companion_service.purchase_limit_schema','INSERT,UPDATE,DELETE,TRUNCATE') AS valid "
        "FROM companion_service.purchase_limit_schema WHERE singleton",
        (SAVE_WITH_LIMIT,),
    ).fetchone()
    if not row or row["sql_sha256"] != LIMIT_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Purchase approval limits schema or runtime permissions differ")

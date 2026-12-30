"""Shared local PostgreSQL target, timeout and runtime-privilege checks."""

from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row

CONNECTION_LIMITS = (
    "-c statement_timeout=5000 -c lock_timeout=2000 -c idle_in_transaction_session_timeout=5000 "
    "-c transaction_timeout=10000"
)
TARGET_KEYS = {"host", "port", "dbname", "user", "password", "connect_timeout", "sslmode"}


def local_target_matches(conninfo, *, database, user):
    target = conninfo_to_dict(conninfo)
    return (
        not (set(target) - TARGET_KEYS)
        and target.get("host") == "127.0.0.1"
        and target.get("sslmode") == "disable"
        and target.get("port", "").isdigit()
        and 1 <= int(target["port"]) <= 65535
        and target.get("dbname") == database
        and target.get("user") == user
    )


def connection_options():
    return {"hostaddr": "127.0.0.1", "row_factory": dict_row, "connect_timeout": 5, "options": CONNECTION_LIMITS}


# The identical check can run alone during explicit maintenance or in the
# same statement as a service checkout. Missing principals always fail closed.
RESTRICTED_RUNTIME_SQL = """
    SELECT NOT (
        rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = r.oid)
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = r.oid)
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner = r.oid)
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datdba = r.oid)
    ) AS restricted FROM pg_catalog.pg_roles r WHERE rolname = current_user
"""


def restricted_runtime(connection):
    principal = connection.execute(RESTRICTED_RUNTIME_SQL).fetchone()
    return bool(principal) and principal["restricted"] is True

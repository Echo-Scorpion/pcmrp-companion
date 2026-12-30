"""Installation and runtime privilege seams of the explicitly synthetic store."""

from dataclasses import replace
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from book_builder.pilot.schema import InstanceMismatch, RuntimeDatabase


@pytest.mark.parametrize("sslmode", [None, "allow", "prefer", "require", "verify-ca", "verify-full"])
def test_runtime_rejects_implicit_or_unenrolled_database_tls_before_connect(monkeypatch, sslmode):
    instance = uuid4()
    values = {
        "host": "127.0.0.1",
        "port": "18447",
        "dbname": f"pcmrp_pilot_{instance.hex}",
        "user": f"pilot_runtime_{instance.hex}",
        "password": "synthetic-unused-fixture",
    }
    if sslmode is not None:
        values["sslmode"] = sslmode

    def unexpected_connect(*args, **kwargs):
        raise AssertionError("Rejected transport must not contact a database")

    monkeypatch.setattr(psycopg, "connect", unexpected_connect)
    with pytest.raises(InstanceMismatch):
        RuntimeDatabase(instance, make_conninfo(**values)).connect()


def test_runtime_cannot_own_or_modify_schema_roles_history_or_other_databases(policy_instance):
    for statement in (
        "CREATE TABLE pilot.unexpected (id integer)",
        "CREATE TEMP TABLE unexpected (id integer)",
        "CREATE TABLE public.unexpected (id integer)",
        "UPDATE pilot.instance SET schema_version = 1",
        "UPDATE pilot.principals SET enabled = false",
        "DELETE FROM pilot.versions",
        "TRUNCATE pilot.commands",
        "CREATE ROLE unexpected",
    ):
        with policy_instance.connect() as runtime:
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                runtime.execute(statement)
    with pytest.raises(psycopg.OperationalError, match="permission denied"):
        psycopg.connect(make_conninfo(policy_instance.conninfo, dbname="postgres"))


def test_startup_rejects_wrong_instance_checksum_and_privileged_connection(
    policy_instance, instance_owner, local_postgres
):
    privileged = make_conninfo(local_postgres.conninfo, dbname=f"pcmrp_pilot_{policy_instance.instance_id.hex}")
    with pytest.raises(InstanceMismatch):
        with replace(policy_instance, conninfo=privileged).connect():
            pass
    with pytest.raises(InstanceMismatch):
        with replace(policy_instance, instance_id=uuid4()).connect():
            pass
    instance_owner.execute("UPDATE pilot.instance SET migration_sha256 = 'different'")
    with pytest.raises(InstanceMismatch):
        with policy_instance.connect():
            pass

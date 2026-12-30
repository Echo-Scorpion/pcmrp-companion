"""Exact administrator maintenance on disposable, privately owned clusters."""

from dataclasses import replace
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from book_builder.service import database, enrollment, schema_upgrade
from book_builder.service.database import EnrollmentMismatch, schema_digest
from book_builder.service.enrollment import Baseline, create_service_database
from book_builder.service.schema_upgrade import upgrade_service_database
from pilot_tests.test_service_enrollment import service_cluster  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, baseline
from tests.test_source_generation import INSTANCE


@pytest.fixture
def legacy(service_cluster, monkeypatch):  # noqa: F811
    # Reproduce the unchanged four-migration enrollment and original grants.
    # No Report object, current checksum or current runtime is adopted into it.
    with monkeypatch.context() as patch:
        patch.setattr(database, "MIGRATIONS", database.MIGRATIONS[:4])
        patch.setattr(database, "SCHEMA_VERSION", 4)
        patch.setattr(enrollment, "SCHEMA_VERSION", 4)
        patch.setattr(enrollment, "grant_report_runtime", lambda *_: None)
        patch.setattr(enrollment, "create_users_extension", lambda *_: None)
        runtime = create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="synthetic-old-service-password" * 2,
            baseline=Baseline(source_id="original-service", capture_sha256="a" * 64, values=baseline()),
        )
    yield runtime, service_cluster


def arguments(legacy):
    runtime, cluster = legacy
    return {
        "owner_conninfo": cluster.conninfo,
        "bootstrap_token": cluster.bootstrap_token,
        "runtime": runtime,
        "command_id": uuid4(),
        "previous_sha256": schema_digest(4),
        "next_sha256": schema_digest(5),
    }


def owner(legacy):
    runtime, cluster = legacy
    return psycopg.connect(
        make_conninfo(cluster.conninfo, dbname="pcmrp_service_" + runtime.instance_id.hex),
        autocommit=True,
    )


def readback(legacy):
    with owner(legacy) as connection:
        return {
            "enrollment": connection.execute("SELECT * FROM companion_service.enrollment").fetchone(),
            "state": connection.execute("SELECT * FROM companion_service.state").fetchone(),
            "baseline": connection.execute("SELECT * FROM companion_service.policy_versions").fetchone(),
            "principals": connection.execute("SELECT * FROM companion_service.principals ORDER BY sid").fetchall(),
            "report_table": connection.execute("SELECT to_regclass('companion_service.report_jobs')").fetchone(),
        }


def assert_gate_open(legacy):
    runtime, cluster = legacy
    with psycopg.connect(cluster.conninfo) as control:
        assert control.execute(
            "SELECT datallowconn FROM pg_database WHERE datname=%s",
            ("pcmrp_service_" + runtime.instance_id.hex,),
        ).fetchone() == (True,)


def test_current_runtime_rejects_legacy_without_any_automatic_write(legacy):
    before = readback(legacy)
    with pytest.raises(EnrollmentMismatch):
        legacy[0].connect()
    assert readback(legacy) == before
    assert_gate_open(legacy)


def test_exact_upgrade_preserves_identity_baseline_policy_and_runtime_restrictions(legacy):
    fields = arguments(legacy)
    before = readback(legacy)
    result = upgrade_service_database(**fields)
    assert result.instance_id == legacy[0].instance_id and result.command_id == fields["command_id"]
    after = readback(legacy)
    for key in ("state", "baseline", "principals"):
        assert after[key] == before[key]
    assert after["enrollment"][:3] == before["enrollment"][:3]
    assert after["enrollment"][5:] == before["enrollment"][5:]
    assert after["enrollment"][3:5] == (5, fields["next_sha256"])
    assert after["report_table"] == ("companion_service.report_jobs",)
    assert_gate_open(legacy)
    assert upgrade_service_database(**fields) == result
    with owner(legacy) as connection:
        assert connection.execute("SELECT count(*) FROM companion_service.schema_changes").fetchone() == (1,)
    with legacy[0].connect() as connection:
        assert (
            connection.execute("SELECT count(*) AS count FROM companion_service.report_jobs").fetchone()["count"] == 0
        )
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute("DELETE FROM companion_service.schema_changes")
    with pytest.raises(EnrollmentMismatch, match="No matching"):
        upgrade_service_database(**(fields | {"command_id": uuid4()}))


def test_an_existing_client_prevents_ddl_and_is_never_terminated(legacy):
    before = readback(legacy)
    with owner(legacy) as existing:
        with pytest.raises(EnrollmentMismatch, match="drained"):
            upgrade_service_database(**arguments(legacy))
        assert existing.execute("SELECT 42").fetchone() == (42,)
    assert readback(legacy) == before
    assert_gate_open(legacy)


def test_connection_gate_prevents_a_new_connection_during_ddl(legacy, monkeypatch):
    grant = schema_upgrade.grant_report_runtime
    observed = []

    def check_gate(connection, role):
        with pytest.raises(psycopg.OperationalError, match="not currently accepting"):
            owner(legacy)
        observed.append(True)
        grant(connection, role)

    monkeypatch.setattr(schema_upgrade, "grant_report_runtime", check_gate)
    upgrade_service_database(**arguments(legacy))
    assert observed == [True]
    assert_gate_open(legacy)


def test_failed_ddl_or_grants_roll_back_every_schema_change_and_restore_gate(legacy, monkeypatch):
    before = readback(legacy)

    def fail(*_):
        raise OSError("Synthetic grant failure after DDL")

    monkeypatch.setattr(schema_upgrade, "grant_report_runtime", fail)
    with pytest.raises(OSError, match="Synthetic"):
        upgrade_service_database(**arguments(legacy))
    assert readback(legacy) == before
    assert_gate_open(legacy)


def test_lost_completion_response_reconciles_only_the_same_committed_command(legacy, monkeypatch):
    fields = arguments(legacy)
    receipt = schema_upgrade._receipt

    def lose(*_):
        raise OSError("Synthetic response loss after schema commit")

    with monkeypatch.context() as patch:
        patch.setattr(schema_upgrade, "_receipt", lose)
        with pytest.raises(OSError, match="after schema commit"):
            upgrade_service_database(**fields)
    assert_gate_open(legacy)
    with owner(legacy) as connection:
        assert connection.execute("SELECT schema_version FROM companion_service.enrollment").fetchone() == (5,)
        assert connection.execute("SELECT count(*) FROM companion_service.schema_changes").fetchone() == (1,)
    result = upgrade_service_database(**fields)
    assert result.command_id == fields["command_id"]
    assert schema_upgrade._receipt is receipt


def test_lost_gate_acknowledgement_still_restores_the_original_database(legacy, monkeypatch):
    before = readback(legacy)
    execute = psycopg.Connection.execute

    def lose(connection, statement, *args, **kwargs):
        cursor = execute(connection, statement, *args, **kwargs)
        text = statement if isinstance(statement, str) else statement.as_string(connection)
        if text.startswith("ALTER DATABASE") and text.endswith("ALLOW_CONNECTIONS false"):
            raise OSError("Synthetic lost gate acknowledgment")
        return cursor

    with monkeypatch.context() as patch:
        patch.setattr(psycopg.Connection, "execute", lose)
        with pytest.raises(OSError, match="lost gate"):
            upgrade_service_database(**arguments(legacy))
    assert readback(legacy) == before
    assert_gate_open(legacy)


def test_migration_replacement_cannot_change_the_verified_execution_bytes(legacy, monkeypatch, tmp_path):
    fields = arguments(legacy)
    copies = []
    for path in database.migration_files():
        target = tmp_path / path.name
        target.write_bytes(path.read_bytes())
        copies.append(target)
    monkeypatch.setattr(schema_upgrade, "migration_files", lambda: tuple(copies))
    execute = psycopg.Connection.execute
    replaced = []

    def replace_after_verification(connection, statement, *args, **kwargs):
        cursor = execute(connection, statement, *args, **kwargs)
        text = statement if isinstance(statement, str) else statement.as_string(connection)
        if text.startswith("ALTER DATABASE") and text.endswith("ALLOW_CONNECTIONS false"):
            copies[4].write_bytes(b"SELECT 1/0;")
            replaced.append(True)
        return cursor

    monkeypatch.setattr(psycopg.Connection, "execute", replace_after_verification)
    result = upgrade_service_database(**fields)
    assert replaced == [True] and result.next_sha256 == fields["next_sha256"]
    assert readback(legacy)["report_table"] == ("companion_service.report_jobs",)
    assert_gate_open(legacy)


@pytest.mark.parametrize("mutation", ["token", "source", "checksum"])
def test_wrong_enrollment_or_checksum_is_rejected_before_a_gate_change(legacy, mutation):
    fields = arguments(legacy)
    before = readback(legacy)
    if mutation == "token":
        fields["bootstrap_token"] = uuid4()
    elif mutation == "source":
        fields["runtime"] = replace(fields["runtime"], source_instance=uuid4())
    else:
        with owner(legacy) as connection:
            connection.execute("UPDATE companion_service.enrollment SET schema_sha256=repeat('0',64)")
        before = readback(legacy)
    with pytest.raises(EnrollmentMismatch):
        upgrade_service_database(**fields)
    assert readback(legacy) == before
    assert_gate_open(legacy)


def test_unreviewed_migration_pins_never_reach_a_database(legacy, monkeypatch):
    fields = arguments(legacy) | {"next_sha256": "f" * 64}

    def forbidden(*_, **__):
        pytest.fail("Unreviewed transition contacted PostgreSQL")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    with pytest.raises(EnrollmentMismatch, match="Exact administrator"):
        upgrade_service_database(**fields)


def test_unusable_runtime_credentials_cannot_change_the_legacy_database(legacy):
    fields = arguments(legacy)
    before = readback(legacy)
    fields["runtime"] = replace(
        fields["runtime"],
        conninfo=make_conninfo(
            fields["runtime"].conninfo,
            password="synthetic-incorrect-password" * 2,
        ),
    )
    with pytest.raises(psycopg.OperationalError, match="password authentication failed"):
        upgrade_service_database(**fields)
    assert readback(legacy) == before
    assert_gate_open(legacy)

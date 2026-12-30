"""New service database enrollment on an explicitly owned local cluster only."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_inventory_admission import sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_http import request
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_service_policy import ADMIN, baseline, change
from pilot_tests.test_source_publication import generation
from psycopg import sql
from psycopg.conninfo import make_conninfo
from tests.test_source_generation import INSTANCE

from book_builder.document_preparation import ReportSelectionError, select_report_items
from book_builder.service.api import InventoryOperations
from book_builder.service.database import EnrollmentMismatch
from book_builder.service.enrollment import Baseline, create_service_database
from book_builder.service.http import InventoryBackend
from book_builder.service.part_types import CreatePartType, TypeDefinition
from book_builder.service.policy import PolicyService
from book_builder.service.policy_values import PolicyValues
from book_builder.service.source_publication import SourcePublications
from pcmrp.models import resolve_work_order_types


@pytest.fixture(scope="module")
def service_cluster(tmp_path_factory):
    with _owned_postgres(tmp_path_factory, kind="service") as cluster:
        yield cluster


@pytest.fixture
def service_database(service_cluster, request):
    return create_service_database(
        service_cluster.conninfo,
        bootstrap_token=service_cluster.bootstrap_token,
        instance_id=uuid4(),
        source_instance=UUID(INSTANCE),
        administrator_sid=ADMIN.sid,
        runtime_password="synthetic-service-fixture-password" * 2,
        baseline=Baseline(
            source_id="selected-shared-store",
            capture_sha256="a" * 64,
            values=request.param if hasattr(request, "param") else baseline(),
        ),
    )


def test_new_enrollment_preserves_explicit_policy_without_seeding(service_database):
    with service_database.pooled() as database:
        policy = PolicyService(database, source_instance=UUID(INSTANCE))
        selected = policy.read(ADMIN)
        assert selected.values == baseline()
        assert selected.revision == 1 and selected.cursor == 0 and selected.generation_id is None
        assert policy.change_type_default(ADMIN, change()).status == "applied"
        assert policy.read(ADMIN).revision == 2


@pytest.mark.parametrize("both", [False, True])
def test_sub_assembly_upgrade_publishes_once_and_preserves_import_and_replay(service_cluster, both):
    source = baseline().model_dump()
    old = source["part_types"][0] | {"name": "Sub_Assembly", "description": "Old definition", "is_work_order": True}
    target = old | {"name": "SUB ASSEMBLY", "description": "Keep this definition", "is_work_order": False}
    source["part_types"] += (old, target) if both else (old,)
    assigned = source["overrides"][0] | {"part_number": "LEGACY", "ticket_type": old["name"], "locate": "BENCH"}
    source["overrides"] += (assigned,)
    original = PolicyValues.model_validate(source)
    database = create_service_database(
        service_cluster.conninfo,
        bootstrap_token=service_cluster.bootstrap_token,
        instance_id=uuid4(),
        source_instance=UUID(INSTANCE),
        administrator_sid=ADMIN.sid,
        runtime_password="synthetic-test" * 4,
        baseline=Baseline(source_id="legacy-import", capture_sha256="b" * 64, values=original),
    )
    with database.pooled() as pool:
        policy = PolicyService(pool, source_instance=UUID(INSTANCE))
        command = change()
        result = policy.change_type_default(ADMIN, command)
        previous = policy.read(ADMIN)
        with ThreadPoolExecutor(max_workers=2) as workers:
            list(workers.map(lambda _: policy.upgrade_sub_assembly(), range(2)))
        current = policy.read(ADMIN)
        assert (current.revision, current.cursor) == (previous.revision + 1, previous.cursor + 1)
        assert policy.retained_values(1) == original
        assert policy.retained_values(previous.revision) == previous.values
        assert policy.change_type_default(ADMIN, command) == result
        expected = previous.values.model_dump()
        expected["part_types"] = expected["part_types"][:2] + ((target if both else old | {"name": target["name"]}),)
        expected["overrides"] = (source["overrides"][0], assigned | {"ticket_type": "SUB ASSEMBLY"})
        assert current.values == PolicyValues.model_validate(expected)
        # A queued calculation may still refer to the previous immutable revision after restart.
        retained = policy.retained_values(previous.revision)
        assert retained.inputs() == current.values.inputs()
        enabled = resolve_work_order_types(["SUB_ASSEMBLY"], retained.inputs().configuration.list_part_types())
        assert enabled == ([] if both else ["SUB ASSEMBLY"])
        rows = [{"part_number": "LEGACY", "ticket_type": "SUB ASSEMBLY"}]
        table = {"aerial_parts": ["ROOT"], "items": rows, "table_id": "same"}
        query = {
            "filter_types": ["SUB_ASSEMBLY"],
            "visible_parts": ["LEGACY"],
            "table_id": "same",
            "filter_needs_only": False,
        }
        assert select_report_items(table, query) == rows
        with pytest.raises(ReportSelectionError) as stale:
            select_report_items(table, query | {"table_id": "older"})
        assert stale.value.code == "stale_table"
        duplicate = CreatePartType(
            command_id=uuid4(),
            expected_revision=current.revision,
            value=TypeDefinition(name="sub_assembly", color="#123456"),
        )
        assert policy.create_type(ADMIN, duplicate).reason == "duplicate_part_type"
        with pool.connect() as connection:
            row = connection.execute("SELECT baseline_policy_sha256 FROM companion_service.enrollment").fetchone()
            assert row["baseline_policy_sha256"] == original.digest


@pytest.mark.parametrize("both", [False, True])
def test_postgres_legacy_sub_assembly_migration_keeps_destination_settings(service_cluster, both):
    migration = Path(__file__).parents[1] / "pcmrp/migrations/030_sub_assembly_name.sql"
    with psycopg.connect(service_cluster.conninfo) as connection:
        connection.execute("CREATE TEMP TABLE part_types(name text PRIMARY KEY, description text)")
        connection.execute("CREATE TEMP TABLE overrides(ticket_type text, notes text)")
        connection.execute("INSERT INTO part_types VALUES ('SUB_ASSEMBLY','original'),('CNC Plasma','plasma')")
        connection.execute("INSERT INTO overrides VALUES ('sub_assembly','keep'),('CNC Plasma','plasma')")
        if both:
            connection.execute("INSERT INTO part_types VALUES ('SUB ASSEMBLY','preferred')")
        for _ in range(2):
            connection.execute(migration.read_text(encoding="utf-8"))
            assert connection.execute("SELECT * FROM part_types ORDER BY name").fetchall() == [
                ("CNC Plasma", "plasma"),
                ("SUB ASSEMBLY", "preferred" if both else "original"),
            ]
            assert connection.execute("SELECT * FROM overrides ORDER BY ticket_type").fetchall() == [
                ("CNC Plasma", "plasma"),
                ("SUB ASSEMBLY", "keep"),
            ]


def test_runtime_cannot_bootstrap_or_rewrite_identity_and_history(service_database):
    for statement in (
        "UPDATE companion_service.enrollment SET baseline_source_id='different'",
        "UPDATE companion_service.state SET instance_id=gen_random_uuid()",
        "UPDATE companion_service.policy_versions SET sha256=repeat('0',64)",
        "UPDATE companion_service.principals SET enabled=false",
        "CREATE TABLE public.unexpected (value integer)",
        "CREATE TEMP TABLE unexpected (value integer)",
        "CREATE ROLE unexpected",
    ):
        with service_database.connect() as connection, pytest.raises(psycopg.errors.InsufficientPrivilege):
            connection.execute(statement)


def test_bootstrap_rejects_pilot_cluster_before_mutation(local_postgres):
    with pytest.raises(EnrollmentMismatch):
        create_service_database(
            local_postgres.conninfo,
            bootstrap_token=local_postgres.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="synthetic-service-fixture-password" * 2,
            baseline=Baseline(source_id="selected-shared-store", capture_sha256="a" * 64, values=baseline()),
        )


def test_existing_enrollment_is_never_adopted_or_reseeded(service_database, service_cluster):
    with pytest.raises(EnrollmentMismatch):
        create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=service_database.instance_id,
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="synthetic-service-fixture-password" * 2,
            baseline=Baseline(source_id="different-store", capture_sha256="b" * 64, values=baseline()),
        )
    with service_database.connect() as connection:
        assert (
            connection.execute("SELECT baseline_source_id FROM companion_service.enrollment").fetchone()[
                "baseline_source_id"
            ]
            == "selected-shared-store"
        )


@pytest.mark.parametrize("mutation", ["digest", "identity", "privilege", "baseline_payload", "baseline_digest"])
def test_runtime_rechecks_enrollment_on_reused_sessions(service_database, service_cluster, mutation):
    with service_database.pooled() as database:
        with database.connect():
            pass
        if mutation == "baseline_payload":
            PolicyService(database, source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
        with psycopg.connect(
            make_conninfo(service_cluster.conninfo, dbname=f"pcmrp_service_{database.instance_id.hex}")
        ) as owner:
            if mutation == "digest":
                owner.execute("UPDATE companion_service.enrollment SET schema_sha256=repeat('0',64)")
            elif mutation == "identity":
                owner.execute("UPDATE companion_service.enrollment SET source_instance_id=gen_random_uuid()")
            elif mutation == "baseline_digest":
                owner.execute("UPDATE companion_service.enrollment SET baseline_payload_sha256=sha256('changed')")
            elif mutation == "baseline_payload":
                owner.execute(
                    "UPDATE companion_service.policy_versions SET payload=jsonb_set(payload,"
                    "'{part_types,0,default_lead_time_days}','99'::jsonb) WHERE revision=1"
                )
            else:
                owner.execute(
                    sql.SQL("ALTER ROLE {} CREATEDB").format(
                        sql.Identifier(f"service_runtime_{database.instance_id.hex}")
                    )
                )
        with pytest.raises(EnrollmentMismatch):
            with database.connect():
                pass


def test_wrong_target_is_rejected_before_connection(service_database, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Unenrolled target reached PostgreSQL")

    monkeypatch.setattr(psycopg, "connect", forbidden)
    for connection in (
        make_conninfo(service_database.conninfo, dbname="postgres"),
        make_conninfo(service_database.conninfo, host="192.0.2.1"),
        make_conninfo(service_database.conninfo, options="-c role=postgres"),
    ):
        with pytest.raises(EnrollmentMismatch):
            replace(service_database, conninfo=connection).connect()


def enrollment_arguments(cluster):
    return dict(
        bootstrap_token=cluster.bootstrap_token,
        instance_id=uuid4(),
        source_instance=UUID(INSTANCE),
        administrator_sid=ADMIN.sid,
        runtime_password="synthetic-service-fixture-password" * 2,
        baseline=Baseline(source_id="selected-shared-store", capture_sha256="a" * 64, values=baseline()),
    )


def test_wrong_bootstrap_token_changes_no_database_or_role(service_cluster):
    fields = enrollment_arguments(service_cluster) | {"bootstrap_token": uuid4()}
    with pytest.raises(EnrollmentMismatch, match="not enrolled"):
        create_service_database(service_cluster.conninfo, **fields)
    with psycopg.connect(service_cluster.conninfo) as owner:
        assert (
            owner.execute(
                "SELECT count(*) FROM pg_database WHERE datname=%s", (f"pcmrp_service_{fields['instance_id'].hex}",)
            ).fetchone()[0]
            == 0
        )
        assert (
            owner.execute(
                "SELECT count(*) FROM pg_roles WHERE rolname=%s", (f"service_owner_{fields['instance_id'].hex}",)
            ).fetchone()[0]
            == 0
        )


def test_partial_installation_rolls_back_schema_and_never_retries(service_cluster, monkeypatch, tmp_path):
    from book_builder.service import enrollment

    invalid = tmp_path / "synthetic_failure.sql"
    invalid.write_text("SELECT 1/0;", encoding="utf-8")
    original = enrollment.migration_files
    monkeypatch.setattr(enrollment, "migration_files", lambda: original() + (invalid,))
    fields = enrollment_arguments(service_cluster)
    with pytest.raises(psycopg.errors.DivisionByZero):
        create_service_database(service_cluster.conninfo, **fields)
    name = f"pcmrp_service_{fields['instance_id'].hex}"
    role = f"service_runtime_{fields['instance_id'].hex}"
    with psycopg.connect(make_conninfo(service_cluster.conninfo, dbname=name)) as owner:
        assert owner.execute("SELECT count(*) FROM pg_namespace WHERE nspname='companion_service'").fetchone()[0] == 0
        assert not owner.execute("SELECT has_database_privilege(%s,%s,'CONNECT')", (role, name)).fetchone()[0]
    with pytest.raises(EnrollmentMismatch, match="already exists"):
        create_service_database(service_cluster.conninfo, **fields)


def test_unrelated_database_prevents_bootstrap_without_touching_its_access(service_cluster):
    name = "unrelated_fixture_" + uuid4().hex
    fields = enrollment_arguments(service_cluster)
    with psycopg.connect(service_cluster.conninfo, autocommit=True) as owner:
        owner.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        before = owner.execute("SELECT datacl FROM pg_database WHERE datname=%s", (name,)).fetchone()
        try:
            with pytest.raises(EnrollmentMismatch, match="unrelated"):
                create_service_database(service_cluster.conninfo, **fields)
            assert owner.execute("SELECT datacl FROM pg_database WHERE datname=%s", (name,)).fetchone() == before
        finally:
            # Exact new fixture database on this owned test cluster only.
            owner.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(name)))


def test_lost_create_acknowledgment_leaves_database_closed(service_database, service_cluster, monkeypatch):
    fields = enrollment_arguments(service_cluster)
    name = f"pcmrp_service_{fields['instance_id'].hex}"
    original = psycopg.Connection.execute

    def lost_ack(connection, statement, *args, **kwargs):
        cursor = original(connection, statement, *args, **kwargs)
        text = statement if isinstance(statement, str) else statement.as_string(connection)
        if text.startswith("CREATE DATABASE") and name in text:
            raise OSError("Synthetic lost CREATE acknowledgment")
        return cursor

    monkeypatch.setattr(psycopg.Connection, "execute", lost_ack)
    with pytest.raises(OSError, match="lost CREATE"):
        create_service_database(service_cluster.conninfo, **fields)
    with psycopg.connect(service_cluster.conninfo) as owner:
        assert owner.execute("SELECT datallowconn FROM pg_database WHERE datname=%s", (name,)).fetchone() == (False,)
    with pytest.raises(psycopg.OperationalError, match="not currently accepting connections"):
        psycopg.connect(make_conninfo(service_database.conninfo, dbname=name))


def test_service_sessions_survive_owned_database_restart(service_database, service_cluster):
    with service_database.pooled() as database:
        policy = PolicyService(database, source_instance=UUID(INSTANCE))
        command = change()
        result = policy.change_type_default(ADMIN, command)
        service_cluster.restart()
        assert policy.read(ADMIN).revision == 2
        assert policy.change_type_default(ADMIN, command) == result


def test_real_service_database_runs_signed_inventory_and_current_roles(
    service_database,
    service_cluster,
    signing_key,  # noqa: F811
    tmp_path,
):
    root = tmp_path / "generations"
    root.mkdir()
    with service_database.pooled() as database:
        sources = SourcePublications(database, generations=root, source_instance=UUID(INSTANCE))
        first = generation(root, stock=-2)
        sources.publish(first, expected_generation=None)
        operations = InventoryOperations(
            signing_key.public_key(), database, generations=root, source_instance=UUID(INSTANCE)
        )
        app = InventoryBackend(operations, "127.0.0.1:18446")

        async def read():
            value = request(body=b'{"search":"COMP"}')
            token = sign(signing_key, operations.admission, value)
            return await exchange(app, scope_for(value, token), value.body)

        try:
            status, value = asyncio.run(read())
            assert status == 200 and value["result"]["items"][0]["to_make"] == 7
            second = generation(root, stock=5)
            sources.publish(second, expected_generation=first.generation_id)
            status, value = asyncio.run(read())
            assert status == 200 and value["result"]["items"][0]["to_make"] == 0
            assert value["generation_id"] == second.generation_id
            with psycopg.connect(
                make_conninfo(service_cluster.conninfo, dbname=f"pcmrp_service_{database.instance_id.hex}")
            ) as owner:
                owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
            assert asyncio.run(read()) == (403, {"error": "forbidden"})
        finally:
            app.close()
            operations.close()

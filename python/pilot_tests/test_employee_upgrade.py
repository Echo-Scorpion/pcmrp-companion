"""Upgrade a populated private service while retaining existing operator-owned work."""

import asyncio
import os
import subprocess
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Actor
from book_builder.service import user_schema
from book_builder.service.enrollment import Baseline, create_service_database
from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
from pilot_tests.test_individual_service import library as library
from pilot_tests.test_inventory_admission import signing_key as signing_key
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster  # noqa: F401
from pilot_tests.test_service_individual_api import api as api
from pilot_tests.test_service_individual_api import body, generate_document
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline
from pilot_tests.test_service_users import FLAGS
from tests.test_source_generation import INSTANCE


@pytest.fixture
def service_database(service_cluster, monkeypatch):  # noqa: F811
    # Last released package installed all the same workflow/ECN extensions, without employee credentials.
    with monkeypatch.context() as previous:
        previous.setattr(user_schema, "create_managed_schema", lambda *_: None)
        return create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="synthetic-test-password" * 3,
            baseline=Baseline(source_id="previous", capture_sha256="a" * 64, values=baseline()),
        )


@pytest.mark.timeout(120, func_only=True)
def test_upgrade_keeps_windows_operator_work_and_permissions_private(api, reports, library, service_cluster):  # noqa: F811
    _, service, _, send = api
    database = reports[5]
    owner = reports[4]
    original = body(reports, library[1])
    owner.execute(
        "SELECT companion_service.save_employee(%s,%s,1,%s,true,true,false,false,true,true,false)",
        (ADMIN.sid, OPERATOR.sid, r"OFFICE\PriorEmployee"),
    )
    saved_grants = owner.execute("SELECT * FROM companion_service.principals WHERE sid=%s", (OPERATOR.sid,)).fetchone()
    assert owner.execute("SELECT to_regclass('companion_service.employee_credentials')").fetchone() == (None,)

    async def operator(path, payload, **options):
        return await send(path, payload, actor=OPERATOR, **options)

    async def run():
        with service.worker():
            selected = original | {"expected_context": original["expected_context"] | {"actor_sid": OPERATOR.sid}}
            document = await generate_document(operator, service, selected)
            job = {"job_id": document["job_id"]}
            packet = document["pdf"]["packets"][0]["artifact"]
            pdf = job | {"artifact_id": packet["artifact_id"], "sha256": packet["sha256"]}
            before = await operator("/work-orders/pdf-content", pdf)
            assert before[0] == 200
            for installed in (True, False):
                receipt = user_schema.install_users_schema(
                    service_cluster.conninfo, bootstrap_token=service_cluster.bootstrap_token, runtime=database
                )
                assert receipt["installed"] is installed
            assert (
                owner.execute("SELECT * FROM companion_service.principals WHERE sid=%s", (OPERATOR.sid,)).fetchone()
                == saved_grants
            )
            access = await operator("/users/access", {})
            assert access[1]["permissions"] == FLAGS | {
                "assign_part_types": True,
                "edit_bom_drafts": True,
                "submit_suggestions": True,
            }
            assert await operator("/work-orders/job-status", job) == (200, document)
            assert await operator("/work-orders/pdf-content", pdf) == before
            created = await send(
                "/users/create-managed",
                {
                    "expected_context": original["expected_context"],
                    "username": "NewPerson",
                    "display_name": "New Person",
                    "permissions": FLAGS,
                    "temporary_password": TEMP,
                },
                command_id=str(uuid4()),
            )
            assert created[0] == 200
            signed = await send(
                "/auth/activate",
                {"username": "NewPerson", "temporary_password": TEMP, "new_password": PERSONAL},
                actor=Actor(BOOTSTRAP_SUBJECT, uuid4()),
            )
            member = Actor(session(signed), uuid4())
            assert (await send("/inventory/query", {"search": "COMP"}, actor=member))[0] == 200
            assert (await send("/users/list", {}, actor=member))[0] == 403
            assert await send("/work-orders/job-status", job, actor=member) == (404, {"error": "not_found"})
            assert await send("/work-orders/pdf-content", pdf, actor=member) == (404, {"error": "not_found"})

    asyncio.run(run())

    # Restore a complete post-upgrade pg_dump to a second database on this
    # disposable cluster. Retain actual owner/runtime grants and verify the
    # access schema as the runtime, with private work and credentials present.
    restored = "employee_restore_" + uuid4().hex
    connection = conninfo_to_dict(service_cluster.conninfo)
    env = service_cluster.environment | {
        "PGHOST": connection["host"],
        "PGPORT": connection["port"],
        "PGUSER": connection["user"],
        "PGPASSWORD": connection["password"],
    }
    source = conninfo_to_dict(database.conninfo)
    bins = Path(service_cluster.executable).parent
    suffix = ".exe" if os.name == "nt" else ""
    archive = service_cluster.root / (restored + ".dump")
    subprocess.run(
        [str(bins / ("pg_dump" + suffix)), "-Fc", "-f", str(archive), source["dbname"]],
        env=env,
        check=True,
        timeout=60,
        capture_output=True,
    )
    with psycopg.connect(service_cluster.conninfo, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(restored)))
        try:
            subprocess.run(
                [str(bins / ("pg_restore" + suffix)), "--exit-on-error", "-d", restored, str(archive)],
                env=env,
                check=True,
                timeout=60,
                capture_output=True,
            )
            from psycopg.rows import dict_row

            with psycopg.connect(
                make_conninfo(service_cluster.conninfo, dbname=restored), row_factory=dict_row
            ) as copied:
                copied.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(source["user"])))
                user_schema.verify_users_extension(copied)
                assert (
                    copied.execute("SELECT count(*) AS n FROM companion_service.employee_credentials").fetchone()["n"]
                    == 1
                )
                assert copied.execute("SELECT count(*) AS n FROM companion_service.report_jobs").fetchone()["n"] > 0
        finally:
            admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(restored)))
            archive.unlink(missing_ok=True)

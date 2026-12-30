"""Authenticated Report preparation/status over durable enrolled claims."""

import asyncio
import json
from uuid import UUID, uuid4

import psycopg
import pytest

from book_builder.service import runtime
from book_builder.service.api import InventoryOperations, openapi
from book_builder.service.http import InventoryBackend
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy import PolicyService
from book_builder.service.report_work import PREPARATION_ERRORS as ERRORS
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import sign, signing_key  # noqa: F401
from pilot_tests.test_inventory_http import request
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import coordinator
from pilot_tests.test_report_service import request as selection
from pilot_tests.test_runtime_documents import command as runtime_command
from pilot_tests.test_runtime_documents import document_runtime  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401
from tests.test_source_generation import INSTANCE


@pytest.fixture
def api(reports, signing_key, tmp_path):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, execution):
        operations = InventoryOperations(
            signing_key.public_key(),
            reports[5],
            generations=reports[3],
            source_instance=UUID(INSTANCE),
            views=LocalInventoryViews(),
            reports=service,
        )
        app = InventoryBackend(operations, "127.0.0.1:18446")

        async def send(path, body, *, command_id="", actor=ADMIN):
            value = request(path, json.dumps(body, allow_nan=False).encode(), command_id=command_id)
            token = sign(signing_key, operations.admission, value, changes={"sub": actor.sid})
            return await exchange(app, scope_for(value, token), value.body)

        yield operations, service, execution, send
        app.close()
        operations.close()


def body(reports, command=None):  # noqa: F811
    command = command or selection(reports)
    return command.model_dump(mode="json", exclude={"command_id"}) | {
        "expected_context": {"instance_id": str(reports[5].instance_id), "actor_sid": ADMIN.sid},
        "policy_revision": str(command.policy_revision),
    }


def test_authenticated_prepare_completion_and_exact_replay_expose_only_reviewed_view(api, reports):  # noqa: F811
    _, service, execution, send = api
    command = selection(reports)
    prepared_body = body(reports, command)

    async def exercise():
        with service.worker():
            status, admitted = await send("/reports/prepare", prepared_body, command_id=str(command.command_id))
            assert status == 200 and admitted["state"] == "queued" and admitted["reviewed"] is None
            assert await asyncio.to_thread(service.step)
            status, completed = await send("/reports/status", {"preparation_id": admitted["preparation_id"]})
            assert status == 200 and completed["state"] == "completed" and completed["state_revision"] == "3"
            assert completed["reviewed"]["preparation_id"] == completed["preparation_id"]
            assert completed["reviewed"]["drawing_problems"] == []
            assert "resource" not in json.dumps(completed) and str(execution.workspace) not in json.dumps(completed)
            PolicyService(reports[5], source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
            assert await send("/reports/prepare", prepared_body, command_id=str(command.command_id)) == (200, completed)
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1

    asyncio.run(exercise())


def test_changed_command_stale_basis_context_and_full_queue_remain_distinct(api, reports):  # noqa: F811
    _, _, execution, send = api
    command = selection(reports)
    original = body(reports, command)

    async def exercise():
        assert (await send("/reports/prepare", original, command_id=str(command.command_id)))[0] == 200
        changed = original | {"visible_parts": []}
        status, conflict = await send("/reports/prepare", changed, command_id=str(command.command_id))
        assert status == 409 and conflict["reason"] == "changed_command"
        status, stale = await send("/reports/prepare", original | {"policy_revision": "2"}, command_id=str(uuid4()))
        assert status == 409 and stale["reason"] == "stale_basis"
        foreign_context = original | {"expected_context": original["expected_context"] | {"instance_id": str(uuid4())}}
        assert await send("/reports/prepare", foreign_context, command_id=str(uuid4())) == (
            409,
            {"error": "context_changed"},
        )
        for _ in range(7):
            assert (await send("/reports/prepare", original, command_id=str(uuid4())))[0] == 200
        assert await send("/reports/prepare", original, command_id=str(uuid4())) == (503, {"error": "capacity"})
        assert not list(execution.workspace.glob("*/*/launch.json"))
        assert (await send("/reports/prepare", original, command_id=str(command.command_id)))[0] == 200

    asyncio.run(exercise())


def test_status_requires_current_person_grant_and_never_reveals_other_person_job(api, reports):  # noqa: F811
    _, _, _, send = api

    async def exercise():
        status, admitted = await send("/reports/prepare", body(reports), command_id=str(uuid4()))
        assert status == 200
        query = {"preparation_id": admitted["preparation_id"]}
        assert await send("/reports/status", query, actor=OPERATOR) == (404, {"error": "not_found"})
        assert await send("/reports/status", {"preparation_id": uuid4().hex}) == (404, {"error": "not_found"})
        reports[4].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
        assert await send("/reports/status", query) == (403, {"error": "forbidden"})

    asyncio.run(exercise())


def test_preparation_status_cannot_project_another_operation(api, reports):  # noqa: F811
    from book_builder.service.report_work import CalculateReportTable

    _, service, _, send = api
    command = selection(reports)
    table = CalculateReportTable(
        command_id=uuid4(),
        generation_id=command.generation_id,
        policy_revision=command.policy_revision,
        business_date=command.business_date,
        sales_order=command.sales_order,
    )
    admitted = service.admit(ADMIN, table)
    assert asyncio.run(send("/reports/status", {"preparation_id": admitted.job_id.hex})) == (
        404,
        {"error": "not_found"},
    )


def test_native_business_rejection_is_a_durable_typed_outcome(api, reports):  # noqa: F811
    _, service, execution, send = api
    command = selection(reports)
    missing = body(reports, command) | {"sales_order": ["MISSING-ORDER"]}

    async def exercise():
        with service.worker():
            status, admitted = await send("/reports/prepare", missing, command_id=str(command.command_id))
            assert status == 200
            assert await asyncio.to_thread(service.step)
            status, outcome = await send("/reports/status", {"preparation_id": admitted["preparation_id"]})
            assert status == 200 and outcome["state"] == "failed" and outcome["error"] == "no_units", (status, outcome)
            assert outcome["reviewed"] is None
            assert await send("/reports/prepare", missing, command_id=str(command.command_id)) == (200, outcome)
            assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1

    asyncio.run(exercise())


def test_transient_status_failure_preserves_the_durable_outcome_without_relaunch(api, reports, monkeypatch):  # noqa: F811
    _, service, execution, send = api
    command = selection(reports)
    payload = body(reports, command)

    async def exercise():
        with service.worker():
            status, admitted = await send("/reports/prepare", payload, command_id=str(command.command_id))
            assert status == 200
            assert await asyncio.to_thread(service.step)
            read = service.read
            calls = []

            def unavailable_once(*args, **kwargs):
                if not calls:
                    calls.append(True)
                    raise psycopg.errors.IdleInTransactionSessionTimeout("Synthetic expired read transaction")
                return read(*args, **kwargs)

            with monkeypatch.context() as patch:
                patch.setattr(service, "read", unavailable_once)
                query = {"preparation_id": admitted["preparation_id"]}
                assert await send("/reports/status", query) == (503, {"error": "unavailable"})
                status, completed = await send("/reports/status", query)
            assert status == 200 and completed["state"] == "completed", (status, completed)
            assert completed["reviewed"]["preparation_id"] == admitted["preparation_id"]
            assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1

    asyncio.run(exercise())


def test_actual_signed_gateway_prepare_and_status_reach_runtime(
    document_runtime,  # noqa: F811
    framework_signer,  # noqa: F811
):
    config, _, owners, _ = document_runtime
    command = runtime_command(config)
    payload = command.model_dump(mode="json", exclude={"command_id"}) | {
        "expected_context": {"instance_id": str(config.database.instance_id), "actor_sid": ADMIN.sid},
        "policy_revision": str(command.policy_revision),
    }

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)

            async def send(path, body, command_id=""):
                value = request(path, json.dumps(body).encode(), command_id=command_id)
                result = await asyncio.to_thread(
                    framework_signer,
                    value,
                    publication["audience"],
                    surface="service",
                    binary=True,
                    endpoint=publication["endpoint"],
                    certificate_sha256=publication["certificate_sha256"],
                )
                assert result.returncode == 0, result.stderr.decode()
                head, _, body = result.stdout.partition(b"\n")
                return json.loads(head)["status"], json.loads(body)

            status, admitted = await send("/reports/prepare", payload, str(command.command_id))
            assert status == 200
            async with asyncio.timeout(15):
                while True:
                    status, completed = await send("/reports/status", {"preparation_id": admitted["preparation_id"]})
                    assert status == 200
                    if completed["state"] == "completed":
                        break
                    assert completed["state"] in {"queued", "running"}
                    await asyncio.sleep(0.05)
            assert completed["reviewed"]["preparation_id"] == admitted["preparation_id"]
            assert "resource" not in json.dumps(completed) and str(config.runtime) not in json.dumps(completed)
        finally:
            await stop(config, task)
        assert not owners[0]._thread.is_alive()

    asyncio.run(exercise())


@pytest.mark.parametrize("field", ["output_path", "actor_sid", "role", "quantity", "conninfo", "generation_path"])
def test_prepare_rejects_client_authority_paths_and_quantities(api, reports, field):  # noqa: F811
    _, _, execution, send = api
    invalid = body(reports) | {field: "untrusted"}
    assert asyncio.run(send("/reports/prepare", invalid, command_id=str(uuid4()))) == (400, {"error": "invalid"})
    assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (0,)
    assert not list(execution.workspace.glob("*/*/launch.json"))


def test_unenrolled_report_runtime_is_unavailable_and_zero_command_is_invalid(api, reports):  # noqa: F811
    operations, _, _, send = api
    original = body(reports)
    assert asyncio.run(send("/reports/prepare", original, command_id=str(UUID(int=0)))) == (400, {"error": "invalid"})
    operations.reports = None
    assert asyncio.run(send("/reports/prepare", original, command_id=str(uuid4()))) == (503, {"error": "unavailable"})


def test_report_schema_keeps_command_header_and_all_finite_failures():
    schema = openapi()
    prepare = schema["paths"]["/reports/prepare"]["post"]
    status = schema["paths"]["/reports/status"]["post"]
    assert any(item["name"] == "X-PCMRP-Command-Id" for item in prepare["parameters"])
    assert all(item["name"] != "X-PCMRP-Command-Id" for item in status["parameters"])
    errors = schema["components"]["schemas"]["ReportPreparationResponse"]["properties"]["error"]["anyOf"][0]["enum"]
    assert set(errors) == ERRORS

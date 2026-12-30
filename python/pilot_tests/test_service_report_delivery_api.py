"""Authenticated table/generation/status/original delivery with no source writes."""

import asyncio
import base64
import json
from datetime import timedelta
from hashlib import sha256
from uuid import UUID, uuid4

import pytest

from book_builder.service import report_jobs, runtime
from book_builder.service.api import openapi
from book_builder.service.policy import PolicyService
from book_builder.service.report_artifacts import ReportContentQuery
from book_builder.service.report_work import ERRORS
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_http import request as http_request
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_report_service import coordinator
from pilot_tests.test_report_service import request as selection
from pilot_tests.test_runtime_documents import command as runtime_command
from pilot_tests.test_runtime_documents import document_runtime  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change
from pilot_tests.test_service_report_api import api as api
from pilot_tests.test_service_report_api import body
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE


def table_body(context, command):
    original = body(context, command)
    return {
        key: original[key]
        for key in (
            "expected_context",
            "generation_id",
            "policy_revision",
            "business_date",
            "aerials",
            "sales_order",
            "unit_types",
        )
    }


async def prepare_and_generate(send, service, context, *, before_generation=None):
    command = selection(context)
    payload = body(context, command)
    status, admitted = await send("/reports/prepare", payload, command_id=str(command.command_id))
    assert status == 200 and await asyncio.to_thread(service.step)
    status, prepared = await send("/reports/job-status", {"job_id": admitted["preparation_id"]})
    assert status == 200 and prepared["operation"] == "prepare" and prepared["reviewed"]
    request = {
        "expected_context": payload["expected_context"],
        "preparation_id": admitted["preparation_id"],
        "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
    }
    if before_generation is not None:
        before_generation()
    identity = str(uuid4())
    status, queued = await send("/reports/generate", request, command_id=identity)
    assert status == 200 and await asyncio.to_thread(service.step)
    status, completed = await send("/reports/job-status", {"job_id": queued["job_id"]})
    assert status == 200 and completed["state"] == "completed" and completed["pdf"]
    return request, identity, completed


def pdf_query(completed):
    artifact = completed["pdf"]["artifact"]
    return {"job_id": completed["job_id"], "artifact_id": artifact["artifact_id"], "sha256": artifact["sha256"]}


def test_public_table_prepare_generation_and_download_preserve_reviewed_basis(api, reports, monkeypatch):  # noqa: F811
    _, service, execution, send = api
    command = selection(reports)
    payload = table_body(reports, command)
    identity = str(uuid4())

    async def exercise():
        with service.worker():
            status, queued = await send("/reports/table", payload, command_id=identity)
            assert status == 200 and queued["operation"] == "table" and queued["table"] is None
            assert await asyncio.to_thread(service.step)
            status, table = await send("/reports/job-status", {"job_id": queued["job_id"]})
            assert status == 200 and table["table"]["table_id"] == command.table_id
            assert table["table"]["planning"]["writes_permitted"] is False
            assert any(row["part_number"] == "COMP" and row["net_needed"] == 7 for row in table["table"]["items"])
            later = command.business_date + timedelta(days=1)
            with monkeypatch.context() as patch:
                patch.setattr(report_jobs, "planning_as_of_date", lambda: later.isoformat())
                assert await send("/reports/table", payload, command_id=identity) == (200, table)

            def change_current():
                replacement = generation(reports[3], stock=-9)
                reports[1].publish(replacement, expected_generation=command.generation_id)
                PolicyService(reports[5], source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())

            request, render_identity, completed = await prepare_and_generate(
                send, service, reports, before_generation=change_current
            )
            assert await send("/reports/generate", request, command_id=render_identity) == (200, completed)
            status, chunk = await send("/reports/pdf-content", pdf_query(completed))
            assert status == 200 and chunk["next_offset"] is None
            original = base64.b64decode(chunk["data_base64"], validate=True)
            assert len(original) == completed["pdf"]["artifact"]["byte_length"]
            assert sha256(original).hexdigest() == completed["pdf"]["artifact"]["sha256"]
            assert completed["generation_id"] == command.generation_id and completed["policy_revision"] == "1"
            assert "relative_path" not in json.dumps(completed) and str(execution.workspace) not in json.dumps(chunk)
            assert len(list(execution.workspace.glob("*/*/launch.json"))) == 3

    asyncio.run(exercise())


@pytest.fixture
def completed(api, reports):  # noqa: F811
    _, service, execution, send = api
    with service.worker():
        request, identity, result = asyncio.run(prepare_and_generate(send, service, reports))
        yield service, execution, send, request, identity, result


def test_original_and_job_status_require_current_person_ownership(completed, reports):  # noqa: F811
    _, execution, send, _, _, result = completed

    async def exercise():
        for actor in (OPERATOR,):
            assert await send("/reports/job-status", {"job_id": result["job_id"]}, actor=actor) == (
                404,
                {"error": "not_found"},
            )
            assert await send("/reports/pdf-content", pdf_query(result), actor=actor) == (404, {"error": "not_found"})
        assert await send("/reports/pdf-content", pdf_query(result) | {"sha256": "f" * 64}) == (
            404,
            {"error": "not_found"},
        )
        assert await send("/reports/pdf-content", pdf_query(result) | {"job_id": uuid4().hex}) == (
            404,
            {"error": "not_found"},
        )
        reports[4].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
        try:
            assert await send("/reports/pdf-content", pdf_query(result)) == (403, {"error": "forbidden"})
            assert await send("/reports/job-status", {"job_id": result["job_id"]}) == (403, {"error": "forbidden"})
        finally:
            reports[4].execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (ADMIN.sid,))
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 2

    asyncio.run(exercise())


def test_revocation_during_original_read_releases_no_bytes(completed, reports, monkeypatch):  # noqa: F811
    from book_builder.service import report_service

    _, _, send, _, _, result = completed
    read = report_service.read_report_chunk

    def revoke(*args):
        value = read(*args)
        reports[4].execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
        return value

    with monkeypatch.context() as patch:
        patch.setattr(report_service, "read_report_chunk", revoke)
        try:
            assert asyncio.run(send("/reports/pdf-content", pdf_query(result))) == (403, {"error": "forbidden"})
        finally:
            reports[4].execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (ADMIN.sid,))


def test_two_original_reads_leave_status_and_inventory_available(completed, monkeypatch):
    import threading

    from book_builder.service import report_service

    _, _, send, _, _, result = completed
    read = report_service.read_report_chunk
    started, release = threading.Barrier(3), threading.Event()

    def hold(*args):
        value = read(*args)
        started.wait(timeout=10)
        if not release.wait(10):
            raise TimeoutError("Original-read fixture was not released")
        return value

    async def exercise():
        pending = [asyncio.create_task(send("/reports/pdf-content", pdf_query(result))) for _ in range(2)]
        try:
            await asyncio.to_thread(started.wait, timeout=10)
            assert await send("/reports/pdf-content", pdf_query(result)) == (503, {"error": "capacity"})
            assert (await send("/reports/job-status", {"job_id": result["job_id"]}))[0] == 200
            assert (await send("/inventory/query", {"limit": 1}))[0] == 200
        finally:
            release.set()
            replies = await asyncio.gather(*pending)
        assert [status for status, _ in replies] == [200, 200]
        assert replies[0] == replies[1]

    with monkeypatch.context() as patch:
        patch.setattr(report_service, "read_report_chunk", hold)
        asyncio.run(exercise())


def test_reopened_owner_serves_the_original_without_another_launch(completed, reports, tmp_path):  # noqa: F811
    _, execution, _, _, _, result = completed
    query = ReportContentQuery.model_validate_json(json.dumps(pdf_query(result)))
    with coordinator(reports, tmp_path, workspace=execution.workspace) as (reopened, _):
        chunk = reopened.content(ADMIN, query)
        original = base64.b64decode(chunk["data_base64"], validate=True)
        assert sha256(original).hexdigest() == result["pdf"]["artifact"]["sha256"]
        assert reopened.read(ADMIN, UUID(hex=result["job_id"])).state == "completed"
    assert len(list(execution.workspace.glob("*/*/launch.json"))) == 2


def test_missing_original_does_not_rewrite_history_or_generate_a_replacement(completed):
    _, execution, send, request, identity, result = completed
    targets = list(execution.workspace.glob("*/*/originals/" + result["pdf"]["artifact"]["artifact_id"] + ".pdf"))
    assert len(targets) == 1
    target = targets[0]
    preserved = target.with_suffix(".preserved")
    target.rename(preserved)

    async def exercise():
        assert await send("/reports/pdf-content", pdf_query(result)) == (404, {"error": "not_found"})
        assert await send("/reports/job-status", {"job_id": result["job_id"]}) == (200, result)
        assert await send("/reports/generate", request, command_id=identity) == (200, result)
        assert not target.exists() and len(list(execution.workspace.glob("*/*/launch.json"))) == 2

    try:
        asyncio.run(exercise())
    finally:
        preserved.rename(target)


def test_public_commands_reject_authority_and_never_admit_unsafe_inputs(api, reports):  # noqa: F811
    _, _, execution, send = api
    command = selection(reports)
    requests = (
        ("/reports/table", table_body(reports, command)),
        (
            "/reports/generate",
            {"expected_context": body(reports, command)["expected_context"], "preparation_id": uuid4().hex},
        ),
    )

    async def exercise():
        for path, payload in requests:
            for field in ("actor_sid", "role", "quantity", "output_path", "conninfo", "relative_path"):
                assert await send(path, payload | {field: "untrusted"}, command_id=str(uuid4())) == (
                    400,
                    {"error": "invalid"},
                )
            assert await send(path, payload, command_id=str(UUID(int=0))) == (400, {"error": "invalid"})
        for field in ("generation_id", "policy_revision", "business_date", "table_id"):
            assert await send("/reports/generate", requests[1][1] | {field: "untrusted"}, command_id=str(uuid4())) == (
                400,
                {"error": "invalid"},
            )
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (0,)
        assert not list(execution.workspace.glob("*/*/launch.json"))

    asyncio.run(exercise())


def test_report_work_schema_keeps_commands_and_reads_distinct():
    schema = openapi()
    for path in ("table", "generate"):
        assert any(
            item["name"] == "X-PCMRP-Command-Id" for item in schema["paths"]["/reports/" + path]["post"]["parameters"]
        )
    for path in ("job-status", "pdf-content"):
        assert all(
            item["name"] != "X-PCMRP-Command-Id" for item in schema["paths"]["/reports/" + path]["post"]["parameters"]
        )
    errors = schema["components"]["schemas"]["ReportWorkResponse"]["properties"]["error"]["anyOf"][0]["enum"]
    assert set(errors) == ERRORS


def test_actual_framework_gateway_runs_table_to_original_pdf(document_runtime, framework_signer):  # noqa: F811
    config, _, _, _ = document_runtime
    command = runtime_command(config)
    context = {"instance_id": str(config.database.instance_id), "actor_sid": ADMIN.sid}
    preparation = command.model_dump(mode="json", exclude={"command_id"}) | {
        "expected_context": context,
        "policy_revision": str(command.policy_revision),
    }
    table = {
        key: preparation[key]
        for key in (
            "expected_context",
            "generation_id",
            "policy_revision",
            "business_date",
            "aerials",
            "sales_order",
            "unit_types",
        )
    }

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)

            async def send(path, body, identity=""):
                value = http_request(path, json.dumps(body).encode(), command_id=identity)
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
                head, _, payload = result.stdout.partition(b"\n")
                return json.loads(head)["status"], json.loads(payload)

            async def wait(job_id):
                async with asyncio.timeout(15):
                    while True:
                        status, result = await send("/reports/job-status", {"job_id": job_id})
                        assert status == 200
                        if result["state"] not in {"queued", "running"}:
                            assert result["state"] == "completed", result["error"]
                            return result
                        await asyncio.sleep(0.05)

            status, queued = await send("/reports/table", table, str(uuid4()))
            assert status == 200
            reviewed_table = await wait(queued["job_id"])
            assert reviewed_table["table"]["table_id"] == command.table_id
            status, queued = await send("/reports/prepare", preparation, str(command.command_id))
            assert status == 200
            prepared = await wait(queued["preparation_id"])
            status, queued = await send(
                "/reports/generate",
                {
                    "expected_context": context,
                    "preparation_id": prepared["job_id"],
                    "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
                },
                str(uuid4()),
            )
            assert status == 200
            completed = await wait(queued["job_id"])
            status, content = await send("/reports/pdf-content", pdf_query(completed))
            assert status == 200
            original = base64.b64decode(content["data_base64"], validate=True)
            assert (
                original.startswith(b"%PDF-") and sha256(original).hexdigest() == completed["pdf"]["artifact"]["sha256"]
            )
            assert len(original) == completed["pdf"]["artifact"]["byte_length"]
            assert len(list(config.reports.workspace.glob("*/*/process.json"))) == 3
        finally:
            await stop(config, task)

    asyncio.run(exercise())

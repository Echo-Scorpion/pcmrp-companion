"""Authenticated Individual preparation, retained generation and original delivery."""

import asyncio
import base64
import json
from dataclasses import replace
from hashlib import sha256
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from book_builder.service import runtime
from book_builder.service.api import InventoryOperations
from book_builder.service.http import InventoryBackend
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.store import Actor
from pilot_tests.test_framework_signer import framework_signer as framework_signer
from pilot_tests.test_frozen_document_worker import frozen_worker  # noqa: F401
from pilot_tests.test_individual_service import command, coordinator
from pilot_tests.test_individual_service import library as library
from pilot_tests.test_inventory_admission import sign
from pilot_tests.test_inventory_admission import signing_key as signing_key
from pilot_tests.test_inventory_http import request as http_request
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_runtime_documents import command as runtime_command
from pilot_tests.test_runtime_documents import document_runtime as document_runtime
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401
from tests.test_source_generation import INSTANCE


@pytest.fixture
def api(reports, library, signing_key, tmp_path, request):  # noqa: F811
    publications, _generation, _completed = library
    executable = request.getfixturevalue("frozen_worker") if getattr(request, "param", "source") == "frozen" else None
    with coordinator(reports, tmp_path, publications, executable=executable) as (service, execution):
        operations = InventoryOperations(
            signing_key.public_key(),
            reports[5],
            generations=reports[3],
            source_instance=UUID(INSTANCE),
            views=LocalInventoryViews(),
            library_publications=publications,
            reports=service,
        )
        app = InventoryBackend(operations, "127.0.0.1:18446")

        async def send(path, body, *, command_id="", actor=ADMIN):
            value = http_request(path, json.dumps(body, allow_nan=False).encode(), command_id=command_id)
            token = sign(signing_key, operations.admission, value, changes={"sub": actor.sid})
            return await exchange(app, scope_for(value, token), value.body)

        try:
            yield operations, service, execution, send
        finally:
            app.close()
            operations.close()


def body(context, generation):
    selected = command(context, generation)
    return selected.model_dump(mode="json", exclude={"command_id", "document_kind"}) | {
        "expected_context": {"instance_id": str(context[5].instance_id), "actor_sid": ADMIN.sid},
        "policy_revision": str(selected.policy_revision),
    }


@pytest.mark.parametrize("api", ["source", "frozen"], indirect=True)
def test_public_manual_bom_is_an_owned_unit_calculation_with_exact_replay(
    api,
    reports,  # noqa: F811
    library,  # noqa: F811
):
    _operations, service, execution, send = api
    selection = body(reports, library[1])
    selection = {
        name: selection[name] for name in ("expected_context", "generation_id", "policy_revision", "business_date")
    }
    selection["part_number"] = "UTLN-TEST"

    async def exercise():
        with service.worker():
            identity = str(uuid4())
            status, admitted = await send("/work-orders/bom", selection, command_id=identity)
            assert status == 200 and admitted["operation"] == "table" and admitted["bom"] is None
            assert await send("/reports/job-status", {"job_id": admitted["job_id"]}) == (404, {"error": "not_found"})
            assert await asyncio.to_thread(service.step)
            status, completed = await send("/work-orders/job-status", {"job_id": admitted["job_id"]})
            assert status == 200 and completed["state"] == "completed"
            result = completed["bom"]
            assert result["bom_id"] == admitted["job_id"] and result["unit_quantity"] == 1
            assert result["root"]["children"][0]["qty_required"] == 10
            assert result["root"]["children"][0]["ticket_type"] == "CNC Plasma"
            assert "override_print_file" not in json.dumps(result)
            assert await send("/work-orders/bom", selection, command_id=identity) == (200, completed)
            assert len(list(execution.workspace.glob("*/*/process.json"))) == 1

    asyncio.run(exercise())


@pytest.mark.parametrize("api", ["source", "frozen"], indirect=True)
def test_authenticated_individual_flow_retains_manual_packets_and_exact_original_downloads(
    api,
    reports,  # noqa: F811
    library,  # noqa: F811
):
    _operations, service, execution, send = api
    selected = body(reports, library[1])

    async def exercise():
        with service.worker():
            identity = str(uuid4())
            status, prepared = await send("/work-orders/prepare", selected, command_id=identity)
            assert status == 200 and prepared["operation"] == "prepare" and prepared["reviewed"] is None
            assert await asyncio.to_thread(service.step)
            status, prepared = await send("/work-orders/job-status", {"job_id": prepared["job_id"]})
            assert status == 200 and prepared["state"] == "completed"
            review = prepared["reviewed"]
            assert [(row["part_number"], row["qty"]) for row in review["packets"]] == [("COMP", 3)]
            assert review["packets"][0]["root"]["qty_required"] == 3
            assert review["packets"][0]["root"]["ticket_type"] == "CNC Plasma"
            assert review["packets"][0]["drawing_exclusion"] is None
            assert review["packets"][0]["drawings"][0]["page_count"] >= 1
            assert review["skipped"] == [] and review["planning"]["as_of_date"] == selected["business_date"]
            assert "override_print_file" not in json.dumps(review) and "planning_path_segment" not in json.dumps(review)
            assert "resource" not in json.dumps(prepared) and str(execution.workspace) not in json.dumps(prepared)
            assert await send("/work-orders/prepare", selected, command_id=identity) == (200, prepared)
            generation = {
                "expected_context": selected["expected_context"],
                "preparation_id": prepared["job_id"],
                "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
            }
            identity = str(uuid4())
            status, generated = await send("/work-orders/generate", generation, command_id=identity)
            assert status == 200 and generated["operation"] == "generate"
            assert await asyncio.to_thread(service.step)
            status, completed = await send("/work-orders/job-status", {"job_id": generated["job_id"]})
            assert status == 200 and completed["state"] == "completed"
            pdf = completed["pdf"]
            assert [(packet["part_number"], packet["qty"]) for packet in pdf["packets"]] == [("COMP", 3)]
            assert pdf["artifact"]["page_count"] == sum(row["artifact"]["page_count"] for row in pdf["packets"])
            for descriptor in (pdf, *pdf["packets"]):
                artifact = descriptor["artifact"]
                query = {
                    "job_id": generated["job_id"],
                    "artifact_id": artifact["artifact_id"],
                    "sha256": artifact["sha256"],
                }
                status, chunk = await send("/work-orders/pdf-content", query)
                assert status == 200 and chunk["next_offset"] is None
                assert sha256(base64.b64decode(chunk["data_base64"], validate=True)).hexdigest() == artifact["sha256"]
            assert await send("/work-orders/generate", generation, command_id=identity) == (200, completed)
            assert "relative_path" not in json.dumps(completed) and str(execution.workspace) not in json.dumps(
                completed
            )
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 2

    asyncio.run(exercise())


async def generate_document(send, service, selected):
    status, prepared = await send("/work-orders/prepare", selected, command_id=str(uuid4()))
    assert status == 200 and await asyncio.to_thread(service.step)
    status, reviewed = await send("/work-orders/job-status", {"job_id": prepared["job_id"]})
    assert status == 200 and reviewed["state"] == "completed"
    status, generated = await send(
        "/work-orders/generate",
        {
            "expected_context": selected["expected_context"],
            "preparation_id": prepared["job_id"],
            "accepted_warning_ids": reviewed["reviewed"]["warning_ids"],
        },
        command_id=str(uuid4()),
    )
    assert status == 200 and await asyncio.to_thread(service.step)
    status, completed = await send("/work-orders/job-status", {"job_id": generated["job_id"]})
    assert status == 200 and completed["state"] == "completed"
    return completed


@pytest.mark.timeout(90, func_only=True)
def test_enrolled_employee_can_reopen_own_work_but_cannot_read_another_persons_job_or_pdf(
    api,
    reports,
    library,
    monkeypatch,  # noqa: F811
):
    from book_builder.service import account_directory, windows_accounts

    employee = Actor("S-1-5-21-1-2-3-1021", uuid4())
    name = r"OFFICE\Employee"
    monkeypatch.setattr(
        windows_accounts, "resolve_person", lambda value: (employee.sid, name) if value == name else None
    )
    monkeypatch.setattr(account_directory, "eligible_selection", windows_accounts.resolve_person)
    _, service, _, send = api
    original = body(reports, library[1])

    async def run():
        created = await send(
            "/users/save",
            {
                "expected_context": original["expected_context"],
                "account_name": name,
                "expected_sid": None,
                "expected_revision": None,
                "enabled": True,
                "permissions": {"assign_part_types": True, "manage_part_types": False, "manage_users": False},
            },
            command_id=str(uuid4()),
        )
        assert created[0] == 200 and created[1]["status"] == "applied"

        async def as_employee(path, payload, **kwargs):
            return await send(path, payload, actor=employee, **kwargs)

        assert (await as_employee("/inventory/assemblies", {"query": "COMP", "limit": 1}))[0] == 200
        with service.worker():
            admin_order = await generate_document(send, service, original)
            selected = original | {"expected_context": original["expected_context"] | {"actor_sid": employee.sid}}
            status, prepared = await as_employee("/work-orders/prepare", selected, command_id=str(uuid4()))
            assert status == 200 and await asyncio.to_thread(service.step)
            own_job = {"job_id": prepared["job_id"]}
            status, reopened = await as_employee("/work-orders/job-status", own_job)
            assert status == 200 and reopened["state"] == "completed" and reopened["reviewed"]
            assert await send("/work-orders/job-status", own_job) == (404, {"error": "not_found"})
            original_job = {"job_id": admin_order["job_id"]}
            packet = admin_order["pdf"]["packets"][0]["artifact"]
            pdf = original_job | {"artifact_id": packet["artifact_id"], "sha256": packet["sha256"]}
            assert (await send("/work-orders/pdf-content", pdf))[0] == 200
            assert await as_employee("/work-orders/job-status", original_job) == (404, {"error": "not_found"})
            assert await as_employee("/work-orders/pdf-content", pdf) == (404, {"error": "not_found"})

    asyncio.run(run())


@pytest.mark.parametrize("change", ["person", "changed", "missing", "revocation"])
def test_individual_originals_require_current_authority_and_exact_retained_bytes(
    api,
    reports,  # noqa: F811
    library,  # noqa: F811
    monkeypatch,
    change,
):
    from book_builder.service import report_service

    _operations, service, execution, send = api

    async def exercise():
        with service.worker():
            completed = await generate_document(send, service, body(reports, library[1]))
            packet = completed["pdf"]["packets"][0]["artifact"]
            query = {"job_id": completed["job_id"], "artifact_id": packet["artifact_id"], "sha256": packet["sha256"]}
            if change == "person":
                assert await send("/work-orders/job-status", {"job_id": completed["job_id"]}, actor=OPERATOR) == (
                    404,
                    {"error": "not_found"},
                )
                assert await send("/work-orders/pdf-content", query, actor=OPERATOR) == (404, {"error": "not_found"})
            elif change in {"changed", "missing"}:
                path = next(execution.workspace.glob("*/*/originals/" + packet["artifact_id"] + ".pdf"))
                if change == "changed":
                    path.write_bytes(b"changed owned fixture original")
                else:
                    path.rename(path.with_suffix(".preserved"))
                assert await send("/work-orders/pdf-content", query) == (404, {"error": "not_found"})
                assert await send("/work-orders/job-status", {"job_id": completed["job_id"]}) == (200, completed)
            else:
                read = report_service.read_report_chunk

                def revoke(*args):
                    result = read(*args)
                    reports[4].execute(
                        "UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,)
                    )
                    return result

                with monkeypatch.context() as patch:
                    patch.setattr(report_service, "read_report_chunk", revoke)
                    assert await send("/work-orders/pdf-content", query) == (403, {"error": "forbidden"})
                reports[4].execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (ADMIN.sid,))
                assert await send("/work-orders/job-status", {"job_id": completed["job_id"]}) == (200, completed)
                assert (await send("/work-orders/pdf-content", query))[0] == 200
            assert len(list(execution.workspace.glob("*/*/process.json"))) == 2

    asyncio.run(exercise())


@pytest.mark.timeout(90, func_only=True)
def test_actual_framework_gateway_runs_individual_preparation_to_original_packets(
    document_runtime,  # noqa: F811
    framework_signer,  # noqa: F811
    service_cluster,  # noqa: F811
):
    config, _, _, _ = document_runtime
    selected = runtime_command(config)
    context = {"instance_id": str(config.database.instance_id), "actor_sid": ADMIN.sid}
    preparation = {
        "expected_context": context,
        "generation_id": selected.generation_id,
        "policy_revision": "1",
        "business_date": selected.business_date.isoformat(),
        "library": None,
        "items": [{"part_number": "COMP", "qty": 3}],
    }

    async def exercise():
        async def send(publication, path, payload, identity="", *, actor=ADMIN):
            endpoint = urlsplit(publication["endpoint"])
            assert endpoint.scheme == "https" and endpoint.hostname == "127.0.0.1" and endpoint.port
            value = http_request(path, json.dumps(payload).encode(), command_id=identity)
            result = await asyncio.to_thread(
                framework_signer,
                value,
                publication["audience"],
                surface="service",
                binary=True,
                endpoint=publication["endpoint"],
                certificate_sha256=publication["certificate_sha256"],
                sid=actor.sid,
            )
            assert result.returncode == 0, result.stderr.decode()
            head, _, data = result.stdout.partition(b"\n")
            return json.loads(head)["status"], json.loads(data)

        async def wait(publication, job_id):
            async with asyncio.timeout(15):
                while True:
                    status, result = await send(publication, "/work-orders/job-status", {"job_id": job_id})
                    assert status == 200
                    if result["state"] not in {"queued", "running"}:
                        assert result["state"] == "completed", result["error"]
                        return result
                    await asyncio.sleep(0.05)

        task = asyncio.create_task(runtime.serve(config))
        try:
            publication = await ready(config, task)
            status, catalog = await send(publication, "/inventory/assemblies", {"query": "COMP", "limit": 1})
            assert status == 200 and catalog["result"]["items"][0]["partno"] == "COMP"
            preparation.update(
                {
                    "generation_id": catalog["generation_id"],
                    "policy_revision": catalog["policy_revision"],
                    "business_date": catalog["result"]["business_date"],
                }
            )
            unit = {
                name: preparation[name]
                for name in ("expected_context", "generation_id", "policy_revision", "business_date")
            }
            unit |= {"part_number": "COMP"}
            bom_command, prepare_command, generate_command = (str(uuid4()) for _ in range(3))
            status, queued = await send(publication, "/work-orders/bom", unit, bom_command)
            assert status == 200
            calculated = await wait(publication, queued["job_id"])
            assert calculated["bom"]["unit_quantity"] == 1 and calculated["bom"]["root"]["part_number"] == "COMP"
            status, queued = await send(publication, "/work-orders/prepare", preparation, prepare_command)
            assert status == 200
            prepared = await wait(publication, queued["job_id"])
            assert prepared["reviewed"]["missing_drawings"] == ["COMP"]
            generation = {
                "expected_context": context,
                "preparation_id": prepared["job_id"],
                "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
            }
            status, queued = await send(publication, "/work-orders/generate", generation, generate_command)
            assert status == 200
            completed = await wait(publication, queued["job_id"])
            assert [(row["part_number"], row["qty"]) for row in completed["pdf"]["packets"]] == [("COMP", 3)]
            originals = []
            for original in (completed["pdf"], *completed["pdf"]["packets"]):
                artifact = original["artifact"]
                query = {
                    "job_id": completed["job_id"],
                    "artifact_id": artifact["artifact_id"],
                    "sha256": artifact["sha256"],
                }
                status, chunk = await send(publication, "/work-orders/pdf-content", query)
                data = base64.b64decode(chunk["data_base64"], validate=True)
                assert status == 200 and chunk["next_offset"] is None and data.startswith(b"%PDF-")
                assert sha256(data).hexdigest() == artifact["sha256"] and len(data) == artifact["byte_length"]
                originals.append((query, chunk))
        finally:
            await stop(config, task)

        receipts = {path: path.read_bytes() for path in config.reports.workspace.glob("*/*/process.json")}
        assert len(receipts) == 3
        for content in receipts.values():
            receipt = json.loads(content)
            assert receipt["job_empty"] and not receipt["forced_stop"] and receipt["exit_code"] == 0

        (config.runtime / "stop.request").unlink()
        restarted = replace(config, boot_id=uuid4())
        task = asyncio.create_task(runtime.serve(restarted))
        try:
            reopened = await ready(restarted, task)
            assert reopened["boot_id"] != publication["boot_id"]
            for field in ("instance_id", "generation_id", "policy_revision", "certificate_sha256", "audience"):
                assert reopened[field] == publication[field]

            for operation, selection, command_id, result in (
                ("bom", unit, bom_command, calculated),
                ("prepare", preparation, prepare_command, prepared),
                ("generate", generation, generate_command, completed),
            ):
                assert await send(reopened, f"/work-orders/{operation}", selection, command_id) == (200, result)

            # The service_cluster fixture owns both principals and the database.
            conninfo = make_conninfo(
                service_cluster.conninfo, dbname="pcmrp_service_" + config.database.instance_id.hex
            )
            with psycopg.connect(conninfo, autocommit=True) as owner:
                owner.execute("INSERT INTO companion_service.principals VALUES (%s,'Operator',true)", (OPERATOR.sid,))
                status, catalog = await send(
                    reopened, "/inventory/assemblies", {"query": "COMP", "limit": 1}, actor=OPERATOR
                )
                assert status == 200 and catalog["result"]["items"][0]["partno"] == "COMP"
                for query, original in originals:
                    assert await send(reopened, "/work-orders/pdf-content", query) == (200, original)
                    assert await send(reopened, "/work-orders/pdf-content", query, actor=OPERATOR) == (
                        404,
                        {"error": "not_found"},
                    )
                owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (ADMIN.sid,))
                assert await send(reopened, "/work-orders/pdf-content", originals[0][0]) == (
                    403,
                    {"error": "forbidden"},
                )
                assert owner.execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (3,)
        finally:
            await stop(restarted, task)
        assert {path: path.read_bytes() for path in config.reports.workspace.glob("*/*/process.json")} == receipts

    asyncio.run(exercise())


def test_document_routes_reject_other_kinds_while_queued_and_after_completion(
    api,
    reports,  # noqa: F811
    library,  # noqa: F811
):
    from pilot_tests.test_service_report_api import body as report_body

    _operations, service, execution, send = api

    async def exercise():
        with service.worker():
            status, individual = await send("/work-orders/prepare", body(reports, library[1]), command_id=str(uuid4()))
            assert status == 200
            for path, payload in (
                ("/reports/status", {"preparation_id": individual["job_id"]}),
                ("/reports/job-status", {"job_id": individual["job_id"]}),
            ):
                assert await send(path, payload) == (404, {"error": "not_found"})
            status, report = await send("/reports/prepare", report_body(reports), command_id=str(uuid4()))
            assert status == 200
            assert await send("/work-orders/job-status", {"job_id": report["preparation_id"]}) == (
                404,
                {"error": "not_found"},
            )
            assert await asyncio.to_thread(service.step) and await asyncio.to_thread(service.step)
            for path, identity in (
                ("/reports/generate", individual["job_id"]),
                ("/work-orders/generate", report["preparation_id"]),
            ):
                assert await send(
                    path,
                    {"expected_context": body(reports, library[1])["expected_context"], "preparation_id": identity},
                    command_id=str(uuid4()),
                ) == (404, {"error": "not_found"})
            assert len(list(execution.workspace.glob("*/*/process.json"))) == 2

    asyncio.run(exercise())


def test_individual_request_authority_and_invalid_manual_selections_create_no_jobs(
    api,
    reports,  # noqa: F811
    library,  # noqa: F811
):
    _operations, _service, execution, send = api
    selected = body(reports, library[1])

    async def exercise():
        for field in (
            "actor_sid",
            "role",
            "output_path",
            "drawings_path",
            "preparation_id",
            "preparation_result_sha256",
        ):
            assert await send("/work-orders/prepare", selected | {field: "untrusted"}, command_id=str(uuid4())) == (
                400,
                {"error": "invalid"},
            )
        for items in (
            [],
            [{"part_number": "COMP", "qty": 0}],
            [{"part_number": "COMP", "qty": True}],
            [{"part_number": "COMP", "qty": 3}, {"part_number": "comp", "qty": 4}],
        ):
            assert await send("/work-orders/prepare", selected | {"items": items}, command_id=str(uuid4())) == (
                400,
                {"error": "invalid"},
            )
        wrong = selected | {"expected_context": selected["expected_context"] | {"instance_id": str(uuid4())}}
        assert await send("/work-orders/prepare", wrong, command_id=str(uuid4())) == (409, {"error": "context_changed"})
        assert await send("/work-orders/prepare", selected, command_id=str(uuid4()), actor=OPERATOR) == (
            409,
            {"error": "context_changed"},
        )
        assert await send(
            "/work-orders/prepare",
            selected | {"expected_context": selected["expected_context"] | {"actor_sid": "S-1-5-21-1-2-3-9999"}},
            command_id=str(uuid4()),
            actor=Actor("S-1-5-21-1-2-3-9999", uuid4()),
        ) == (403, {"error": "forbidden"})
        unit = {
            name: selected[name] for name in ("expected_context", "generation_id", "policy_revision", "business_date")
        }
        unit["part_number"] = "UTLN-TEST"
        for field in ("actor_sid", "role", "output_path", "drawings_path", "library", "qty", "root"):
            assert await send("/work-orders/bom", unit | {field: "untrusted"}, command_id=str(uuid4())) == (
                400,
                {"error": "invalid"},
            )
        assert await send(
            "/work-orders/bom", unit | {"expected_context": wrong["expected_context"]}, command_id=str(uuid4())
        ) == (409, {"error": "context_changed"})
        assert await send("/work-orders/bom", unit, command_id="") == (400, {"error": "invalid"})
        assert await send("/work-orders/bom", unit, command_id=str(uuid4()), actor=OPERATOR) == (
            409,
            {"error": "context_changed"},
        )
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (0,)
        assert not list(execution.workspace.glob("*/*/request.json"))

    asyncio.run(exercise())

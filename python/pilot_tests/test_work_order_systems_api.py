"""Signed, disposable integration case for the combined My Work, Pick Lists and document service."""

import asyncio
import base64
import json
from datetime import UTC, datetime, timedelta
from functools import partial
from hashlib import sha256
from importlib.util import find_spec
from uuid import uuid4

import pytest

from book_builder.service.report_service import ReportService
from pilot_tests import test_individual_service
from pilot_tests.test_individual_service import library as library
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_individual_api import api as api
from pilot_tests.test_service_individual_api import body
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from tests.test_source_generation import prepare, source_files, write_table


def _posting_snapshot(status):
    # Each read renews a one-minute view. Verify the whole window and remove
    # only its clocks. Keep every posting date, digest, reference and balance.
    result = dict(status)
    observed = result.pop("observed_at")
    expires = datetime.fromisoformat(result.pop("valid_until"))
    assert expires - datetime.fromisoformat(observed) == timedelta(minutes=1)
    for key in ("progress", "materials"):
        fields = dict(result[key])
        assert fields.pop("observed_at") == observed
        result[key] = fields
    return result


def _revised_assembly(tmp_path, context):
    data = source_files(tmp_path / "packet-source", sales_quantity=8)
    root = tmp_path / "packet-revision"
    root.mkdir()
    write_table(
        root,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(10,2); ONORDER N(10,2); "
        "AREA2QTY N(10,2); PORATIO N(10,2); REVLEVEL C(4); UNIT C(6); POUNIT C(6)",
        [
            dict(
                PARTNO="UTLN-TEST",
                DESCRIPT="Assembly",
                PART_ASSY="A",
                REVLEVEL="R1",
                UNIT="EA",
                PORATIO=1,
                POUNIT="EA",
                ONHAND=0,
                ONORDER=0,
                AREA2QTY=0,
            ),
            dict(
                PARTNO="COMP",
                DESCRIPT="Clip",
                PART_ASSY="P",
                ONHAND=10,
                UNIT="EA",
                PORATIO=1,
                POUNIT="EA",
                ONORDER=5,
                AREA2QTY=0,
            ),
        ],
    )
    write_table(
        root,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(10,3)",
        [dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="001", QTY=1.25)],
    )
    data.update({path.name: path.read_bytes() for path in root.iterdir()})
    revised = prepare(context[3] / uuid4().hex, data, capture=uuid4().hex)
    context[1].publish(revised, expected_generation=context[2].generation_id)
    return revised.generation_id


def _synthetic_check(service, tmp_path, generation):
    with service.store.transaction() as connection:
        state = service.store.state(connection)
    check = {
        "schema": "companion-source-check-status-1",
        "instanceId": str(state["instance_id"]),
        "sourceInstanceId": str(state["source_instance_id"]),
        "lastSuccess": {
            "generationId": generation,
            "cursor": str(state["cursor"]),
            "outcome": "unchanged",
            "checkedAtUtc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        },
        "failedAtUtc": None,
    }
    service.source_check_file = tmp_path.resolve() / "packet-check.json"
    service.source_check_file.write_text(json.dumps(check), encoding="utf-8")


@pytest.mark.skipif(
    not all(find_spec("book_builder.service." + name) for name in ("dispatch", "picking")),
    reason="Requires the combined service with both optional systems",
)
@pytest.mark.timeout(240, func_only=True)
def test_reopened_sheet_reads_the_exact_signed_release_and_effective_movements(
    reports,  # noqa: F811
    library,  # noqa: F811
    request,
    monkeypatch,
    tmp_path,
):
    generation = _revised_assembly(tmp_path, reports)
    # Configure the same readers as runtime. Keep the existing isolated worker, HTTP and signing fixtures.
    monkeypatch.setattr(test_individual_service, "ReportService", partial(ReportService, work_order_systems=True))
    operations, service, _, send = request.getfixturevalue("api")
    selection = body(reports, library[1]) | {
        "generation_id": generation,
        "items": [{"part_number": "UTLN-TEST", "qty": 8}],
    }
    context = {"expected_context": selection["expected_context"]}

    async def read(path, payload):
        code, result = await send(path, payload)
        assert code == 200, result
        return result

    async def post(path, payload):
        code, result = await send(path, context | payload, command_id=str(uuid4()))
        assert code == 200, result
        return result

    async def enable(name, revision, mode="everyone"):
        return await post(
            "/users/configure-systems",
            {
                "expected_revision": str(revision),
                "system": name,
                "mode": mode,
                "members": [],
                "supervisors": [],
            },
        )

    async def complete(kind, payload):
        receipt = await post("/work-orders/" + kind, payload)
        assert await asyncio.to_thread(service.step)
        result = await read("/work-orders/job-status", {"job_id": receipt["job_id"]})
        assert result["state"] == "completed"
        return result

    async def run():
        with service.worker():
            prepared = await complete("prepare", selection)
            assert prepared["reviewed"]["packets"][0]["root"]["rev_level"] == "R1"
            pdf = await complete(
                "generate",
                {
                    "preparation_id": prepared["job_id"],
                    "accepted_warning_ids": prepared["reviewed"]["warning_ids"],
                },
            )
            query = {"job_id": pdf["job_id"], "packet_number": 1}

            async def inspect():
                result = await read("/work-orders/job-status", query)
                check = result.pop("packet_status")
                assert result == pdf
                return check

            assert (await inspect())["state"] == "unverified"
            await enable("dispatch", 0)
            assert (await inspect())["state"] == "preparation_only"
            build = {
                "generation_id": generation,
                "policy_revision": selection["policy_revision"],
                "quantity": "8",
                "part_number": "UTLN-TEST",
                "packet_id": pdf["job_id"],
                "reference": "Separate repair",
                "build_on": pdf["business_date"],
                "required_on": pdf["business_date"],
            }
            preview = await read("/dispatch/preview", build)
            [line] = preview["source"]["components"]
            assert line["quantity"] == "10"
            release = await post(
                "/dispatch/release",
                {
                    "selection": build,
                    "preview_id": preview["preview_id"],
                    "route": {
                        "revision": "R-7",
                        "operations": [
                            {
                                "name": "Weld",
                                "work_center": "CELL-2",
                                "worker_sids": [ADMIN.sid],
                                "line_ids": [line["line_id"]],
                            }
                        ],
                    },
                },
            )
            job_id = release["job_id"]
            opened = await inspect()
            assert opened["release"]["job_id"] == job_id and opened["release"]["routing_revision"] == "R-7"
            assert opened["progress"] is None and opened["materials"] is None
            assert (await send("/work-orders/job-status", query, actor=OPERATOR))[0] == 404
            for i, action in enumerate(
                (
                    {"kind": "start"},
                    {"kind": "report", "good": "5", "scrap": "1", "reason": "Bent"},
                ),
                1,
            ):
                await post(
                    "/dispatch/action",
                    {
                        "job_id": job_id,
                        "expected_version": str(i),
                        "action": {"operation_id": 1} | action,
                    },
                )
            await enable("picking", 1)
            _synthetic_check(operations.picking, tmp_path, generation)
            for move in (
                {"action": "gather", "quantity": "6", "area": "STORES", "line_id": line["line_id"]},
                {"action": "stage", "quantity": "6", "reference": "1"},
                {"action": "issue", "quantity": "6", "reference": "2"},
                {"action": "return", "quantity": "1", "reference": "3", "reason": "Unused"},
            ):
                sheet = await read("/picking/sheet", context | {"job_ids": [job_id]})
                await post(
                    "/picking/command",
                    {
                        "job_id": job_id,
                        "job_digest": sheet["plan"]["jobs"][0]["job_digest"],
                        "expected_generation": generation,
                        "expected_revision": sheet["revision"],
                        "move": move,
                    },
                )
            current = await inspect()
            assert current["progress"]["remaining_good"] == "3" and current["progress"]["in_process"] == "2"
            assert current["progress"]["replacement_decision"] == "pending"
            [balance] = current["materials"]["lines"]
            assert balance["uom"] == "EA"
            assert [balance[k] for k in ("required", "issued", "returned", "outstanding")] == ["10", "6", "1", "5"]
            assert balance["movements"][1]["original_issue_id"] == "#3"
            assert ADMIN.sid not in json.dumps(current)

            # Reopen the complete document, the job's own traveler and the complete
            # document again. Reading either must never rewind an order that has
            # material on the floor, even after some has been returned.
            document = pdf["pdf"]
            [traveler] = document["packets"]
            revision = (await read("/picking/sheet", context | {"job_ids": [job_id]}))["revision"]
            for original in (document, traveler, document):
                artifact = original["artifact"]
                request_body = {
                    "job_id": pdf["job_id"],
                    "artifact_id": artifact["artifact_id"],
                    "sha256": artifact["sha256"],
                }
                chunk = await read("/work-orders/pdf-content", request_body)
                data = base64.b64decode(chunk["data_base64"], validate=True)
                assert chunk["next_offset"] is None and data.startswith(b"%PDF-")
                assert sha256(data).hexdigest() == artifact["sha256"]
                assert (await send("/work-orders/pdf-content", request_body, actor=OPERATOR))[0] == 404
                assert _posting_snapshot(await inspect()) == _posting_snapshot(current)
                after = await read("/picking/sheet", context | {"job_ids": [job_id]})
                assert after["revision"] == revision

            await enable("picking", 2, "off")
            assert (await inspect())["materials"] is None
            await enable("dispatch", 3, "off")
            assert (await inspect())["state"] == "unverified"
            assert await read("/work-orders/job-status", {"job_id": pdf["job_id"]}) == pdf

    asyncio.run(run())

"""Two cold starts of an isolated Companion service with no external connectors."""

import asyncio
import base64
import json
import socket
from dataclasses import replace
from io import BytesIO
from urllib.parse import urlsplit
from uuid import uuid4

import pytest
from PIL import Image
from psycopg.conninfo import conninfo_to_dict

from book_builder.service import runtime
from book_builder.service.admission import WRITE_ROUTES
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_gateway import request
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import CARD, TARGET, publish
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401


def _local_calls(sign, publication):
    # Use the gateway transport fixture with a disposable certificate and Windows test principal.
    endpoint = urlsplit(publication["endpoint"])
    assert endpoint.scheme == "https" and endpoint.hostname == "127.0.0.1" and endpoint.port

    def send(path, **fields):
        command = str(uuid4()) if path in WRITE_ROUTES else ""
        response = sign(
            request(path, json.dumps(fields).encode(), command=command),
            publication["audience"],
            surface="service",
            binary=True,
            endpoint=publication["endpoint"],
            certificate_sha256=publication["certificate_sha256"],
        )
        assert response.returncode == 0, response.stderr.decode()
        header, _, data = response.stdout.partition(b"\n")
        status = json.loads(header)["status"]
        assert status == 200, (path, status, data[:120])
        return json.loads(data)

    settings = send("/users/systems")
    context = settings["context"]
    assert context["instance_id"] == publication["instance_id"]

    def call(route, **fields):
        return 200, send("/lean/" + route, expected_context=context, **fields)

    if settings["revision"] == "0":
        for system in ("procedures", "kanban", "skills"):
            settings = send(
                "/users/configure-systems",
                expected_context=context,
                expected_revision=settings["revision"],
                system=system,
                mode="pilot",
                members=[context["actor_sid"]],
                supervisors=[],
            )
    else:
        assert {row["system"] for row in settings["settings"]} == {"procedures", "kanban", "skills"}
    return call


def _first_shift(sign, publication):
    call = _local_calls(sign, publication)
    image = BytesIO()
    Image.new("RGB", (9, 4), "orange").save(image, format="PNG")
    steps = procedure().model_dump(mode="json")["steps"]
    photo = dict(mime="image/png", data=base64.b64encode(image.getvalue()).decode(), alt="Orange fixture")
    steps[0]["photo"] = photo
    assert publish(call, steps=steps) == "1"
    record = call(
        "record-procedure", procedure_id="INS-10", revision="1", expected_current="1", action="read", language="es"
    )[1]
    assert record["outcome"] == "recorded"
    call("save-cards", rows=[dict(expected_version="0", card=CARD | {"procedure_id": "INS-10"})])
    call("save-target", expected_version="0", target=TARGET)
    result = call(
        "assess",
        employee_id="E-18",
        skill_id="GAUGE",
        expected_version="1",
        assessment=dict(
            level=3,
            assessed_on=call("skills")[1]["today"],
            kind="observed",
            evidence="Measured at the orange fixture",
            procedure_id="INS-10",
            procedure_revision="1",
        ),
    )[1]
    assert result["outcome"] == "assessed"
    return photo, record["reference"]


def _stored(database, photo, reference):
    # Open a new database connection while the worker is stopped. No browser cache can satisfy this.
    with database.connect() as db:
        row = db.execute(
            "SELECT p.content, r.record_id, a.assessment, c.card "
            "FROM companion_service.lean_procedures p "
            "JOIN companion_service.lean_records r USING(procedure_id,revision) "
            "JOIN companion_service.lean_cards c ON c.card->>'procedure_id'=p.procedure_id "
            "JOIN companion_service.lean_training a ON a.assessment->>'procedure_id'=p.procedure_id "
            "WHERE p.procedure_id='INS-10' AND p.revision=1 AND a.employee_id='E-18' AND c.card_id='BIN-A'"
        ).fetchall()
    [saved] = row
    assert saved["content"]["steps"][0]["photo"] == photo
    assert saved["record_id"] == reference
    assert saved["assessment"]["evidence"] == "Measured at the orange fixture"
    assert saved["card"]["part_number"] == CARD["part_number"]


def _next_shift(sign, publication, photo, reference):
    call = _local_calls(sign, publication)
    reopened = call("procedure", procedure_id="INS-10")[1]
    assert reopened["selected"]["status"] == "approved" and reopened["selected"]["revision"] == "1"
    assert reopened["content"]["steps"][0]["photo"] == photo
    [record] = call("procedure-log", procedure_id="INS-10")[1]["entries"]
    assert (record["record_id"], record["language"], record["action"]) == (reference, "es", "read")
    [label] = call("cards", card_ids=["BIN-A"])[1]["items"]
    assert label["card"]["procedure_id"] == "INS-10" and label["grid"]
    [employee] = call("skills", shift="Early")[1]["items"]
    assert employee["target"]["employee_id"] == "E-18"
    assert employee["assessed_revision"] == "1" and employee["level"] == 3 and not employee["gaps"]


@pytest.mark.timeout(150, func_only=True)
def test_self_hosted_instruction_card_and_training_reopen_after_restart(
    runtime_config, framework_signer, monkeypatch  # noqa: F811
):
    initial, _ = runtime_config
    assert conninfo_to_dict(initial.database.conninfo)["host"] == "127.0.0.1"
    assert initial.library_acquisition is None and initial.company_identity is None
    assert initial.company_mail is None and initial.supplier_relay is None
    # Guard Python networking during both shifts. The native transport and database use
    # separately verified numeric loopback endpoints. This is not a machine-wide firewall test.
    original_lookup = socket.getaddrinfo
    original_connect = socket.socket.connect
    refused = []

    def check(host):
        if host not in ("127.0.0.1", "::1", None):
            refused.append(host)
            raise AssertionError("Unexpected external host in the isolated shop")

    def local_lookup(host, *args, **kwargs):
        check(host)
        return original_lookup(host, *args, **kwargs)

    def local_connect(client, address):
        if client.family in (socket.AF_INET, socket.AF_INET6):
            check(address[0])
        return original_connect(client, address)

    monkeypatch.setattr(socket, "getaddrinfo", local_lookup)
    monkeypatch.setattr(socket.socket, "connect", local_connect)

    async def exercise():
        first = asyncio.create_task(runtime.serve(initial))
        try:
            before = await ready(initial, first)
            photo, reference = await asyncio.to_thread(_first_shift, framework_signer, before)
        finally:
            await stop(initial, first)
        _stored(initial.database, photo, reference)
        (initial.runtime / "stop.request").unlink()
        fresh = replace(initial, boot_id=uuid4())
        second = asyncio.create_task(runtime.serve(fresh))
        try:
            after = await ready(fresh, second)
            assert after["boot_id"] != before["boot_id"]
            for key in ("instance_id", "source_instance_id", "audience", "certificate_sha256"):
                assert after[key] == before[key]
            await asyncio.to_thread(_next_shift, framework_signer, after, photo, reference)
        finally:
            await stop(fresh, second)

    asyncio.run(exercise())
    assert not refused

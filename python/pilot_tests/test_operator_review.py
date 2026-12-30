"""Operator reads never start jobs, dispatch postings or grant access to another person's work."""

import asyncio
import json
from datetime import date
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.api import ContextChanged, openapi
from book_builder.service.book_queries import BookSections
from book_builder.service.part_ecn import actor_time, record
from book_builder.service.policy import Classification, ClassifyParts
from book_builder.service.report_work import PrepareBook
from book_builder.service.store import Forbidden
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import call, context, operations  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery, queue  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_report_api import api  # noqa: F401
from pilot_tests.test_service_report_delivery_api import completed, pdf_query  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401

RECOVERY = "/operations/recovery"
TRACE = "/operations/trace"
READINESS = "/operations/readiness"


def test_recovery_is_a_typed_read_only_route():
    routes = openapi()["paths"]
    for path, method in [
        (RECOVERY, "readOperatorRecovery"),
        (TRACE, "readOperatorTrace"),
        (READINESS, "readOperatorReadiness"),
    ]:
        assert routes[path]["post"]["operationId"] == method
        with pytest.raises(Rejected):
            ServiceRequest("POST", path, b"{}", "application/json", CONTRACT, "", str(uuid4())).validate()


def test_administrator_readiness_is_unknown_without_service_evidence(operations, signing_key):  # noqa: F811
    def read(actor):
        body = {"expected_context": context(operations, sid=actor.sid)}
        return call(operations, signing_key, READINESS, body, sid=actor.sid)

    with pytest.raises(Forbidden):
        read(OPERATOR)
    status, response = read(ADMIN)
    assert status == 200 and response["context"] == context(operations)
    assert all(response[key] is None for key in ("recorded_at", "backup", "restore", "source_backup_at", "source_restore"))


def test_part_trace_is_exact_and_rechecks_purchasing_at_each_read(
    selection, orders, operations, policies, signing_key,  # noqa: F811
):
    policy, sources, root, owner = policies
    applied = policy.classify(
        ADMIN,
        ClassifyParts(
            command_id=uuid4(), expected_revision=1, parts=(Classification(part_number="007", ticket_type="FAB"),)
        ),
    )
    assert applied.status == "applied"
    proposal = str(uuid4())
    with operations.users.store.transaction(write=True) as connection:
        record(
            connection, ADMIN, "part_ecn_submit",
            {
                "part_number": "007", "proposal_id": proposal, "revision": 1,
                "reason": "New tooling", "status": "submitted", "submitted_by": "Hidden identity",
            },
        )
        _, at = actor_time(connection, ADMIN)
        decision = {"proposal_id": proposal, "reason": "Checked gauge", "at": at, "actor": "Hidden identity"}
        record(
            connection, ADMIN, "part_ecn_resolve",
            {
                "part_number": "007", "proposal_id": proposal, "revision": 1,
                "reason": "New tooling", "status": "submitted",
                "corrections": [{"open": False, "decisions": [decision]}],
            },
        )
    draft = orders("save", selection)[1]["order"]
    order = orders("command", _at(draft, action="submit"))[1]["order"]
    sources.publish(generation(root, stock=4), expected_generation=sources.current().generation.generation_id)

    def trace(part, expected=OPERATOR):
        body = {"expected_context": context(operations, sid=expected.sid), "part_number": part}
        status, response = call(operations, signing_key, TRACE, body, sid=OPERATOR.sid)
        assert status == 200
        return response

    with pytest.raises(ContextChanged):
        trace("007", ADMIN)
    response = trace(" 007 ")
    assert response["purchasing"] and not response["has_more"]
    assert response["part_number"] == "007"
    events = response["events"]
    assert {event["kind"] for event in events} == {"classification", "part_ecn", "purchase", "publication"}
    assert events[0]["kind"] == "publication"
    assert any(event["proposal_id"] == proposal and event["reason"] == "New tooling" for event in events)
    resolved = next(event for event in events if event["summary"] == "Correction resolved")
    assert resolved["proposal_id"] == proposal and resolved["reason"] == "Checked gauge"
    assert any(event["order_id"] == order["order_id"] and event["revision"] == order["revision"] for event in events)
    assert not any(key in json.dumps(events) for key in ("Hidden identity", ADMIN.sid, OPERATOR.sid, "Main building"))
    assert all(event["kind"] == "publication" for event in trace("07")["events"])
    assert "On hand" in trace("comp")["events"][0]["summary"]
    owner.execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    restricted = trace("007")
    assert not restricted["purchasing"]
    assert restricted["events"] == [event for event in events if event["kind"] != "purchase"]


def test_only_the_admitting_employee_sees_a_pending_book(api, reports):  # noqa: F811
    service, _, _, send = api
    jobs, _, source, *_ = reports
    command = PrepareBook(
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date.fromisoformat(planning_as_of_date()),
        library=None,
        sales_order=("SO1",),
        sections=BookSections(checklist=False, production_orders_report=True),
        command_id=uuid4(),
    )
    job = jobs.admit(OPERATOR, command)

    async def read(actor):
        return await send(RECOVERY, {"expected_context": context(service, sid=actor.sid)}, actor=actor)

    status, result = asyncio.run(read(OPERATOR))
    assert status == 200
    assert result["jobs"] == [
        {"job_id": job.job_id.hex, "kind": "book", "operation": "prepare", "state": "queued"}
    ]
    assert result["documents_available"] is True
    assert "SO1" not in json.dumps(result) and str(command.command_id) not in json.dumps(result)
    assert asyncio.run(read(ADMIN))[1]["jobs"] == []
    assert jobs.read(OPERATOR, job.job_id).state == "queued"


def test_lost_receipt_is_the_original_operators_until_resolved(
    queue, orders, delivery, operations, signing_key, policies,  # noqa: F811
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    delivery.outcome = "timeout"
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "9",
        "packing_slip": "PRIVATE-SLIP",
        "received_date": date.today().isoformat(),
    }
    command = str(uuid4())
    order = orders("command", _at(issued, action="receive_po", receipt=slip), key=command)[1]["order"]
    assert order["status"] == "uncertain"
    delivery.confirm = "unknown"
    order = orders("command", _at(order, action="verify"), sid=ADMIN.sid)[1]["order"]

    def read(actor, *, expected=None):
        body = {"expected_context": context(operations, sid=(expected or actor).sid)}
        status, result = call(operations, signing_key, RECOVERY, body, sid=actor.sid)
        assert status == 200
        assert "PRIVATE-SLIP" not in json.dumps(result)
        return result

    with pytest.raises(ContextChanged):
        read(ADMIN, expected=OPERATOR)
    assert read(ADMIN)["orders"] == []
    expected = [
        {"order_id": order["order_id"], "operation": "receive_po", "status": "uncertain", "command_id": command}
    ]
    assert read(OPERATOR)["orders"] == expected
    owner = policies[-1]
    owner.execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    assert read(OPERATOR)["orders"] == []
    owner.execute("UPDATE companion_service.principals SET purchasing=true WHERE sid=%s", (OPERATOR.sid,))
    assert read(OPERATOR)["orders"] == expected
    assert len(delivery.applied) == 2 and len(delivery.checked) == 1
    delivery.confirm = "verified"
    verified = orders("command", _at(order, action="verify"))[1]["order"]
    assert verified["status"] == "partial"
    assert read(OPERATOR)["orders"] == []
    lookup = {"order_id": order["order_id"], "receipt_command_id": command}
    mine = orders("detail", lookup)[1]["order"]["receipts"]
    assert len(mine) == 1 and mine[0]["command_id"] == command
    assert mine[0]["posted_revision"] == verified["revision"]
    assert "command_id" not in orders("detail", lookup, sid=ADMIN.sid)[1]["order"]["receipts"][0]
    owner.execute("UPDATE companion_service.principals SET receive_purchases=false WHERE sid=%s", (OPERATOR.sid,))
    with pytest.raises(Forbidden):
        orders("detail", lookup)
    assert len(delivery.applied) == 2 and len(delivery.checked) == 2


def test_only_the_sender_can_confirm_a_no_op_after_another_receipt_starts(
    queue, orders, delivery, operations, signing_key,  # noqa: F811
):
    issued = orders("command", _at(queue, action="approve_issue"))[1]["order"]
    slip = {
        "line_id": issued["document"]["lines"][0]["line_id"],
        "stock_quantity": "3",
        "packing_slip": "SYNTHETIC-11",
        "received_date": date.today().isoformat(),
    }
    first, second = str(uuid4()), str(uuid4())
    delivery.outcome = "conflict"
    refused = orders("command", _at(issued, action="receive_po", receipt=slip), key=first)[1]["order"]
    assert refused["status"] == "open"
    delivery.outcome = "timeout"
    pending = orders("command", _at(refused, action="receive_po", receipt=slip), key=second)[1]["order"]
    assert pending["status"] == "uncertain"
    lookup = {"order_id": issued["order_id"], "receipt_command_id": first}
    rejection = {"command_id": first, "operation": "receive_po", "revision": refused["revision"], "outcome": "conflict"}
    assert orders("detail", lookup)[1]["order"] == pending | {"receipt_rejection": rejection}
    assert orders("detail", lookup, sid=ADMIN.sid)[1]["order"] == pending
    assert orders("detail", lookup | {"receipt_command_id": str(uuid4())})[1]["order"] == pending
    assert orders("detail", lookup | {"receipt_command_id": second})[1]["order"] == pending | {
        "receipt_command_id": second
    }
    body = {"expected_context": context(operations, sid=OPERATOR.sid)}
    status, result = call(operations, signing_key, RECOVERY, body, sid=OPERATOR.sid)
    assert status == 200 and [item["command_id"] for item in result["orders"]] == [second]
    assert len(delivery.applied) == 3 and not delivery.checked


def test_physical_check_requires_ownership_and_never_changes_the_original(completed):  # noqa: F811
    _, _, send, request, _, result = completed
    target = pdf_query(result) | {
        "expected_context": request["expected_context"],
        "kind": "report",
        "group_id": str(uuid4()),
        "device_id": str(uuid4()),
    }
    finding = {"packet": 1, "checker": "JK", "finding": "missing", "missing_pages": "", "reprint_reason": "jam"}
    body = {"target": target, "expected_revision": 0, "check": finding}
    command = str(uuid4())

    async def exercise():
        original = await send("/reports/pdf-content", pdf_query(result))
        assert original[0] == 200
        check = "/operations/binder-check"
        history = "/operations/binder-history"
        query = {"target": target, "before": None}
        assert (await send(history, query))[1]["history"]["revision"] == 0
        status, saved = await send(check, body, command_id=command)
        assert status == 200 and saved["history"]["checks"][0]["check"] == finding
        assert await send(check, body, command_id=command) == (status, saved)
        assert await send(history, query) == (status, saved)
        assert (await send(history, query, actor=OPERATOR))[0] == 409
        other = target["expected_context"] | {"actor_sid": OPERATOR.sid}
        assert (await send(history, query | {"target": target | {"expected_context": other}}, actor=OPERATOR))[0] == 404
        assert await send("/reports/pdf-content", pdf_query(result)) == original

    asyncio.run(exercise())

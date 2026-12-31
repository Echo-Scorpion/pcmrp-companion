"""Shared ECN decisions through the authenticated engineering surface and a disposable database."""

# ruff: noqa: F811
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.store import Forbidden
from pilot_tests.test_assembly_copy import copy_request, family
from pilot_tests.test_bom_workspace import workspace  # noqa: F401
from pilot_tests.test_engineering_bom import change, detail, engineering, publish  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_part_ecn import result
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def part(workspace, number):
    draft = result(
        workspace(
            "save_part",
            write=True,
            mode="create",
            part_number=number,
            fields={"description": "Welding gloves" if number == "GLOVE" else "Pump seal"},
        )
    )
    step = dict(
        part_number=number, proposal_id=draft["proposal_id"], expected_revision=draft["revision"], reason="Check seal"
    )
    result(workspace("submit_part", write=True, **step))
    return dict(action="approve_part", **step)


def bom(workspace, engineering, *, serial=""):
    document = detail(engineering, "ROOT")
    body = change(document)
    body["lines"][0]["quantity"] = 7
    assert engineering("save", body)[0] == 200
    step = dict(
        parent_part_number="ROOT",
        source_revision=document["source_revision"],
        expected_revision=1,
        source_fingerprint=document["source_fingerprint"],
        effective_date="2026-01-01",
        serial_scope=serial,
        reason="Use seven brackets",
    )
    result(workspace("submit", write=True, **step))
    item = result(workspace("ecn_queue", kind="bom"))["rows"][0]
    return dict(action="approve", submission_id=item["proposal_id"], **step)


def batch(workspace, approvals, **options):
    return workspace("approve_ecns", write=True, approvals=approvals, **options)


def test_approval_is_atomic_and_replayable_and_only_queues_eligible_boms(
    workspace, engineering, operations, policies, users
):
    class RoutinePolicy:
        def routine_company(self, number):
            assert number == "ROOT"
            return "fixture:12345678:0123456789ABCDEF"

    publish(policies, quantity=2.75, assemblies=("ROOT",))
    operations.bom_editor.release_writer = RoutinePolicy()
    first = bom(workspace, engineering)
    second = part(workspace, "SEAL")
    page = result(workspace("ecn_queue"))
    assert page["supports_batch"] and page["activity"] == result(workspace("ecn_activity"))["activity"]
    send = users[0]

    def attention():
        status, payload = send("/workspace/lookup", ADMIN.sid, body={"identifier": ""})
        assert status == 200
        return {row["queue"]: row["count"] for row in payload["attention"] if row["queue"].startswith("ecn_")}

    assert attention() == {"ecn_review": 2}
    with pytest.raises(Forbidden):
        batch(workspace, [first, second], sid=OPERATOR.sid)
    with pytest.raises(Rejected):
        batch(workspace, [])
    with pytest.raises(Rejected):
        batch(workspace, [second | {"part_number": f"SEAL-{n}"} for n in range(201)])
    with pytest.raises(Rejected):
        batch(workspace, [first, second | {"action": "release_part"}])
    with pytest.raises(Rejected):
        batch(workspace, [first, first | {"expected_revision": 2}])
    with pytest.raises(Rejected):
        batch(workspace, [first | {"submission_id": None}, second])
    assert batch(workspace, [first, second | {"proposal_id": str(uuid4())}])[0] == 409
    assert result(workspace("ecn_queue"))["activity"] == page["activity"]
    assert result(workspace("ecn_queue"))["submitted_count"] == 2
    key = str(uuid4())
    response = batch(workspace, [first, second], key=key)
    receipt = result(response)
    assert receipt["status"] == "approved"
    assert receipt["approval_ids"] == [first["submission_id"], second["proposal_id"]]
    assert receipt["queued_boms"] == ["ROOT"]
    assert result(workspace("ecn_activity"))["activity"] != page["activity"]
    assert batch(workspace, [first, second], key=key) == response
    assert batch(workspace, [second, first], key=key) == (409, {"error": "changed_command"})
    assert batch(workspace, [first, second])[0] == 409
    with operations.bom_editor.store.transaction() as db:
        assert (
            db.execute(
                "SELECT count(*) AS n FROM companion_service.bom_workspace_events WHERE action='routine_requested'"
            ).fetchone()["n"]
            == 1
        )
    assert result(workspace("ecn_queue"))["total"] == 0
    assert result(workspace("ecn_queue", stage="approved"))["total"] == 2
    assert attention() == {"ecn_send": 2}


def test_two_approvers_cannot_both_accept_overlapping_work(workspace, operations, policies, users):
    publish(policies, quantity=2)
    assert users[1](release_boms=True)[0] == 200
    first, second = part(workspace, "PART-1"), part(workspace, "GLOVE")
    barrier = Barrier(2)

    def decide(sid):
        barrier.wait(timeout=5)
        if sid == ADMIN.sid:
            return batch(workspace, [first, second], sid=sid)
        return workspace(write=True, sid=sid, **second)

    with ThreadPoolExecutor(2) as pool:
        many, single = pool.map(decide, [ADMIN.sid, OTHER])
    assert sorted([single[0], many[0]]) == [200, 409]
    with operations.bom_editor.store.transaction() as db:
        rows = db.execute(
            "SELECT parent_part_number,actor_sid FROM companion_service.bom_workspace_events WHERE action='part_ecn_approve' ORDER BY parent_part_number"
        ).fetchall()
    assert rows == (
        [{"parent_part_number": n, "actor_sid": ADMIN.sid} for n in ("GLOVE", "PART-1")]
        if many[0] == 200
        else [{"parent_part_number": "GLOVE", "actor_sid": OTHER}]
    )


def test_copy_and_part_decisions_keep_exact_copy_scope_and_never_trigger_release(workspace, policies, users):
    family(policies)
    saved = result(workspace("save_copy", write=True, **copy_request(workspace, "serial")))

    def read():
        return result(workspace("copy_detail", proposal_id=saved["proposal_id"]))["proposal"]

    step = dict(
        proposal_id=saved["proposal_id"],
        expected_revision=saved["revision"],
        content_hash=read()["content_hash"],
        reason="Check the entire copy",
    )
    result(workspace("submit_copy", write=True, **step))
    copy = dict(action="approve_copy", submission_id=read()["submission_id"], **step)
    other = part(workspace, "PUMP-SEAL")
    assert users[1](release_boms=True, assign_part_types=False)[0] == 200
    with pytest.raises(Forbidden):
        batch(workspace, [other, copy], sid=OTHER)
    assert result(workspace("ecn_queue"))["submitted_count"] == 2
    assert batch(workspace, [other, copy | {"content_hash": "0" * 64}])[0] == 409
    assert result(workspace("ecn_queue"))["submitted_count"] == 2
    receipt = result(batch(workspace, [other, copy]))
    assert receipt["queued_boms"] == []
    assert receipt["approval_ids"] == [other["proposal_id"], copy["submission_id"]]
    assert read()["status"] == "approved" and not read().get("delivery")


def test_serial_scope_remains_an_approval_without_routine_delivery(workspace, engineering, operations, policies, users):
    class SerialPolicy:
        def routine_company(self, number):
            pytest.fail("A serial-specific change must never request automatic delivery")

    publish(policies, quantity=2.75, assemblies=("ROOT",))
    operations.bom_editor.release_writer = SerialPolicy()
    order = bom(workspace, engineering, serial="SN-000023")
    receipt = result(batch(workspace, [order]))
    assert receipt["status"] == "approved"
    assert receipt["queued_boms"] == []

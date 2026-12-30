"""Signed My Work requests against a disposable service and synthetic retained DBFs."""

# ruff: noqa: F811

from uuid import uuid4

import pytest

from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


def test_only_a_supervisor_can_review_a_real_order_and_eligible_workers_before_release(users, operations):  # noqa: F811
    send, save, _ = users
    save()
    with pytest.raises(Forbidden):
        send("/dispatch/sources")
    assert configure(send, operations)[0] == 200
    with pytest.raises(Forbidden):
        send("/dispatch/sources", OPERATOR.sid)
    status, options = send("/dispatch/sources", body={"query": "SO1"})
    assert status == 200
    assert [person["sid"] for person in options["employees"]] == [ADMIN.sid, OPERATOR.sid]
    assert options["total"] == 1
    order = options["items"][0]
    assert (order["demand_id"], order["part_number"], order["quantity"], order["requested_on"]) == (
        "demand:SO1:UTLN-TEST:1",
        "UTLN-TEST",
        "1",
        "2026-10-20",
    )
    selection = {
        "generation_id": options["generation_id"],
        "policy_revision": options["policy_revision"],
        "demand_id": order["demand_id"],
        "part_number": order["part_number"],
        "quantity": "1",
        "build_on": "2026-10-16",
        "required_on": "2026-10-18",
    }
    status, review = send("/dispatch/preview", body=selection)
    assert status == 200 and review["context"] == context(operations)
    snapshot = review["source"]
    assert snapshot["required_on"] == "2026-10-18" and snapshot["demand"]["sales_order"] == "SO1"
    (component,) = snapshot["components"]
    assert (component["part_number"], component["quantity"], component["unit"]) == ("COMP", "10", "EA")
    assert component["line_id"].startswith("s-")
    assert send("/dispatch/preview", body=selection | {"quantity": "2"}) == (409, {"error": "dispatch_demand"})
    assert send("/dispatch/preview", body=selection | {"part_number": "COMP"})[0] == 409
    inactive = release_body(send, operations, workers=(OTHER,))
    assert send("/dispatch/release", body=inactive, command_id=str(uuid4())) == (409, {"error": "dispatch_staff"})
    invalid = release_body(send, operations)
    invalid["route"]["operations"][0]["line_ids"] = ["outsider"]
    assert send("/dispatch/release", body=invalid, command_id=str(uuid4())) == (409, {"error": "dispatch_bom"})
    assert send("/dispatch/queue", body={"scope": "team"})[1]["items"] == []


def release_body(
    send, operations, *, workers=(OPERATOR.sid,), reference=None, qty="1", steps=1, demand_id="demand:SO1:UTLN-TEST:1"
):
    status, sources = send("/dispatch/sources")
    assert status == 200
    selection = {
        "generation_id": sources["generation_id"],
        "policy_revision": sources["policy_revision"],
        "part_number": "UTLN-TEST",
        "quantity": qty,
        "build_on": "2026-10-15",
        "required_on": "2026-10-18",
    }
    if reference:
        selection["reference"] = reference
    else:
        selection["demand_id"] = demand_id
    status, preview = send("/dispatch/preview", body=selection)
    assert status == 200
    return {
        "expected_context": context(operations),
        "selection": selection,
        "preview_id": preview["preview_id"],
        "route": {
            "revision": "SHOP-1",
            "operations": [
                {
                    "name": "Build" if i == 0 else "Inspect",
                    "work_center": "Station " + str(i + 1),
                    "depends_on": [i] if i else [],
                    "worker_sids": list(workers),
                    "instruction": "Verify left-hole spacing",
                    "line_ids": [preview["source"]["components"][0]["line_id"]],
                }
                for i in range(steps)
            ],
        },
    }


def test_released_demand_and_routing_survive_refresh_and_are_shared_only_with_authorized_workers(
    users, operations, policies
):  # noqa: F811
    import psycopg

    from book_builder.service.dispatch_links import list_released_jobs, released_jobs_for_system
    from book_builder.service.dispatch_schema import verify_dispatch_extension
    from book_builder.service.store import Actor
    from pilot_tests.test_source_publication import generation

    send, save, _ = users
    save()
    with operations.users.store.transaction() as db:
        verify_dispatch_extension(db)
        with pytest.raises(Forbidden):
            list_released_jobs(db, ADMIN)
    assert configure(send, operations, members=[OPERATOR.sid, OTHER])[0] == 200
    body = release_body(send, operations, steps=2)
    key = str(uuid4())
    with pytest.raises(Forbidden):
        send(
            "/dispatch/release",
            OPERATOR.sid,
            command_id=key,
            body=body | {"expected_context": context(operations, sid=OPERATOR.sid)},
        )
    first = send("/dispatch/release", body=body, command_id=key)
    assert first[0] == 200 and first[1]["version"] == "1"
    job_id = first[1]["job_id"]
    assert send("/dispatch/release", body=body, command_id=str(uuid4()))[0] == 409
    assert send("/dispatch/receipt", body={"command_id": key}) == first
    assert send("/dispatch/receipt", OPERATOR.sid, body={"command_id": key})[0] == 404
    assert send("/dispatch/queue", OTHER)[1]["items"] == []
    assert send("/dispatch/job", OTHER, body={"job_id": job_id})[0] == 404
    with pytest.raises(Forbidden):
        send("/dispatch/queue", OPERATOR.sid, body={"scope": "team"})
    assert send("/dispatch/queue", ADMIN.sid, body={"scope": "team"})[1]["items"][0]["job_id"] == job_id
    assert send("/dispatch/queue", OPERATOR.sid)[1]["items"][0]["job_id"] == job_id
    detail = send("/dispatch/job", OPERATOR.sid, body={"job_id": job_id})[1]
    assert detail["operations"][1]["progress"]["status"] == "waiting"
    assert detail["employees"] == [] and detail["qr_rows"]
    with operations.users.store.transaction() as db:
        assert list_released_jobs(db, Actor(OTHER, uuid4())) == []
        jobs = list_released_jobs(db, OPERATOR)
        from book_builder.service.systems import require_system

        require_system(db, ADMIN, "dispatch", supervise=True)
        (linked,) = released_jobs_for_system(db)
        # Unstarted work can accrue another second of waiting between the two reads.
        assert linked["elapsed_seconds"] >= jobs[0]["elapsed_seconds"]
        assert linked == jobs[0] | {
            "elapsed_seconds": linked["elapsed_seconds"],
            "waiting_seconds": linked["elapsed_seconds"],
        }
        (job,) = jobs
        assert job["job_id"] == job_id and job["quantity"] == "1" and job["completed_at"] is None
        assert job["components"] == [
            {
                "part_number": "COMP",
                "quantity": "10",
                "unit": "EA",
                "line_id": detail["source"]["components"][0]["line_id"],
            }
        ]
    _, sources, root, _ = policies
    sources.publish(generation(root, stock=22), expected_generation=body["selection"]["generation_id"])
    assert send("/dispatch/release", body=body, command_id=key) == first
    assert send("/dispatch/release", body=body, command_id=str(uuid4())) == (409, {"error": "dispatch_source"})
    assert (
        send("/dispatch/release", body=body | {"preview_id": "0" * 64}, command_id=key)[1]["error"] == "changed_command"
    )
    assert send("/dispatch/job", OPERATOR.sid, body={"job_id": job_id})[1]["source"] == detail["source"]
    for table in ("dispatch_jobs", "dispatch_events"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege), operations.users.store.transaction(write=True) as db:
            db.execute("DELETE FROM companion_service." + table)


def change(send, app, job_id, version, kind, *, sid=OPERATOR.sid, principal=None, key=None, **fields):
    body = {
        "expected_context": context(app, sid=sid),
        "expected_version": str(version),
        "job_id": job_id,
        "action": {"kind": kind, **fields},
    }
    return send("/dispatch/action", principal or sid, command_id=key or str(uuid4()), body=body)


def test_conflicting_starts_lost_replies_and_reopening_a_second_service_client(
    users, operations, policies, signing_key
):
    from concurrent.futures import ThreadPoolExecutor
    from uuid import UUID

    from book_builder.bridge_assertions import Rejected
    from book_builder.service.api import InventoryOperations
    from book_builder.service.api_contract import ContextChanged
    from pilot_tests.test_inventory_api import call
    from tests.test_source_generation import INSTANCE

    send, save, _ = users
    save()
    assert configure(send, operations, members=[OPERATOR.sid, OTHER], supervisors=[OTHER])[0] == 200
    body = release_body(send, operations, qty="8", reference="Shop trial", steps=2)
    invalid = body | {
        "route": {
            "revision": "1",
            "operations": [{"name": "X", "work_center": "Bench", "worker_sids": [OPERATOR.sid], "depends_on": [1]}],
        }
    }
    with pytest.raises(Rejected):
        send("/dispatch/release", body=invalid, command_id=str(uuid4()))
    result = send("/dispatch/release", body=body, command_id=str(uuid4()))[1]
    job = result["job_id"]
    assert change(send, operations, job, 1, "start", operation_id=2) == (409, {"error": "dispatch_dependency"})
    with pytest.raises(ContextChanged):
        change(send, operations, job, 1, "start", operation_id=1, principal=OTHER)
    with pytest.raises(Rejected):
        change(send, operations, job, 1, "start", operation_id=1, actor_sid=OTHER)
    with pytest.raises(Forbidden):
        change(send, operations, job, 1, "start", operation_id=1, sid=OTHER)
    with ThreadPoolExecutor(2) as workers:
        starts = [workers.submit(change, send, operations, job, 1, "start", operation_id=1) for _ in range(2)]
    assert sorted(f.result()[0] for f in starts) == [200, 409]
    second = release_body(send, operations, reference="Other")
    second_id = send("/dispatch/release", body=second, command_id=str(uuid4()))[1]["job_id"]
    assert change(send, operations, second_id, 1, "start", operation_id=1) == (409, {"error": "dispatch_overlap"})
    assert send("/dispatch/queue", OPERATOR.sid, body={"work_center": "Station 2"})[1]["items"][0]["job_id"] == job

    key = str(uuid4())

    def report(qty):
        return change(send, operations, job, 2, "report", key=key, operation_id=1, good=qty, scrap="1", reason="Bent")

    first = report("5")
    assert first[0] == 200 and first == report("5")
    assert report("6") == (409, {"error": "changed_command"})
    assert change(send, operations, job, 3, "block", operation_id=1, reason="Needs cutter")[0] == 200
    _, _, root, _ = policies
    restarted = InventoryOperations(
        signing_key.public_key(), operations.users.store.database, generations=root, source_instance=UUID(INSTANCE)
    )
    try:
        latest = call(restarted, signing_key, "/dispatch/job", {"job_id": job}, sid=OPERATOR.sid)[1]
        assert latest["status"] == "blocked" and latest["version"] == "4"
        current = latest["operations"][0]["progress"]
        assert (current["good"], current["scrap"], current["remaining"], current["in_process"]) == ("5", "1", "3", "2")
        assert latest["sessions"][0]["employee"]["sid"] == OPERATOR.sid
        assert call(restarted, signing_key, "/dispatch/receipt", {"command_id": key}, sid=OPERATOR.sid) == first
    finally:
        restarted.close()
    assert configure(send, operations, expected_revision="1", mode="off", members=[])[0] == 200
    with pytest.raises(Forbidden):
        report("5")
    with pytest.raises(Forbidden):
        send("/dispatch/job", OPERATOR.sid, body={"job_id": job})
    assert configure(send, operations, expected_revision="2", members=[OTHER], supervisors=[OTHER])[0] == 200
    with pytest.raises(Forbidden):
        send("/dispatch/queue", OPERATOR.sid)
    assert send("/dispatch/job", OTHER, body={"job_id": job})[1]["version"] == "4"


def test_a_real_managed_sign_in_and_sign_out_own_the_clock_and_supervisor_approves_corrected_actuals(users, operations):
    from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT, Rejected
    from book_builder.service.dispatch_links import list_released_jobs
    from pilot_tests.test_employee_accounts import PERSONAL, TEMP, session
    from pilot_tests.test_service_users import FLAGS

    send, _, _ = users
    created = send(
        "/users/create-managed",
        command_id=str(uuid4()),
        body={
            "expected_context": context(operations),
            "username": "mill.1",
            "display_name": "Mill operator",
            "temporary_password": TEMP,
            "permissions": FLAGS,
        },
    )
    sid = created[1]["sid"]
    first = session(
        send(
            "/auth/activate",
            BOOTSTRAP_SUBJECT,
            body={"username": "mill.1", "temporary_password": TEMP, "new_password": PERSONAL},
        )
    )
    assert configure(send, operations, members=[sid, OPERATOR.sid], supervisors=[OPERATOR.sid])[0] == 200
    release = release_body(send, operations, workers=[sid], qty="5", reference="Kiosk trial")
    job = send("/dispatch/release", body=release, command_id=str(uuid4()))[1]["job_id"]
    assert send("/dispatch/queue", first)[1]["employee"] == {"sid": sid, "name": "Mill operator"}
    with pytest.raises(Rejected):
        send("/dispatch/queue", sid)
    assert change(send, operations, job, 1, "start", operation_id=1, sid=sid, principal=first)[0] == 200
    assert send("/auth/sign-out", first)[0] == 200
    with pytest.raises(Rejected):
        send("/dispatch/job", first, body={"job_id": job})
    second = session(send("/auth/sign-in", BOOTSTRAP_SUBJECT, body={"username": "mill.1", "password": PERSONAL}))

    def mine(version, kind, **fields):
        return change(send, operations, job, version, kind, sid=sid, principal=second, **fields)

    assert send("/dispatch/queue", second)[1]["running_job"] == job
    assert mine(2, "pause", operation_id=1, reason="Break")[0] == 200
    assert mine(3, "resume", operation_id=1)[0] == 200
    assert mine(4, "finish", operation_id=1, good="5")[0] == 200
    with pytest.raises(Forbidden):
        mine(5, "approve")
    assert mine(5, "correct", target_version="5", replacement={"good": "4"}, reason="Counted sample twice")[0] == 200
    assert change(send, operations, job, 6, "accept", request_version="6", reason="Recounted at station")[0] == 200
    assert mine(7, "resume", operation_id=1)[0] == 200
    assert mine(8, "finish", operation_id=1, good="1")[0] == 200
    with operations.users.store.transaction() as db:
        assert list_released_jobs(db, OPERATOR)[0]["completed_at"] is None
    approval = change(send, operations, job, 9, "approve")
    assert approval[0] == 200
    detail = send("/dispatch/job", OPERATOR.sid, body={"job_id": job})[1]
    from datetime import datetime

    assert datetime.fromisoformat(detail["finished_at"]) <= datetime.fromisoformat(detail["approved_at"])
    assert detail["status"] == "approved" and detail["version"] == "10"
    assert send("/dispatch/queue", second)[1]["items"] == []
    assert send("/dispatch/queue", second, body={"state": "approved"})[1]["items"][0]["remaining"] == "0"
    original = next(e for e in detail["events"] if e["version"] == "5")
    assert original["action"]["good"] == "5" and original["effective_output"]["good"] == "4"
    assert len(detail["sessions"]) == 3
    with operations.users.store.transaction() as db:
        released = list_released_jobs(db, OPERATOR)[0]
        assert released["completed_at"] == detail["finished_at"] and released["approved_at"] == approval[1]["at"]
        assert released["version"] == "10" and released["labor_seconds"] == detail["timing"]["labor_seconds"]


def test_startup_refuses_a_mutable_journal_or_changed_extension(policies, policy_instance):
    from psycopg import sql

    from book_builder.service.database import EnrollmentMismatch
    from book_builder.service.user_schema import verify_users_extension

    _, _, _, owner = policies
    runtime = sql.Identifier("pilot_runtime_" + policy_instance.instance_id.hex)

    def verify():
        with policy_instance.connect() as connection:
            verify_users_extension(connection)

    verify()
    owner.execute(sql.SQL("GRANT UPDATE (progress) ON companion_service.dispatch_events TO {}").format(runtime))
    with pytest.raises(EnrollmentMismatch, match="append-only"):
        verify()
    owner.execute(sql.SQL("REVOKE UPDATE (progress) ON companion_service.dispatch_events FROM {}").format(runtime))
    verify()
    owner.execute("UPDATE companion_service.dispatch_schema SET sql_sha256=%s", ("0" * 64,))
    with pytest.raises(EnrollmentMismatch, match="My Work schema"):
        verify()


def test_signed_refresh_tracks_open_ordinals_confirms_shipped_work_and_reads_running_clocks(
    users, operations, policies, monkeypatch
):
    import json
    from datetime import UTC, datetime, timedelta

    from book_builder.service import dispatch_links, dispatch_read, dispatch_repository
    from tests.test_source_generation import prepare, receipt, source_files, write_table

    send, _, _ = users
    assert configure(send, operations, members=[OPERATOR.sid])[0] == 200
    _, sources, root, _ = policies
    now = datetime(2026, 12, 22, 8, tzinfo=UTC)
    for module in (dispatch_repository, dispatch_links, dispatch_read):
        monkeypatch.setattr(module, "clock", lambda db: now)

    def publish(shipped):
        data = source_files(root.parent / uuid4().hex)
        sales = root.parent / uuid4().hex
        sales.mkdir()
        row = dict(SONO="SO2", PARTNO="UTLN-TEST", ORQTYREQ=10, QTYSHIP=0, COMPLETE="N", DATEREQ="10/20/2026")
        write_table(
            sales,
            "SALES",
            "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10)",
            [row | {"SONO": "SO1", "QTYSHIP": shipped}, row | {"COMPLETE": "Y" if shipped else "N"}, row],
        )
        data["SALES.DBF"] = (sales / "SALES.DBF").read_bytes()
        capture = uuid4().hex
        evidence = json.loads(receipt(data, capture=capture))
        evidence["capturedAtUtc"] = now.isoformat().replace("+00:00", "Z")
        generation = prepare(root / uuid4().hex, data, capture=capture, encoded=json.dumps(evidence).encode())
        sources.publish(generation, expected_generation=sources.current().generation.generation_id)
        return generation.generation_id

    publish(0)
    sibling = release_body(send, operations, qty="10", demand_id="demand:SO2:UTLN-TEST:2")
    assert send("/dispatch/release", body=sibling, command_id=str(uuid4()))[0] == 200
    original = release_body(send, operations, qty="3")
    job_id = send("/dispatch/release", body=original, command_id=str(uuid4()))[1]["job_id"]
    now += timedelta(minutes=1)
    assert change(send, operations, job_id, 1, "start", operation_id=1, phase="setup")[0] == 200
    now += timedelta(minutes=10)
    detail = send("/dispatch/job", OPERATOR.sid, body={"job_id": job_id})[1]
    with operations.users.store.transaction() as db:
        linked = next(job for job in dispatch_links.list_released_jobs(db, OPERATOR) if job["job_id"] == job_id)
    assert all(linked[key] == value for key, value in detail["timing"].items())
    assert linked["operations"][0]["labor_seconds"] == linked["setup_seconds"] == 600
    assert change(send, operations, job_id, 2, "finish", operation_id=1, good="3")[0] == 200
    now += timedelta(minutes=1)
    latest = publish(3)
    renumbered = sibling["selection"] | {"demand_id": "demand:SO2:UTLN-TEST:1", "generation_id": latest}
    conflict = (409, {"error": "dispatch_reconcile"})
    assert send("/dispatch/preview", body=renumbered) == conflict
    assert send("/dispatch/release", body=sibling | {"selection": renumbered}, command_id=str(uuid4())) == conflict
    balance = release_body(send, operations, qty="7")
    checked = send("/dispatch/preview", body=balance["selection"])[1]
    assert checked["already_released"] == "0" and checked["shipment"] == {"quantity": "3", "job_ids": [job_id]}
    assert send("/dispatch/release", body=balance, command_id=str(uuid4())) == conflict
    confirmed = balance | {"confirmed_shipments": [job_id]}
    key = str(uuid4())
    saved = send("/dispatch/release", body=confirmed, command_id=key)
    assert saved[0] == 200 and send("/dispatch/release", body=confirmed, command_id=key) == saved
    assert send("/dispatch/release", body=balance, command_id=key) == (409, {"error": "changed_command"})
    assert send("/dispatch/preview", body=balance["selection"]) == (409, {"error": "dispatch_demand"})
    with operations.users.store.transaction() as db:
        stored = db.execute(
            "SELECT snapshot->'shipment' AS shipment FROM companion_service.dispatch_jobs WHERE job_id=%s",
            (saved[1]["job_id"],),
        ).fetchone()
        assert stored["shipment"] == checked["shipment"]

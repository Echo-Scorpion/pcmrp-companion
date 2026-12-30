"""Signed worker sessions and append-only stock transactions on the isolated integration fixture."""

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from types import ModuleType
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.picking_schema import verify_picking_extension
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401


@pytest.fixture
def picks(users, operations, policies, tmp_path, monkeypatch):  # noqa: F811
    send, _, _ = users
    _, sources, root, _ = policies
    sealed = generation(root, stock=6)
    sources.publish(sealed, expected_generation=sources.current().generation.generation_id)
    service = operations.picking
    service.source_check_file = tmp_path.resolve() / "pick-check.json"
    with service.store.transaction() as connection:
        verify_picking_extension(connection)
        state = service.store.state(connection)

    def verify_source(age=0):
        checked = datetime.now(UTC) - timedelta(minutes=age)
        service.source_check_file.write_text(
            json.dumps(
                {
                    "schema": "companion-source-check-status-1",
                    "instanceId": str(state["instance_id"]),
                    "sourceInstanceId": str(state["source_instance_id"]),
                    "lastSuccess": {
                        "generationId": sealed.generation_id,
                        "cursor": str(state["cursor"]),
                        "outcome": "unchanged",
                        "checkedAtUtc": checked.isoformat().replace("+00:00", "Z"),
                    },
                    "failedAtUtc": None,
                }
            ),
            encoding="utf-8",
        )

    verify_source()
    jobs = [
        dict(
            job_id=number,
            version="1",
            status="released",
            operations=[{"work_center": "Assembly", "labor_seconds": 0}],
            unit="EA",
            part_number="UTLN-TEST",
            revision="A",
            quantity="2",
            required_on="2026-12-28",
            released_at="2026-12-24T12:00:00Z",
            completed_at=None,
            components=[dict(line_id="001", part_number="COMP", quantity="4", unit="EA")],
        )
        for number in ("W-1", "W-2")
    ]
    dispatch = ModuleType("book_builder.service.dispatch_links")
    dispatch.released_jobs_for_system = lambda connection: jobs
    monkeypatch.setitem(sys.modules, dispatch.__name__, dispatch)

    def access(sid=OPERATOR.sid):
        return {"expected_context": context(operations, sid=sid)}

    def sheet(*numbers, sid=OPERATOR.sid):
        return send("/picking/sheet", sid, body=access(sid) | {"job_ids": list(numbers or ("W-1", "W-2"))})[1]

    def post(view, *, job="W-1", sid=OPERATOR.sid, key=None, **move):
        release = next(item for item in view["plan"]["jobs"] if item["job_id"] == job)
        body = access(sid) | {
            "expected_revision": view["revision"],
            "expected_generation": view["generation_id"],
            "job_id": job,
            "job_digest": release["job_digest"],
            "move": move,
        }
        return send("/picking/command", sid, body=body, command_id=key or str(uuid4()))

    def enable():
        assert configure(send, operations, system="picking")[0] == 200
        assert configure(send, operations, system="dispatch", expected_revision="1")[0] == 200

    return send, sheet, post, access, enable, verify_source, jobs


def test_paper_sheet_is_independent_while_unavailable_dispatch_has_no_invented_jobs(picks, operations, monkeypatch):  # noqa: F811
    send, sheet, _, access, _, _, _ = picks
    with pytest.raises(Forbidden):
        sheet()
    assert configure(send, operations, system="picking")[0] == 200
    assert send("/picking/jobs", OPERATOR.sid, body=access())[1]["dispatch_available"] is False
    assert configure(send, operations, system="dispatch", expected_revision="1")[0] == 200
    monkeypatch.setitem(sys.modules, "book_builder.service.dispatch_links", None)
    assert send("/picking/jobs", OPERATOR.sid, body=access())[1]["jobs"] == []
    paper = access() | {"work_orders": [{"work_order": "P-5", "part_number": "UTLN-TEST", "quantity": 1}]}
    document = send("/picking/sheet", OPERATOR.sid, body=paper)[1]
    assert document["revision"] == "0" and not document["can_record"]
    assert document["plan"]["jobs"][0]["can_open_work"] is False
    assert document["plan"]["rows"][0]["short"] == "4"
    with pytest.raises(Rejected):
        send("/picking/sheet", OPERATOR.sid, body=paper | {"job_ids": ["W-1"]})
    with pytest.raises(ContextChanged):
        send("/picking/jobs", ADMIN.sid, body=access())


def test_pick_sheet_links_match_signed_dispatch_job_access_across_grant_changes(users, operations):  # noqa: F811
    from pilot_tests.test_dispatch import release_body
    from pilot_tests.test_service_users import OTHER

    send, save, _ = users
    assert save()[0] == 200
    crew = [OPERATOR.sid, OTHER]
    assert configure(send, operations, members=crew)[0] == 200
    assert (
        configure(send, operations, system="picking", expected_revision="1", members=crew, supervisors=[OTHER])[0]
        == 200
    )
    jobs = []
    for worker, reference in zip(crew, ("Lift One", "Lift Two"), strict=True):
        command = release_body(send, operations, workers=[worker], reference=reference)
        status, result = send("/dispatch/release", body=command, command_id=str(uuid4()))
        assert status == 200
        jobs.append(result["job_id"])

    def read(sid):
        body = {"expected_context": context(operations, sid=sid), "job_ids": jobs}
        return send("/picking/sheet", sid, body=body)

    def check(sid, visible):
        status, response = read(sid)
        assert status == 200
        rows = response["plan"]["jobs"]
        assert {row["job_id"] for row in rows} == set(jobs)
        assert {row["job_id"] for row in rows if row["can_open_work"]} == visible
        for row in rows:
            assert "assigned_sids" not in row
            job_id = row["job_id"]
            assert send("/dispatch/job", sid, body={"job_id": job_id})[0] == (200 if job_id in visible else 404)

    check(OPERATOR.sid, {jobs[0]})
    check(OTHER, {jobs[1]})  # Picking supervision alone cannot grant My Work access.
    check(ADMIN.sid, set(jobs))
    assert configure(send, operations, expected_revision="2", members=crew, supervisors=[OTHER])[0] == 200
    check(OTHER, set(jobs))
    assert configure(send, operations, expected_revision="3", members=crew)[0] == 200
    check(OTHER, {jobs[1]})
    assert configure(send, operations, expected_revision="4", members=[OPERATOR.sid])[0] == 200
    assert read(OTHER) == (409, {"error": "pick_missing"})
    with pytest.raises(Forbidden):
        send("/dispatch/job", OTHER, body={"job_id": jobs[1]})


def test_two_workers_cannot_spend_the_same_area_stock_and_lost_reply_replays_after_aging(picks, operations):  # noqa: F811
    send, sheet, post, _, enable, verify_source, _ = picks
    enable()
    baseline = send("/inventory/detail", OPERATOR.sid, body={"part_number": "COMP"})[1]
    first = sheet()
    assert [row["suggested"] for row in first["plan"]["rows"]] == ["4", "2"]
    command = dict(action="gather", line_id="001", area="STORES", quantity="4")
    attempts = [
        dict(job=job, sid=sid, key=str(uuid4()), scan_id="SLIP-" + job)
        for job, sid in (("W-1", OPERATOR.sid), ("W-2", ADMIN.sid))
    ]
    with ThreadPoolExecutor(2) as pool:
        tasks = [pool.submit(post, first, **attempt, **command) for attempt in attempts]
        results = [task.result() for task in tasks]
    assert sorted(status for status, _ in results) == [200, 409]
    winner = next(index for index, result in enumerate(results) if result[0] == 200)
    retry = attempts[winner]
    other = attempts[1 - winner]
    fresh = sheet(other["job"])
    assert fresh["plan"]["rows"][0]["free"] == "2"
    assert post(fresh, **other, **command) == (409, {"error": "pick_short"})
    assert post(fresh, job=other["job"], **(command | {"quantity": "1", "scan_id": retry["scan_id"]})) == (
        409,
        {"error": "pick_scan"},
    )
    verify_source(90)
    assert post(first, **retry, **command) == results[winner]
    assert post(first, **retry, **(command | {"quantity": "1"})) == (409, {"error": "changed_command"})
    assert not sheet()["can_record"]
    assert post(fresh, job=other["job"], **(command | {"quantity": "1"})) == (409, {"error": "pick_unverified"})
    assert sheet()["revision"] == "1"
    assert send("/inventory/detail", OPERATOR.sid, body={"part_number": "COMP"})[1]["result"] == baseline["result"]


def test_workers_cannot_issue_one_staged_balance_twice_after_a_missing_reply(picks):  # noqa: F811
    _, sheet, post, _, enable, _, _ = picks
    enable()
    assert post(sheet(), action="gather", quantity="3", line_id="001", area="STORES", lot="B-3")[0] == 200
    assert post(sheet(), action="stage", reference="1", quantity="3")[0] == 200
    before = sheet()
    assert before["revision"] == "2"
    issue = dict(action="issue", reference="2", quantity="3")
    attempts = [dict(sid=sid, key=str(uuid4())) for sid in (OPERATOR.sid, ADMIN.sid)]
    with ThreadPoolExecutor(2) as pool:
        tasks = [pool.submit(post, before, **actor, **issue) for actor in attempts]
        results = [job.result() for job in tasks]
    assert sorted(status for status, reply in results) == [200, 409]
    winner = next(i for i, (status, _) in enumerate(results) if status == 200)
    assert post(before, **attempts[winner], **issue) == results[winner]
    status, reason = post(sheet(), sid=attempts[1 - winner]["sid"], **issue)
    assert status == 409 and reason == {"error": "pick_reference"}
    after = sheet()
    assert after["revision"] == "3"
    row = after["plan"]["rows"][0]
    assert (row["staged"], row["wip"], row["issued"], row["remaining"]) == ("0", "3", "3", "1")
    assert [item["movement"]["action"] for item in after["plan"]["history"]] == ["issue", "stage", "gather"]


def test_issue_replay_job_grants_and_source_changes(picks, operations, policies):  # noqa: F811
    send, sheet, post, _, enable, _, jobs = picks
    enable()
    first = sheet()
    assert post(first, action="gather", quantity="3", line_id="001", area="STORES", lot="B-3")[0] == 200
    assert post(sheet(), job="W-2", action="stage", reference="1", quantity="1")[0] == 409
    assert post(sheet(), action="stage", reference="1", quantity="2")[0] == 200
    view = sheet()
    key = str(uuid4())
    issue = dict(action="issue", reference="2", quantity="2", key=key)
    assert post(view, **issue)[1]["revision"] == "3"
    assert post(view, **issue)[1]["revision"] == "3"
    view = sheet()
    assert (view["plan"]["rows"][0]["wip"], view["plan"]["rows"][0]["remaining"]) == ("2", "1")
    with pytest.raises(Forbidden):
        post(view, action="scrap", quantity="1", reference="3", reason="Bent")
    with pytest.raises(Forbidden):
        post(view, action="reverse", reference="3", reason="Count wrong")
    charge = dict(action="charge", charge_type="labor", amount="17.15", reason="Bench setup")
    with pytest.raises(Forbidden):
        post(view, **charge)
    policies[3].execute(
        "UPDATE companion_service.principals SET account_name=%s WHERE sid=%s", (r"OFFICE\Robin", OPERATOR.sid)
    )
    assert post(view, sid=ADMIN.sid, **charge)[0] == 200
    assert sheet(sid=ADMIN.sid)["plan"]["jobs"][0]["wip_value"] == "17.15"
    worker = sheet()
    assert worker["plan"]["jobs"][0]["wip_value"] is None
    issue_entry = worker["plan"]["history"][1]
    assert issue_entry["actor"] == OPERATOR.sid and issue_entry["actor_name"] == "Robin"
    assert sheet(sid=ADMIN.sid)["plan"]["history"][1]["actor_name"] == "Robin"
    hidden = worker["plan"]["history"][0]
    assert hidden["actor"] == ADMIN.sid and not hidden.get("actor_name")
    assert hidden["open_quantity"] == "0" and hidden["movement"]["value"] is None
    assert hidden["movement"]["reason"] is None and not hidden["reversible"]
    assert post(worker, sid=ADMIN.sid, action="reverse", reference="4", reason="Misapplied")[0] == 200
    assert post(sheet(), action="return", reference="3", quantity="1", reason="Extra")[0] == 200
    before = sheet()
    assert before["plan"]["rows"][0]["free"] == "4"
    jobs[0]["components"][0]["quantity"] = "7"
    assert post(before, action="stage", reference="1", quantity="1") == (409, {"error": "stale_pick"})
    jobs[0]["components"][0]["quantity"] = "4"
    _, sources, root, _ = policies
    sources.publish(generation(root, stock=9), expected_generation=before["generation_id"])
    assert post(before, action="stage", reference="1", quantity="1") == (409, {"error": "stale_pick"})
    after = sheet()
    assert after["revision"] == "6" and after["plan"]["rows"][0]["free"] == "7"
    assert configure(send, operations, system="picking", mode="off", members=[], expected_revision="2")[0] == 200
    with pytest.raises(Forbidden):
        post(view, **issue)
    with pytest.raises(Forbidden):
        sheet()
    assert configure(send, operations, system="picking", expected_revision="3")[0] == 200
    assert sheet()["revision"] == "6"


def test_failed_append_leaves_no_stock_or_wip_effect_and_runtime_cannot_change_originals(picks, policies, operations):  # noqa: F811
    _, sheet, post, _, enable, _, _ = picks
    enable()
    *_, owner = policies
    before = sheet()
    owner.execute(
        "CREATE FUNCTION companion_service.fail_pick() RETURNS trigger LANGUAGE plpgsql AS $$ "
        "BEGIN RAISE EXCEPTION 'Synthetic pick rejection'; END $$"
    )
    owner.execute(
        "CREATE TRIGGER fail_pick AFTER INSERT ON companion_service.pick_journal "
        "FOR EACH ROW EXECUTE FUNCTION companion_service.fail_pick()"
    )
    with pytest.raises(psycopg.Error, match="Synthetic pick rejection"):
        post(before, action="gather", line_id="001", quantity="3", area="STORES")
    assert before == sheet()
    with pytest.raises(psycopg.errors.InsufficientPrivilege), operations.picking.store.transaction(write=True) as tx:
        tx.execute("DELETE FROM companion_service.pick_journal")


def test_post_12001_preserves_the_sheet_and_old_references_and_can_be_reversed(picks, policies):  # noqa: F811
    send, sheet, post, access, enable, _, _ = picks
    enable()
    *_, owner = policies
    assert post(sheet("W-1"), action="gather", quantity="4", line_id="001", area="STORES")[0] == 200
    assert post(sheet("W-1"), action="stage", quantity="4", reference="1")[0] == 200
    assert (
        post(sheet("W-1"), sid=ADMIN.sid, action="charge", charge_type="labor", amount="0.01", reason="Fixture")[0]
        == 200
    )
    # Seed the boundary once in the disposable fixture. Only the actual boundary
    # crossing and recovery use the signed command path.
    owner.execute(
        "INSERT INTO companion_service.pick_journal "
        "(revision,actor_sid,assertion_id,command_id,input_sha256,generation_id,movement) "
        "SELECT n, actor_sid, gen_random_uuid(), gen_random_uuid(), input_sha256,generation_id,movement "
        "FROM companion_service.pick_journal CROSS JOIN generate_series(4,12000) AS s(n) WHERE revision=3"
    )

    def page(revision, *, sid=OPERATOR.sid, **fields):
        return send(
            "/picking/sheet", sid, body=access(sid) | {"job_ids": ["W-1"], "journal": {"revision": revision, **fields}}
        )

    before = sheet("W-1")
    assert before["revision"] == "12000" and len(before["plan"]["history"]) == 25
    staged = page("12000", view="open")[1]["plan"]["history"]
    assert [(event["revision"], event["open_quantity"]) for event in staged] == [("2", "4")]
    issue = dict(action="issue", reference="2", quantity="4", unit_cost="1", sid=ADMIN.sid, key=str(uuid4()))
    accepted = post(before, **issue)
    assert accepted[0] == 200 and accepted[1]["revision"] == "12001"
    assert post(before, **issue) == accepted
    assert page("12000", page=2) == (409, {"error": "stale_pick"})
    after = sheet("W-1", sid=ADMIN.sid)
    assert after["plan"]["journal"] == {"page": 1, "pages": 481, "total": 12001, "view": "all"}
    assert after["plan"]["jobs"][0]["wip_value"] == "123.98"
    assert after["plan"]["rows"][0]["wip"] == "4" and after["plan"]["rows"][0]["free"] == "2"
    oldest = page("12001", page=481)[1]["plan"]["history"]
    assert len(oldest) == 1 and oldest[0]["revision"] == "1" and oldest[0]["open_quantity"] == "0"
    with pytest.raises(Forbidden):
        page("12001", view="reversible")
    assert post(after, sid=ADMIN.sid, action="reverse", reference="12001", reason="Recount")[0] == 200
    restored = page("12002", sid=ADMIN.sid, view="open")[1]["plan"]
    assert restored["history"][0]["revision"] == "2" and restored["rows"][0]["staged"] == "4"
    assert restored["jobs"][0]["wip_value"] == "119.98" and restored["rows"][0]["free"] == "2"


def test_unreadable_posting_rolls_back_the_journal_and_command_key(picks, monkeypatch):
    from book_builder.service import picking

    _, sheet, post, _, enable, _, _ = picks
    enable()
    before = sheet("W-1")
    change = dict(action="gather", line_id="001", quantity="2", area="STORES", scan_id="CHECK-SIZE", key=str(uuid4()))
    with monkeypatch.context() as patch:
        patch.setattr(picking, "MAX_SHEET_BYTES", 1)
        assert post(before, **change) == (409, {"error": "pick_limit"})
    assert sheet("W-1") == before
    assert post(before, **change)[1]["revision"] == "1"
    assert sheet("W-1")["plan"]["rows"][0]["free"] == "4"

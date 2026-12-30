"""Signed calls against the owned service database with synthetic source fixtures only."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

CARD = {
    "card_id": "BIN-A",
    "part_number": "CLIP",
    "source_kind": "buy",
    "source": "Supply Co",
    "area": "Stores",
    "bin": "L",
    "second_bin": "R",
    "stock_unit": "EA",
    "trigger": "20",
    "refill": "40",
}
TARGET = {
    "employee_id": "E-18",
    "employee": "Sample Trainee",
    "shift": "Early",
    "station": "Inspection",
    "skill_id": "GAUGE",
    "skill": "Gauge",
    "level": 3,
    "procedure_id": "INS-10",
}


@pytest.fixture
def lean(users, operations, policies):  # noqa: F811
    policies[3].execute(
        "UPDATE companion_service.principals SET account_name=CASE WHEN sid=%s THEN %s ELSE %s END",
        (ADMIN.sid, r"OFFICE\River", r"OFFICE\Jules"),
    )
    send, save, _ = users
    save(purchasing=False)

    def enable(name, *, members=(), supervisors=(), off=False):
        last = send("/users/systems")[1]["revision"]
        assert (
            configure(
                send,
                operations,
                system=name,
                members=[] if off else list(dict.fromkeys([OPERATOR.sid, *members, *supervisors])),
                mode="off" if off else "pilot",
                supervisors=list(supervisors),
                expected_revision=last,
            )[0]
            == 200
        )

    def call(route, sid=ADMIN.sid, *, command=None, **fields):
        from book_builder.service.admission import WRITE_ROUTES

        path = "/lean/" + route
        body = {"expected_context": context(operations, sid=sid)} | fields
        return send(path, sid, command_id=(command or str(uuid4())) if path in WRITE_ROUTES else "", body=body)

    return call, enable


@pytest.fixture
def lean_release(lean, users, operations):  # noqa: F811
    from pilot_tests.test_dispatch import release_body

    _, enable = lean
    send, _, _ = users
    enable("dispatch", members=[OTHER])

    def release(reference, *names):
        body = release_body(send, operations, reference=reference, steps=len(names))
        for plan, name in zip(body["route"]["operations"], names, strict=True):
            plan["name"] = name
        status, result = send("/dispatch/release", body=body, command_id=str(uuid4()))
        assert status == 200
        return result["job_id"]

    return release


def test_cards_are_opt_in_separate_from_purchasing_with_atomic_versioned_batch_and_reprint(lean):
    call, enable = lean
    card = {"expected_version": "0", "card": CARD}
    for name in ("cards", "procedures", "skills"):
        with pytest.raises(Forbidden):
            call(name)
    enable("kanban")
    assert call("cards", OPERATOR.sid)[1]["items"] == []
    with pytest.raises(Forbidden):
        call("save-cards", OPERATOR.sid, rows=[card])
    with pytest.raises(Forbidden):
        call("cards", OTHER)
    with pytest.raises(ContextChanged):
        call("save-cards", rows=[card], expected_context=call("cards", OPERATOR.sid)[1]["context"])
    key = str(uuid4())
    saved = call("save-cards", rows=[card], command=key)
    assert saved[0] == 200 and call("save-cards", rows=[card], command=key) == saved
    second = {"expected_version": "0", "card": CARD | {"card_id": "B"}}
    assert call("save-cards", rows=[second], command=key) == (409, {"error": "changed_command"})
    assert call("save-cards", rows=[second, card])[0] == 409
    with pytest.raises(Rejected):
        call("save-cards", rows=[second, card | {"card": CARD | {"trigger": "-1"}}])
    items = call("cards", show="reprint")[1]["items"]
    assert len(items) == 1 and items[0]["card"] | CARD == items[0]["card"]
    assert items[0]["needs_label"] and len(items[0]["grid"]) >= 21
    assert call("confirm-labels", cards=[{"key": "BIN-A", "version": "1"}])[0] == 200
    assert not call("cards", show="reprint")[1]["items"]
    changed = {"expected_version": "1", "card": CARD | {"trigger": "15"}}
    assert call("save-cards", rows=[changed])[0] == 200
    assert call("confirm-labels", cards=[{"key": "BIN-A", "version": "1"}])[0] == 409
    assert call("cards", show="reprint")[1]["items"][0]["version"] == "2"
    enable("kanban", off=True)
    with pytest.raises(Forbidden):
        call("save-cards", rows=[card], command=key)
    enable("kanban")
    assert call("cards", part_number="CLIP")[1]["items"][0]["card"]["trigger"] == "15"
    enable("procedures")
    publish(call)
    linked = CARD | {"procedure_id": "INS-10"}
    assert call("save-cards", rows=[{"expected_version": "2", "card": linked}])[0] == 200
    enable("procedures", off=True)
    assert call("save-cards", rows=[{"expected_version": "3", "card": linked | {"bin": "A"}}])[0] == 200
    with pytest.raises(Forbidden):
        call("save-cards", rows=[{"expected_version": "4", "card": linked | {"procedure_id": "INS-20"}}])


def test_two_operators_make_one_pull_and_a_late_retry_does_not_open_the_next_cycle(lean):
    call, enable = lean
    enable("kanban")
    call("save-cards", rows=[{"expected_version": "0", "card": CARD}])
    command = dict(card_id="BIN-A", version="1", expected_event="0", action="request")
    key = str(uuid4())
    with ThreadPoolExecutor(2) as pool:
        jobs = [pool.submit(call, "refill", sid, command=key, **command) for sid in (ADMIN.sid, OPERATOR.sid)]
    replies = [job.result() for job in jobs]
    assert sorted(reply[1]["outcome"] for reply in replies) == ["existing", "requested"]
    assert {reply[1]["reference"] for reply in replies} == {"BIN-A/1/1"}
    assert call("save-cards", rows=[{"expected_version": "1", "card": CARD | {"refill": "60"}}]) == (
        409,
        {"error": "lean_open_pull"},
    )
    purchase = command | {
        "expected_event": "1",
        "action": "reorder",
        "reference": "PO 50 line 2",
        "expected_date": "2027-01-10",
    }
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **purchase)
    assert call("refill", **purchase)[1]["outcome"] == "reordered"
    assert call("cards")[1]["items"][0]["refill"]["reference"] == "PO 50 line 2"
    operator = call("cards", OPERATOR.sid, show="open")[1]["items"]
    assert len(operator) == 1 and operator[0]["card"]["refill"] == "40"
    assert operator[0]["refill"]["reference"] is None and "PO 50" not in str(operator)
    done = command | {"expected_event": "2", "action": "refill"}
    assert call("refill", OPERATOR.sid, **done)[1]["outcome"] == "refilled"
    assert call("refill", OPERATOR.sid, command=key, **command) == replies[1]
    assert call("refill", OPERATOR.sid, **command)[0] == 409
    assert not call("cards", show="open")[1]["items"]


def publish(call, previous="0", **changes):
    content = procedure(**changes).model_dump(mode="json")
    saved = call(
        "save-procedure",
        expected_revision=previous,
        expected_status="approved" if previous != "0" else None,
        content=content,
    )
    assert saved[0] == 200
    number = saved[1]["revision"]
    approved = call(
        "review-procedure",
        procedure_id="INS-10",
        revision=number,
        decision="approve",
        reviewed_languages=["en", "es"],
        note="Read both languages",
    )
    assert approved[1]["outcome"] == "approved"
    return number


def test_two_operators_replay_a_lost_partial_placement_without_changing_the_cancelled_balance(lean):
    call, enable = lean
    enable("kanban", members=[OTHER])
    card = CARD | {"trigger": "5", "refill": "20"}
    assert call("save-cards", rows=[{"expected_version": "0", "card": card}])[0] == 200
    key = dict(card_id="BIN-A", version="1")

    def read(sid):
        status, result = call("cards", sid, card_ids=["BIN-A"])
        assert status == 200
        (item,) = result["items"]
        return item["refill"], result["history"]

    requested = call("refill", OPERATOR.sid, **key, action="request", expected_event="0")
    assert requested[0] == 200 and requested[1]["reference"] == "BIN-A/1/1"
    place = dict(**key, action="refill", stock_unit="EA")
    first = call("refill", OPERATOR.sid, **place, expected_event="1", placed_quantity="5")
    assert first[0] == 200 and first[1]["outcome"] == "partly_refilled"

    # Both operators read event 2 before either submits. No timing or thread ordering is needed.
    left, _ = read(OPERATOR.sid)
    right, _ = read(OTHER)
    for seen in (left, right):
        assert seen["request"] == "1" and seen["event"] == "2"
        assert seen["placed_total"] == "5" and seen["remaining_quantity"] == "15"
    seven = dict(**place, expected_event=right["event"], placed_quantity="7")
    six = dict(**place, expected_event=left["event"], placed_quantity="6")
    command = str(uuid4())

    # Simulate a lost acknowledgment by setting aside the server reply until verification.
    original = call("refill", OTHER, command=command, **seven)
    # Six would fit in the remaining eight. Only the old event makes this attempt stale.
    assert call("refill", OPERATOR.sid, **six) == (409, {"error": "stale_lean"})
    observed, _ = read(OPERATOR.sid)
    assert (observed["event"], observed["placed_total"], observed["remaining_quantity"]) == ("3", "12", "8")
    before = read(ADMIN.sid)
    assert len(before[1]) == 3

    # The same seven with a fresh ID is a stale placement. Only the original ID can replay it.
    assert call("refill", OTHER, **seven) == (409, {"error": "stale_lean"})
    retry = call("refill", OTHER, command=command, **seven)
    assert retry == original and retry[0] == 200
    assert (retry[1]["outcome"], retry[1]["revision"], retry[1]["reference"]) == ("partly_refilled", "3", "BIN-A/1/1")
    assert read(ADMIN.sid) == before

    stopped = call("refill", ADMIN.sid, **key, action="cancel", expected_event="3", reason="Bin relocated")
    assert stopped[0] == 200 and stopped[1]["outcome"] == "cancelled" and stopped[1]["revision"] == "4"
    current, history = read(ADMIN.sid)
    assert current["state"] == "cancelled" and current["reason"] == "Bin relocated"
    assert current["placed_total"] == "12" and current["remaining_quantity"] == "8"
    assert [row["recorded_by"] for row in history] == [ADMIN.sid, OTHER, OPERATOR.sid, OPERATOR.sid]
    events = [row["refill"] for row in history]
    assert all(e["request"] == "1" and e["requested_quantity"] == "20" and e["stock_unit"] == "EA" for e in events)
    assert [(e["event"], e.get("placed_quantity"), e["placed_total"], e["remaining_quantity"]) for e in events] == [
        ("4", None, "12", "8"),
        ("3", "7", "12", "8"),
        ("2", "5", "5", "15"),
        ("1", None, "0", "20"),
    ]

    # Verifying the old placement after cancellation must leave the request closed.
    assert call("refill", OTHER, command=command, **seven) == original
    assert read(ADMIN.sid) == (current, history)
    assert not call("cards", OPERATOR.sid, show="open")[1]["items"]
    assert not call("cards", OTHER, signal="partial")[1]["items"]


def test_buyer_adds_the_po_after_reorder_with_one_request_and_a_redacted_append_only_history(lean):
    call, enable = lean
    enable("kanban", supervisors=[OTHER])
    call("save-cards", rows=[{"expected_version": "0", "card": CARD}])
    card = dict(card_id="BIN-A", version="1")
    first = call("refill", OPERATOR.sid, **card, expected_event="0", action="request")[1]
    assert call("refill", **card, expected_event="1", action="reorder")[1]["reference"] == first["reference"]
    link = card | dict(expected_event="2", action="update_supply", reference="PO 74 line 3", expected_date="2027-01-10")
    with pytest.raises(Forbidden):
        call("refill", OPERATOR.sid, **link)
    with pytest.raises(Forbidden):
        call("refill", OTHER, **link)
    key = str(uuid4())
    updated = call("refill", command=key, **link)
    assert updated[0] == 200 and updated[1]["reference"] == first["reference"]
    assert updated[1]["revision"] == "3" and updated[1]["outcome"] == "reordered"
    assert call("refill", **(link | {"expected_date": "2027-01-11"})) == (409, {"error": "stale_lean"})
    assert call("refill", **card, expected_event="3", action="update_supply", expected_date="2027-01-12")[0] == 200
    assert call("refill", command=key, **link) == updated
    assert (
        call("refill", OPERATOR.sid, **card, expected_event="0", action="request")[1]["reference"] == first["reference"]
    )
    buyer = call("cards", card_ids=["BIN-A"], show="open")[1]
    assert len(buyer["items"]) == 1
    history = buyer["history"]
    assert [entry["refill"]["event"] for entry in history] == ["4", "3", "2", "1"]
    assert [entry["refill"]["expected_date"] for entry in history] == ["2027-01-12", "2027-01-10", None, None]
    assert all(entry["refill"]["request"] == "1" for entry in history)
    assert history[0]["refill"]["reference"] == "PO 74 line 3"
    assert history[0]["recorded_by"] == ADMIN.sid and history[0]["refill"]["supply_updated"]
    assert history[0]["recorded_by_name"] == "River"
    assert not history[2]["refill"]["supply_updated"]
    staff = call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]
    assert all(entry["recorded_by"] is None and not entry.get("recorded_by_name") for entry in staff["history"])
    assert "River" not in str(staff) and "Jules" not in str(staff)
    assert "PO 74" not in str(staff) and "2027-01" not in str(staff)
    assert "PO 74" not in str(call("cards", OTHER, card_ids=["BIN-A"])[1])
    assert call("refill", **card, expected_event="2", action="refill")[0] == 409
    assert call("refill", OPERATOR.sid, **card, expected_event="4", action="refill")[0] == 200
    assert call("refill", **(link | {"expected_event": "5"})) == (409, {"error": "lean_transition"})


def test_private_drafts_two_reviews_pinned_checks_holds_and_feedback(lean):
    call, enable = lean
    enable("procedures")
    content = procedure(signoffs=2, operation="Inspect").model_dump(mode="json")
    assert call("save-procedure", expected_revision="0", expected_status=None, content=content)[0] == 200
    assert not call("procedures", OPERATOR.sid)[1]["items"]
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1")[0] == 409
    review = dict(
        procedure_id="INS-10", revision="1", decision="approve", reviewed_languages=["en", "es"], note="Reviewed both"
    )
    with pytest.raises(Forbidden):
        call("review-procedure", OPERATOR.sid, **review)
    assert call("review-procedure", **review)[1]["outcome"] == "reviewing"
    assert call("review-procedure", **review) == (409, {"error": "lean_reviewed"})
    enable("procedures", supervisors=[OPERATOR.sid])
    assert call("review-procedure", OPERATOR.sid, **review)[1]["outcome"] == "approved"
    enable("procedures")
    assert publish(call, "1", title="New gauge") == "2"
    selected = call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1")[1]
    assert selected["content"]["title"] == "Check left hole" and selected["current"]["title"] == "New gauge"
    assert selected["reviews"] == [] and selected["author"] is None and not selected.get("author_name")
    assert "River" not in str(selected) and "Jules" not in str(selected)
    supervisor = call("procedure", procedure_id="INS-10", revision="1")[1]
    assert supervisor["author"] == ADMIN.sid and supervisor["author_name"] == "River"
    assert [(r["reviewer"], r["reviewer_name"]) for r in supervisor["reviews"]] == [
        (ADMIN.sid, "River"),
        (OPERATOR.sid, "Jules"),
    ]
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10")[1]["selected"]["revision"] == "2"
    record = dict(
        procedure_id="INS-10",
        revision="1",
        expected_current="2",
        action="run",
        language="es",
        job="J55",
        operation="Inspect",
        note="Check gauge",
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "14.01"}],
    )
    assert call("record-procedure", OPERATOR.sid, **(record | {"expected_current": "1"}))[0] == 409
    key = str(uuid4())
    held = call("record-procedure", OPERATOR.sid, command=key, **record)
    assert held[1]["outcome"] == "held" and held == call("record-procedure", OPERATOR.sid, command=key, **record)
    assert call("record-procedure", OPERATOR.sid, **record) == (409, {"error": "lean_hold"})
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", job="J55", operation="Inspect")[1]["held"]
    assert call("procedure", OPERATOR.sid, procedure_id="INS-10", revision="1", job="J55")[1]["held"]
    feedback = record | {"action": "feedback", "answers": [], "step": 2, "note": "Clarify the photo"}
    assert call("record-procedure", OPERATOR.sid, **feedback)[0] == 200
    with pytest.raises(Forbidden):
        call("procedure-log", OPERATOR.sid, procedure_id="INS-10")
    log = call("procedure-log", procedure_id="INS-10", open_only=True)[1]["entries"]
    assert len(log) == 2 and all(item["revision"] == "1" for item in log)
    failed = next(row for row in log if row["failed"])
    assert failed["answers"][1]["value"] == "14.01" and failed["failed"] == [2]
    resolve = dict(procedure_id="INS-10", revision="1", record_id=failed["record_id"], resolution="Fixture replaced")
    with pytest.raises(Forbidden):
        call("resolve-record", OPERATOR.sid, **resolve)
    assert call("resolve-record", **resolve)[0] == 200 and call("resolve-record", **resolve)[0] == 409
    assert len(call("procedure-log", procedure_id="INS-10", open_only=True)[1]["entries"]) == 1
    recent = call("procedure-log", procedure_id="INS-10")[1]["entries"]
    closed = next(r for r in recent if r["record_id"] == failed["record_id"])
    assert closed["actor"] == OPERATOR.sid and closed["actor_name"] == "Jules"
    assert closed["resolved_by"] == ADMIN.sid and closed["resolved_by_name"] == "River"


def test_numbered_operations_with_one_name_hold_independently_and_keep_legacy_protection(lean, lean_release):
    call, enable = lean
    enable("procedures")
    long_name = "Finish " + "x" * 249
    publish(call, operation=long_name)
    assert call("procedures", OPERATOR.sid, operation=long_name)[1]["items"][0]["operation"] == long_name
    assert not call("procedures", OPERATOR.sid, operation=long_name[:-1] + "y")[1]["items"]
    job = lean_release("Twin operations", "Finish ", " Finish", long_name)
    link = dict(procedure_id="INS-10", job=job, operation="Finish")
    run = dict(
        revision="1",
        expected_current="1",
        action="run",
        language="en",
        note="Check gauge",
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "14.01"}],
    )

    def held(**changes):
        return call("procedure", OPERATOR.sid, **(link | changes))[1]["held"]

    def record(**changes):
        return call("record-procedure", OPERATOR.sid, **(link | run | changes))

    first = record(operation_id=1)[1]
    assert first["outcome"] == "held"
    assert held(operation_id=1) and held(operation_id=1, operation="Finish ")
    assert held() and not held(operation_id=2)
    assert record(operation_id=1, serial="Another") == (409, {"error": "lean_hold"})
    assert record() == (409, {"error": "lean_hold"})
    assert record(operation_id=2)[1]["outcome"] == "held"
    assert record(operation_id=3, operation=long_name)[1]["outcome"] == "held"
    assert held(operation=long_name)
    assert record(operation_id=3, operation=long_name[:-1] + "y") == (409, {"error": "lean_operation"})
    log = call("procedure-log", procedure_id="INS-10", open_only=True)[1]["entries"]
    assert {row["operation_id"]: row["operation"] for row in log} == {1: "Finish", 2: "Finish", 3: long_name}
    resolve = dict(procedure_id="INS-10", revision="1", record_id=first["reference"], resolution="Repaired")
    assert call("resolve-record", **resolve)[0] == 200
    assert not held(operation_id=1) and held(operation_id=2)
    # A historical unnumbered hold applies to both matching names until explicitly resolved.
    legacy = lean_release("Unnumbered instructions", "Finish", "Finish")
    assert record(job=legacy, operation="Finish  ")[1]["outcome"] == "held"
    assert held(job=legacy.lower(), operation_id=1) and held(job=legacy, operation_id=2)
    assert record(job=legacy, operation_id=2) == (409, {"error": "lean_hold"})
    assert record(job="OLD")[1]["outcome"] == "held"
    assert held(job="old", operation=" finish ")


def test_numbered_checks_require_the_real_released_operation_and_current_access(lean, lean_release):
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, operation=" Finish ")
    for name in ("Finish", "Finish ", "  finish"):
        assert call("procedures", OPERATOR.sid, operation=name)[1]["items"][0]["operation"] == " Finish "
    job = lean_release("Single finish", "Finish")
    link = dict(procedure_id="INS-10", job=job, operation="Finish ", operation_id=1)
    run = dict(
        revision="1",
        expected_current="1",
        action="run",
        language="en",
        note="Set aside",
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "14.01"}],
    )
    key = str(uuid4())
    assert call("record-procedure", OPERATOR.sid, command=key, **link, **run)[1]["outcome"] == "held"
    assert call("record-procedure", OPERATOR.sid, **link, **run) == (409, {"error": "lean_hold"})
    denied = (409, {"error": "lean_operation"})
    for update in (
        {"operation_id": 2},
        {"operation": "Polish"},
        {"operation_id": None, "operation": "Polish"},
        {"job": "WO-0000000000000000"},
        {"job": "EXTERNAL"},
    ):
        assert call("procedure", OPERATOR.sid, **(link | update)) == denied
        assert call("record-procedure", OPERATOR.sid, **(link | update), **run) == denied
    # Procedures supervision alone cannot see another employee's released job.
    assert call("record-procedure", OTHER, **link, **run) == denied
    assert len(call("procedure-log", procedure_id="INS-10")[1]["entries"]) == 1
    enable("dispatch", off=True)
    with pytest.raises(Forbidden):
        call("record-procedure", OPERATOR.sid, command=key, **link, **run)
    assert call("record-procedure", OPERATOR.sid, **(link | {"job": "OLD", "operation_id": None}), **run)[0] == 200


def test_lost_passing_acknowledgment_replays_its_original_revision_after_a_new_approval(lean, lean_release):
    call, enable = lean
    enable("procedures")
    publish(call, operation="Finish")
    job = lean_release("Passing inspection", "Finish")
    run = dict(
        procedure_id="INS-10",
        revision="1",
        expected_current="1",
        job=job,
        operation="Finish",
        operation_id=1,
        action="run",
        language="en",
        answers=[{"step": 1, "value": "pass"}, {"step": 2, "value": "13"}],
    )
    key = str(uuid4())
    accepted = call("record-procedure", OPERATOR.sid, command=key, **run)
    assert accepted[1]["outcome"] == "recorded"
    assert publish(call, "1", operation="Finish", title="Revised test") == "2"
    assert call("record-procedure", OPERATOR.sid, command=key, **run) == accepted
    assert call("record-procedure", OPERATOR.sid, command=key, **(run | {"expected_current": "2"})) == (
        409,
        {"error": "changed_command"},
    )
    records = call("procedure-log", procedure_id="INS-10")[1]["entries"]
    assert [(entry["record_id"], entry["revision"]) for entry in records] == [(accepted[1]["reference"], "1")]


def test_skills_supervisors_retain_history_across_retraining_expiry_and_disabled_procedures(lean):
    call, enable = lean
    enable("skills")
    target = dict(expected_version="0", target=TARGET)
    with pytest.raises(Forbidden):
        call("skills", OPERATOR.sid)
    with pytest.raises(Forbidden):
        call("save-target", OPERATOR.sid, **target)
    with pytest.raises(Forbidden):
        call("save-target", **target)
    enable("procedures")
    publish(call)
    assert call("save-target", **target)[0] == 200 and call("save-target", **target)[0] == 409
    start = call("skills")[1]
    assert start["today"] == date.today().isoformat()
    approval = call("procedure", procedure_id="INS-10")[1]["reviews"][-1]["reviewed_at"]
    assert start["items"][0]["reverify_on"] == datetime.fromisoformat(approval).astimezone().date().isoformat()
    person = dict(employee_id="E-18", skill_id="GAUGE")
    assessment = dict(
        level=3,
        assessed_on=start["today"],
        kind="observed",
        evidence="Observed rig A",
        procedure_id="INS-10",
        procedure_revision="1",
    )
    saved = call("assess", **person, expected_version="1", assessment=assessment)
    assert saved[1]["outcome"] == "assessed"
    assert call("skills", shift="Early")[1]["items"][0]["gaps"] == []
    publish(call, "1", requires_reverification=False)
    assert not call("skills")[1]["items"][0]["gaps"]
    publish(call, "2", requires_reverification=True)
    publish(call, "3", requires_reverification=False)
    row = call("skills")[1]["items"][0]
    assert row["gaps"] == ["reverify"] and row["assessed_revision"] == "1" and row["reverify_since"] == "3"
    assert call("assess", **person, expected_version="2", assessment=assessment)[0] == 409
    day = date.fromisoformat(row["reverify_on"])
    replacement = assessment | {"procedure_revision": "4", "assessed_on": day.isoformat(), "evidence": "Certificate B"}
    backdated = replacement | {"assessed_on": (day - timedelta(days=1)).isoformat()}
    assert call("assess", **person, expected_version="2", assessment=backdated) == (
        409,
        {"error": "lean_skill_retraining"},
    )
    assert call("skills")[1]["items"][0]["gaps"] == ["reverify"]
    assert call("assess", **person, expected_version="2", assessment=replacement)[0] == 200
    assert call("skills")[1]["items"][0]["gaps"] == []
    enable("procedures", off=True)
    assert "unavailable" in call("skills")[1]["items"][0]["gaps"]
    with pytest.raises(Forbidden):
        call("skill-history", OPERATOR.sid, **person)
    file = call("skill-history", **person)[1]
    assert file["today"] == date.today().isoformat()
    history = file["events"]
    assert [row["version"] for row in history] == ["3", "2", "1"]
    assert history[1]["assessment"]["evidence"] == "Observed rig A"
    assert history[1]["assessment"]["procedure_revision"] == "1" and history[1]["recorded_by"] == ADMIN.sid
    assert history[1]["recorded_by_name"] == "River"


def test_cards_and_training_can_operate_independently_and_do_not_grant_an_employee_access(lean):
    call, enable = lean
    enable("kanban")
    linked = CARD | {"procedure_id": "INS-10"}
    with pytest.raises(Forbidden):
        call("save-cards", rows=[{"expected_version": "0", "card": linked}])
    enable("procedures")
    assert call("save-cards", rows=[{"expected_version": "0", "card": linked}]) == (409, {"error": "lean_not_approved"})
    publish(call)
    assert call("save-cards", rows=[{"expected_version": "0", "card": linked}])[0] == 200
    enable("procedures", off=True)
    assert call("cards", OPERATOR.sid, card_ids=["BIN-A"])[1]["items"][0]["card"]["procedure_id"] == "INS-10"
    assert call("refill", OPERATOR.sid, card_id="BIN-A", version="1", expected_event="0", action="request")[0] == 200
    enable("skills", supervisors=[OPERATOR.sid])
    target = TARGET | {"procedure_id": None}
    assert call("save-target", OPERATOR.sid, expected_version="0", target=target)[0] == 200
    assessment = {"assessed_on": "2020-01-01", "kind": "course", "level": 4, "evidence": "Course A"}
    assert (
        call("assess", OPERATOR.sid, employee_id="E-18", skill_id="GAUGE", expected_version="1", assessment=assessment)[
            0
        ]
        == 200
    )
    assert call("skills", OPERATOR.sid)[1]["items"][0]["gaps"] == []
    with pytest.raises(Forbidden):
        call("skills", OTHER)
    with pytest.raises(Forbidden):
        call("procedures", OPERATOR.sid)
    expired = assessment | {"expires_on": "2020-01-02"}
    assert call("assess", employee_id="E-18", skill_id="GAUGE", expected_version="2", assessment=expired)[0] == 200
    assert call("skills")[1]["items"][0]["gaps"] == ["expired"]
    assert call("save-target", expected_version="3", target=target | {"archived": True})[0] == 200
    assert call("skills")[1]["items"] == []
    assert call("skills", archived=True)[1]["items"][0]["gaps"] == ["archived"]


def test_one_skill_code_has_one_name_across_employees_and_shifts(lean):
    call, enable = lean
    enable("skills")
    first = TARGET | {"skill": "Gauge inspection", "procedure_id": None}
    second = first | {"employee_id": "E-19", "employee": "Another Trainee", "station": "Bay B", "shift": "Late"}
    assert call("save-target", expected_version="0", target=first)[0] == 200
    conflict = (409, {"error": "lean_skill_identity"})
    assert call("save-target", expected_version="0", target=second | {"skill": "Welding"}) == conflict
    assert call("save-target", expected_version="0", target=second | {"skill": "GAUGE   INSPECTION"})[0] == 200
    assert call("save-target", expected_version="1", target=first | {"skill": "Welding"}) == conflict
    assert call("save-target", expected_version="0", target=second | {"skill": "Welding", "skill_id": "WELD"})[0] == 200
    assert len(call("skills")[1]["items"]) == 3


def test_prior_name_conflict_is_visible_across_filters_and_repair_keeps_old_evidence(lean, operations):  # noqa: F811
    from book_builder.service.lean_skills import Assessment, SkillTarget
    from book_builder.service.lean_training import _append

    call, enable = lean
    enable("skills")
    first = TARGET | {"skill": "Inspection", "procedure_id": None}
    legacy = first | {"employee_id": "E-19", "employee": "Another Trainee", "shift": "Late", "skill": "Welding"}
    assert call("save-target", expected_version="0", target=first)[0] == 200
    # Simulate records created before the cross-employee identity check.
    registry = operations.users.store
    with registry.transaction(write=True) as connection:
        registry.state(connection, lock=True)
        previous = SkillTarget(**legacy)
        _append(connection, ADMIN, previous, 1)
        _append(
            connection,
            ADMIN,
            previous,
            2,
            Assessment(kind="observed", level=3, evidence="Weld sample", assessed_on=date.today()),
        )
    for shift in ("Early", "Late"):
        rows = call("skills", shift=shift)[1]["items"]
        assert len(rows) == 1 and "name_conflict" in rows[0]["gaps"]
    assessment = {"kind": "observed", "level": 3, "evidence": "Sample", "assessed_on": date.today().isoformat()}
    assert call("assess", employee_id="E-19", skill_id="GAUGE", expected_version="2", assessment=assessment) == (
        409,
        {"error": "lean_skill_identity"},
    )
    assert call("save-target", expected_version="2", target=legacy | {"skill": "Inspection"})[0] == 200
    corrected = call("skills", shift="Late")[1]["items"][0]
    assert corrected["gaps"] == ["unassessed"] and corrected["level"] is None
    original = call("skill-history", employee_id="E-19", skill_id="GAUGE")[1]["events"][1]
    assert original["assessment"]["evidence"] == "Weld sample" and original["target"]["skill"] == "Welding"


def test_runtime_can_append_but_never_update_or_remove_originals(operations):  # noqa: F811
    from book_builder.service.lean_schema import verify_lean_extension

    with operations.users.store.transaction() as connection:
        verify_lean_extension(connection)

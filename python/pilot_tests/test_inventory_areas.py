"""Exercise stockroom actions through the signed synthetic pilot surface."""

import asyncio
import json
import secrets
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb

from book_builder.bridge_assertions import Rejected
from book_builder.pilot.admission import BoundRequest, PilotAdmission
from book_builder.pilot.api import ContextChanged, PolicyOperations, openapi, parse_body
from book_builder.pilot.backup_archive import TABLES, export_archive, inventory, restore_archive, verify_archive
from book_builder.pilot.http import PolicyBackend
from book_builder.pilot.inventory_areas import AreaCommand, post_command
from book_builder.pilot.policy import Actor, Forbidden, PolicyService
from book_builder.pilot.schema import (
    InstanceMismatch,
    RuntimeDatabase,
    create_synthetic_instance,
    set_synthetic_principal,
)
from book_builder.service.admission import ServiceRequest
from pilot_tests import test_backup_archive, test_service_admission
from pilot_tests.test_policy_http import exchange, scope_for
from pilot_tests.test_service_admission import signed_request

ADMIN = "S-1-5-21-1-2-3-1001"
OPERATOR = "S-1-5-21-1-2-3-1002"
PATH = "/inventory-areas"
PART = "PILOT-STOCK-1"

signing_key = test_service_admission.signing_key
backup_tools = test_backup_archive.backup_tools


@pytest.fixture
def stockroom(local_postgres):
    return create_trial(local_postgres)


def create_trial(local_postgres):
    return create_synthetic_instance(
        local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        instance_id=uuid4(),
        administrator_sid=ADMIN,
        stockroom_sid=OPERATOR,
        runtime_password=secrets.token_urlsafe(32),
    )


@pytest.fixture
def stockroom_owner(local_postgres, stockroom):
    """Fault injection only on this test's new synthetic journal."""
    target = make_conninfo(local_postgres.conninfo, dbname=f"pcmrp_pilot_{stockroom.instance_id.hex}")
    with psycopg.connect(target, hostaddr="127.0.0.1", autocommit=True) as owner:
        assert owner.execute("SELECT instance_id, synthetic FROM pilot.instance").fetchone() == (
            stockroom.instance_id,
            True,
        )
        yield owner


def call(database, key, body=None, *, sid=OPERATOR, command=None, path=PATH):
    admission = PilotAdmission(key.public_key(), database)
    operations = PolicyOperations(admission, PolicyService(database))
    request = BoundRequest(
        "GET" if body is None else "POST",
        path,
        b"" if body is None else json.dumps(body).encode(),
        "" if body is None else "application/json",
        "pilot-v2",
        "",
        command or ("" if body is None else str(uuid4())),
    )
    return operations.execute(signed_request(key, admission, request, changes={"sub": sid}), request)


def intent(database, revision="1", *, sid=OPERATOR, **action):
    return {
        "expected_context": {"instance_id": str(database.instance_id), "actor_sid": sid},
        "expected_revision": revision,
        "part_number": PART,
        "operation": action,
    }


def transfer(database, revision="1", **changes):
    return intent(
        database,
        revision,
        **{
            "action": "transfer",
            "source": "STORES",
            "destination": "AREA2",
            "quantity": "1.125001",
            "reason": "Move coated stock to Paint",
            **changes,
        },
    )


def count(database, revision="1", *, area="STORES", quantity="3.5"):
    return intent(database, revision, action="count", area=area, quantity=quantity, reason="Recounted shelf")


def review(database, count_id, revision="2", *, action="approve", sid=ADMIN):
    return intent(database, revision, sid=sid, action=action, count_id=count_id, reason="Verified count sheet")


def test_one_person_cannot_bootstrap_both_stockroom_roles():
    with pytest.raises(InstanceMismatch, match="two distinct"):
        create_synthetic_instance(
            "",
            bootstrap_token=uuid4(),
            instance_id=uuid4(),
            administrator_sid=ADMIN,
            stockroom_sid=ADMIN,
            runtime_password=secrets.token_urlsafe(32),
        )


def test_movement_service_checks_the_asserted_context_before_opening_any_database():
    database = RuntimeDatabase(uuid4(), "")
    command = AreaCommand.model_validate(transfer(database))
    with pytest.raises(ContextChanged):
        post_command(database, Actor(ADMIN, uuid4()), uuid4(), command)
    with pytest.raises(InstanceMismatch):
        post_command(database, Actor(OPERATOR, uuid4()), uuid4(), command)


def test_only_pilot_v2_admits_inventory_area_requests():
    for method, body, content, command in [("GET", b"", "", ""), ("POST", b"{}", "application/json", str(uuid4()))]:
        for request in (
            ServiceRequest(method, PATH, body, content, "companion-v1", "", command),
            BoundRequest(method, PATH, body, content, "pilot-v1", "", command),
        ):
            with pytest.raises(Rejected, match="request_route"):
                request.validate()
        BoundRequest(method, PATH, body, content, "pilot-v2", "", command).validate()


def test_unenrolled_policy_trial_cannot_open_stockroom(policy_instance, signing_key):
    with pytest.raises(KeyError):
        call(policy_instance, signing_key, sid=ADMIN)
    with pytest.raises(KeyError):
        call(policy_instance, signing_key, transfer(policy_instance, sid=ADMIN), sid=ADMIN)


def test_history_is_a_bounded_read_only_page_in_the_closed_v2_contract():
    BoundRequest("GET", PATH + "/history/3", b"", "", "pilot-v2", "").validate()
    for suffix in ("/history/0", "/history/01", "/history/-1", "/history/1/2", "/history/1?actor=admin"):
        with pytest.raises(Rejected):
            BoundRequest("GET", PATH + suffix, b"", "", "pilot-v2", "").validate()
    with pytest.raises(Rejected):
        BoundRequest("POST", PATH + "/history/3", b"{}", "application/json", "pilot-v2", "", str(uuid4())).validate()
    spec = openapi()
    assert spec["paths"][PATH]["post"]["operationId"] == "postAreaCommand"
    assert spec["paths"][PATH]["get"]["operationId"] == "readInventoryAreas"
    assert spec["paths"][PATH + "/history/{before}"]["get"]["operationId"] == "readAreaHistory"
    assert spec["components"]["schemas"]["AreaCommand"]["additionalProperties"] is False
    assert spec["components"]["schemas"]["AreaView"]["properties"]["history"]["maxItems"] == 2


def test_commands_exclude_held_stock_unknown_parts_identity_injection_and_inexact_or_negative_amounts():
    body = {
        "part_number": PART,
        "expected_context": {"actor_sid": OPERATOR, "instance_id": str(uuid4())},
        "expected_revision": "1",
        "operation": {"action": "count", "area": "STORES", "quantity": "0", "reason": "Empty bin"},
    }
    assert parse_body(json.dumps(body).encode(), AreaCommand).operation.quantity == "0"
    changes = [
        {"part_number": "UNENROLLED"},
        {"expected_revision": "9223372036854775808"},
        {"role": "Administrator"},
        {"enabled": True},
        {"operation": {"action": "approve", "count_id": str(uuid4()), "reason": "Again", "quantity": "1"}},
        {"operation": {"action": "receive", "area": "STORES", "reason": "Receipt", "quantity": "1"}},
    ]
    for field, values in (
        ("quantity", [-1, True, 1, "-1", "-0", "1.0000001", "01", "1e2", "NaN", "10000000"]),
        ("area", ["AREA3", "AREA4", "Paint", "AREA20", "", None]),
        ("reason", ["", " ", "\t", "a\nb", "x" * 97]),
    ):
        changes.extend({"operation": {**body["operation"], field: value}} for value in values)
    for change in changes:
        with pytest.raises(Rejected, match="request_json"):
            parse_body(json.dumps({**body, **change}).encode(), AreaCommand)
    move = {"action": "transfer", "source": "STORES", "destination": "AREA2", "quantity": "1", "reason": "Restock"}
    for invalid in ({"source": "AREA3"}, {"destination": "AREA3"}, {"source": "AREA2"}, {"quantity": "0"}):
        with pytest.raises(Rejected, match="request_json"):
            parse_body(json.dumps({**body, "operation": {**move, **invalid}}).encode(), AreaCommand)


def test_signed_stockroom_view_excludes_the_held_delivery_from_planning(stockroom, signing_key):
    status, view = call(stockroom, signing_key)
    assert status == 200
    assert view["context"] == {"instance_id": str(stockroom.instance_id), "actor_sid": OPERATOR}
    assert view["part_number"] == PART
    assert view["role"] == "Operator"
    assert view["revision"] == "1" and view["count"] is None and view["history"] == []
    assert view["position"] == {
        "stores": "8",
        "paint": "2",
        "inspection": "3",
        "total_on_hand": "13",
        "planning_eligible_on_hand": "10",
        "planning_available": "4",
        "to_make": "0",
    }


def test_transfer_posts_both_sides_as_one_exact_replayable_movement(stockroom, signing_key):
    identity = str(uuid4())
    body = transfer(stockroom)
    status, result = call(stockroom, signing_key, body, command=identity)
    assert status == 200 and result["status"] == "transferred"
    event = result["entry"]
    assert event["command_id"] == identity and event["actor_sid"] == OPERATOR
    assert event["operation"] == body["operation"]
    assert event["role"] == "Operator" and event["at"] and event["assertion_id"]
    assert event["before"]["stores"] == "8" and event["before"]["paint"] == "2"
    assert event["after"] == {**event["before"], "stores": "6.874999", "paint": "3.125001"}
    assert call(stockroom, signing_key, body, command=identity) == (status, result)
    code, conflict = call(stockroom, signing_key, transfer(stockroom, quantity="2"), command=identity)
    assert (code, conflict["status"]) == (409, "changed_command")
    _, current = call(stockroom, signing_key)
    assert current["revision"] == "2" and current["history"] == [event]
    assert current["position"] == event["after"]


def test_only_another_authorized_actor_can_apply_the_exact_reviewed_count(stockroom, signing_key):
    identity = str(uuid4())
    status, recorded = call(stockroom, signing_key, count(stockroom), command=identity)
    assert status == 200 and recorded["status"] == "counted"
    _, view = call(stockroom, signing_key, sid=ADMIN)
    assert view["role"] == "Administrator"
    assert view["position"]["stores"] == "8" and view["revision"] == "2"
    pending = view["count"]
    assert pending["count_id"] == identity and pending["actor_sid"] == OPERATOR
    assert pending["area"] == "STORES" and pending["reason"] == "Recounted shelf"
    assert (pending["expected"], pending["counted"], pending["variance"]) == ("8", "3.5", "-4.5")
    assert pending["proposed"]["planning_available"] == "0"
    assert pending["proposed"]["to_make"] == "0.5"
    with pytest.raises(Forbidden):
        call(stockroom, signing_key, review(stockroom, identity, sid=OPERATOR))
    approval = str(uuid4())
    body = review(stockroom, identity)
    status, result = call(stockroom, signing_key, body, command=approval, sid=ADMIN)
    assert status == 200 and result["status"] == "adjusted"
    entry = result["entry"]
    assert entry["operation"]["count_id"] == identity and entry["actor_sid"] == ADMIN
    assert entry["before"] == view["position"] and entry["after"] == pending["proposed"]
    assert entry["after"]["inspection"] == "3"
    assert entry["after"]["paint"] == "2"
    assert call(stockroom, signing_key, body, command=approval, sid=ADMIN) == (200, result)
    _, current = call(stockroom, signing_key)
    assert current["position"] == entry["after"] and current["count"] is None
    assert current["history"] == [entry, recorded["entry"]]
    assert current["revision"] == "3"


def test_signed_nil_reviews_cannot_append_or_hide_earlier_declines(stockroom, stockroom_owner, signing_key):
    nil = "00000000-0000-0000-0000-000000000000"
    identity, command = str(uuid4()), str(uuid4())
    call(stockroom, signing_key, count(stockroom), command=identity)
    before = call(stockroom, signing_key, sid=ADMIN)
    for action in ("approve", "dismiss"):
        for revision in ("2", "1"):
            body = review(stockroom, nil, revision, action=action)
            with pytest.raises(Rejected, match="request_json"):
                call(stockroom, signing_key, body, command=command, sid=ADMIN)
    assert call(stockroom, signing_key, sid=ADMIN) == before

    # Recreate the two declines the earlier writer could retain. Only this
    # disposable trial's review targets change. Full reconciliation still runs.
    for action, revision, expected in (("approve", "2", "unknown_count"), ("dismiss", "1", "stale_revision")):
        body = review(stockroom, str(uuid4()), revision, action=action)
        status, result = call(stockroom, signing_key, body, sid=ADMIN)
        assert (status, result["status"]) == (409, expected)
    stockroom_owner.execute(
        "UPDATE pilot.area_journal SET entry=jsonb_set(entry,'{operation,count_id}',%s) WHERE ordinal IN (2,3)",
        (Jsonb(nil),),
    )
    for sid in (OPERATOR, ADMIN):
        status, current = call(stockroom, signing_key, sid=sid)
        assert status == 200 and current["revision"] == "2" and current["entries_checked"] == "3"
        assert current["count"] == before[1]["count"] and current["position"] == before[1]["position"]
        assert [row["status"] for row in current["history"]] == ["stale_revision", "unknown_count"]
        assert all(row["operation"]["count_id"] == nil for row in current["history"])
    status, result = call(stockroom, signing_key, review(stockroom, identity), sid=ADMIN, command=command)
    assert status == 200 and result["status"] == "adjusted"


def test_movement_even_if_reversed_requires_a_reasoned_dismissal_and_fresh_count(stockroom, signing_key):
    identity = str(uuid4())
    call(stockroom, signing_key, count(stockroom), command=identity)
    _, first = call(stockroom, signing_key, transfer(stockroom, "2"))
    assert first["status"] == "transferred"
    _, back = call(stockroom, signing_key, transfer(stockroom, "3", source="AREA2", destination="STORES"))
    assert back["entry"]["after"]["stores"] == "8"
    assert call(stockroom, signing_key, count(stockroom, "4"))[1]["status"] == "count_pending"
    stale = review(stockroom, identity, "4")
    code, conflict = call(stockroom, signing_key, stale, sid=ADMIN)
    assert (code, conflict["status"]) == (409, "count_conflict")
    _, view = call(stockroom, signing_key, sid=ADMIN)
    assert view["count"]["revision"] == "2" and view["revision"] == "4"
    assert view["position"] == back["entry"]["after"]
    dismiss = review(stockroom, identity, "4", action="dismiss")
    dismiss["operation"]["reason"] = "Movement during count. Count again."
    code, dismissed = call(stockroom, signing_key, dismiss, sid=ADMIN)
    assert (code, dismissed["status"]) == (200, "dismissed")
    assert dismissed["entry"]["before"] == dismissed["entry"]["after"]
    assert call(stockroom, signing_key, count(stockroom, "5", quantity="8"))[1]["status"] == "matched"
    _, confirmed = call(stockroom, signing_key)
    assert confirmed["count"] is None and confirmed["revision"] == "6"
    assert confirmed["position"] == view["position"]


def test_reconciliation_blocks_even_an_older_inconsistent_entry_after_a_partial_restore(
    stockroom, stockroom_owner, signing_key
):
    for revision in range(1, 5):
        call(stockroom, signing_key, transfer(stockroom, str(revision), quantity="1"))
    _, current = call(stockroom, signing_key)
    assert current["entries_checked"] == "4" and current["position"]["stores"] == "4"
    stockroom_owner.execute(
        """UPDATE pilot.area_journal SET entry=jsonb_set(entry,'{after,stores}','"6"') WHERE ordinal=1"""
    )
    with pytest.raises(InstanceMismatch):
        call(stockroom, signing_key)
    with pytest.raises(InstanceMismatch):
        call(stockroom, signing_key, count(stockroom, "5"))


def test_replay_rejects_invalid_audit_metadata_outside_the_displayed_page(stockroom, stockroom_owner, signing_key):
    for revision in ("1", "2", "3"):
        call(stockroom, signing_key, transfer(stockroom, revision, quantity="1"))
    before = call(stockroom, signing_key)
    original = stockroom_owner.execute("SELECT entry FROM pilot.area_journal WHERE ordinal=1").fetchone()[0]
    assert original["command_id"] not in {entry["command_id"] for entry in before[1]["history"]}
    for field, value in (
        ("assertion_id", "damaged"),
        ("assertion_id", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"),
        ("assertion_id", "00000000-0000-0000-0000-000000000000"),
        ("at", "2026-02-30T12:00:00+00:00"),
        ("at", "2026-12-17T12:00:00"),
        ("at", "2026-12-17T13:00:00+01:00"),
    ):
        stockroom_owner.execute(
            "UPDATE pilot.area_journal SET entry=%s WHERE ordinal=1", (Jsonb({**original, field: value}),)
        )
        with pytest.raises(InstanceMismatch, match="Invalid Inventory Area entry"):
            call(stockroom, signing_key)
        with pytest.raises(InstanceMismatch, match="Invalid Inventory Area entry"):
            call(stockroom, signing_key, count(stockroom, "4"))
    stockroom_owner.execute("UPDATE pilot.area_journal SET entry=%s WHERE ordinal=1", (Jsonb(original),))
    assert call(stockroom, signing_key) == before


def test_competing_claims_have_one_winner_and_overdraw_is_replayable(stockroom, signing_key):
    ready = Barrier(2)
    body = transfer(stockroom, quantity="8")

    def submit():
        ready.wait(timeout=10)
        return call(stockroom, signing_key, body)

    with ThreadPoolExecutor(max_workers=1) as pool:
        other = pool.submit(submit)
        results = [submit(), other.result()]
    assert sorted((code, result["status"]) for code, result in results) == [
        (200, "transferred"),
        (409, "stale_revision"),
    ]
    denied_id = str(uuid4())
    denied = transfer(stockroom, "2", quantity="0.000001")
    status, failure = call(stockroom, signing_key, denied, command=denied_id)
    assert (status, failure["status"]) == (409, "insufficient_stock")
    assert failure["entry"]["before"] == failure["entry"]["after"]
    _, view = call(stockroom, signing_key)
    assert view["revision"] == "2"
    assert (view["position"]["stores"], view["position"]["paint"]) == ("0", "10")
    call(stockroom, signing_key, transfer(stockroom, "2", source="AREA2", destination="STORES", quantity="1"))
    assert call(stockroom, signing_key, denied, command=denied_id) == (status, failure)
    assert call(stockroom, signing_key)[1]["entries_checked"] == "4"


def test_lost_acknowledgement_and_simultaneous_approval_cannot_post_twice(stockroom, signing_key):
    identity = str(uuid4())
    call(stockroom, signing_key, count(stockroom, area="AREA2", quantity="0"), command=identity)
    approval = review(stockroom, identity)
    ready = Barrier(2)

    def approve(command):
        ready.wait(timeout=10)
        return call(stockroom, signing_key, approval, command=command, sid=ADMIN)

    commands = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(max_workers=1) as pool:
        other = pool.submit(approve, commands[1])
        results = [approve(commands[0]), other.result()]
    assert sorted((code, result["status"]) for code, result in results) == [(200, "adjusted"), (409, "stale_revision")]
    for command_id, result in zip(commands, results, strict=True):
        assert call(stockroom, signing_key, approval, command=command_id, sid=ADMIN) == result
    _, state = call(stockroom, signing_key)
    assert (state["position"]["paint"], state["revision"], state["entries_checked"]) == ("0", "3", "3")


def test_commit_failure_rolls_back_the_entry_and_both_balances(stockroom, stockroom_owner, signing_key):
    identity = str(uuid4())
    body = transfer(stockroom)
    before = call(stockroom, signing_key)
    stockroom_owner.execute("ALTER TABLE pilot.area_trial ADD CONSTRAINT fail_commit CHECK (last_entry = 0)")
    with pytest.raises(psycopg.errors.CheckViolation):
        call(stockroom, signing_key, body, command=identity)
    assert call(stockroom, signing_key) == before
    stockroom_owner.execute("ALTER TABLE pilot.area_trial DROP CONSTRAINT fail_commit")
    assert call(stockroom, signing_key, body, command=identity)[0] == 200
    assert call(stockroom, signing_key)[1]["entries_checked"] == "1"


def test_ambiguous_commands_require_the_same_enrollment_and_current_grant(stockroom, signing_key, local_postgres):
    command = str(uuid4())
    body = transfer(stockroom)
    call(stockroom, signing_key, body, command=command)
    for field, value in (("actor_sid", ADMIN), ("instance_id", str(uuid4()))):
        altered = {**body, "expected_context": {**body["expected_context"], field: value}}
        with pytest.raises(ContextChanged):
            call(stockroom, signing_key, altered, command=command)
    with pytest.raises(Forbidden):
        call(stockroom, signing_key, transfer(stockroom, sid=ADMIN), sid=ADMIN)
    with pytest.raises(Forbidden):
        call(stockroom, signing_key, sid="S-1-5-21-1-2-3-1004")
    set_synthetic_principal(
        owner_conninfo=local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        database=stockroom,
        sid=OPERATOR,
        expected_revision=1,
        role="Operator",
        enabled=False,
    )
    with pytest.raises(Forbidden):
        call(stockroom, signing_key, body, command=command)
    assert call(stockroom, signing_key, sid=ADMIN)[1]["entries_checked"] == "1"


def test_pages_retain_reasons_and_count_links_within_the_pilot_envelope(stockroom, signing_key):
    reason = "🧰" * 96
    body = count(stockroom)
    body["operation"]["reason"] = reason
    actions = [body] + [
        transfer(stockroom, revision, quantity="0.1", reason=reason) for revision in ("2", "3", "4", "5")
    ]
    entries = [call(stockroom, signing_key, action)[1]["entry"] for action in actions]
    history = []
    path = PATH
    for _ in range(3):
        _, view = call(stockroom, signing_key, path=path)
        assert len(json.dumps(view, separators=(",", ":")).encode()) <= 8192
        assert view["count"]["count_id"] == entries[0]["command_id"]
        history.extend(view["history"])
        path = PATH + "/history/" + (view["next_before"] or "")
    assert view["next_before"] is None and history == entries[::-1]


def test_database_restart_keeps_transfer_count_and_approval_outcomes(restart_scenario, signing_key):
    _, cluster = restart_scenario
    database = create_trial(cluster)
    identity = str(uuid4())
    counted = call(database, signing_key, count(database), command=identity)
    approval = str(uuid4())
    result = call(database, signing_key, review(database, identity), command=approval, sid=ADMIN)
    movement = str(uuid4())
    posted = call(database, signing_key, transfer(database, "3"), command=movement)
    assert posted[1]["status"] == "transferred"
    assert posted[1]["entry"]["after"]["stores"] == "2.374999"
    before = call(database, signing_key)
    cluster.restart()
    assert call(database, signing_key, count(database), command=identity) == counted
    assert call(database, signing_key, review(database, identity), command=approval, sid=ADMIN) == result
    assert call(database, signing_key, transfer(database, "3"), command=movement) == posted
    assert call(database, signing_key) == before


def test_backup_includes_the_entire_enrolled_journal_only_for_the_stockroom_trial(
    stockroom, signing_key, policy_instance
):
    call(stockroom, signing_key, count(stockroom))
    with policy_instance.connect() as existing:
        assert tuple(inventory(existing)) == TABLES
    with stockroom.connect() as enrolled:
        rows = inventory(enrolled)
    assert tuple(rows) == (*TABLES, "area_trial", "area_journal")
    assert rows["area_trial"]["rows"] == rows["area_journal"]["rows"] == 1


def test_area_archive_keeps_the_open_count_but_changes_instance_context(
    local_postgres, stockroom, signing_key, backup_tools, tmp_path
):
    with stockroom.connect() as connection:
        if connection.info.server_version != 170011:
            pytest.skip("Verified pilot archive requires the pinned PostgreSQL 17.11 server and tools")
    identity = str(uuid4())
    call(stockroom, signing_key, count(stockroom), command=identity)
    directory = tmp_path / "areas"
    receipt = export_archive(stockroom, backup_tools, directory)
    verified = verify_archive(directory, receipt["manifestSha256"], stockroom.instance_id, backup_tools)
    restored = restore_archive(
        verified,
        backup_tools,
        owner_conninfo=local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        administrator_sid=ADMIN,
    )
    assert restored.instance_id != stockroom.instance_id
    original = call(stockroom, signing_key)[1]
    restored_view = call(restored, signing_key)[1]
    assert restored_view == {**original, "context": {**original["context"], "instance_id": str(restored.instance_id)}}
    with pytest.raises(ContextChanged):
        call(restored, signing_key, review(stockroom, identity), sid=ADMIN)
    assert call(restored, signing_key, review(restored, identity), sid=ADMIN)[1]["status"] == "adjusted"


def test_http_issues_only_confirmed_area_outcomes_with_fresh_signed_authority(stockroom, signing_key):
    admission = PilotAdmission(signing_key.public_key(), stockroom)
    app = PolicyBackend(PolicyOperations(admission, PolicyService(stockroom)), "127.0.0.1:18446")
    body = json.dumps(transfer(stockroom, quantity="9")).encode()
    request = BoundRequest("POST", PATH, body, "application/json", "pilot-v2", "", str(uuid4()))

    def scope():
        token = signed_request(signing_key, admission, request, changes={"sub": OPERATOR})
        return scope_for(request, token)

    async def exercise():
        original = scope()
        unsigned = {**original, "headers": [(k, v) for k, v in original["headers"] if k != b"authorization"]}
        assert await exchange(app, unsigned, body) == (401, {"error": "unauthorized"})
        status, outcome = await exchange(app, original, body)
        assert status == 409 and outcome["status"] == "insufficient_stock"
        assert outcome["entry"]["before"] == outcome["entry"]["after"]
        assert await exchange(app, original, body) == (401, {"error": "unauthorized"})
        assert await exchange(app, scope(), body) == (status, outcome)

    try:
        asyncio.run(exercise())
    finally:
        app.close()

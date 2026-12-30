"""Signed service and real PostgreSQL coverage for the serial integration run only."""

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest

from book_builder.service.api_contract import ContextChanged
from book_builder.service.schedule_schema import verify_schedule_extension
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401


@pytest.fixture
def planning(users, operations):  # noqa: F811
    send = users[0]

    def request(path, sid=ADMIN.sid, *, key=None, **body):
        return send(
            "/schedule/" + path,
            sid,
            body={"expected_context": context(operations, sid=sid)} | body,
            command_id=(key or str(uuid4())) if path == "command" else "",
        )

    with pytest.raises(Forbidden):
        request("sources")
    assert configure(send, operations, system="planning")[0] == 200
    return request


def save(request, draft, sid=ADMIN.sid, expected_revision="0", scenario_id=None, name="Fixture"):
    page = request("sources", sid)[1]
    status, preview = request(
        "preview", sid, generation_id=page["generation_id"], policy_revision=page["policy_revision"], draft=draft
    )
    assert status == 200
    return {
        "action": "save",
        "scenario_id": scenario_id,
        "expected_revision": expected_revision,
        "name": name,
        "reason": "Check calendar and material",
        "draft": draft,
        "preview_id": preview["run"]["preview_id"],
    }


def decision(result, action):
    return {
        "scenario_id": result["scenario_id"],
        "expected_revision": result["revision"],
        "action": action,
        "reason": "Supervisor checked this exact run",
    }


def verified(operations, page, tmp_path):  # noqa: F811
    check = tmp_path / "planning-check.json"
    check.write_text(
        json.dumps(
            {
                "schema": "companion-source-check-status-1",
                "instanceId": str(operations.admission.instance_id),
                "sourceInstanceId": str(operations.source_instance),
                "failedAtUtc": None,
                "lastSuccess": {
                    "generationId": page["generation_id"],
                    "cursor": "1",
                    "outcome": "unchanged",
                    "checkedAtUtc": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                },
            }
        ),
        encoding="utf-8",
    )
    operations.source_check_file = check


def test_unverified_drafts_reopen_audit_replay_edit_and_reject_lost_authority(planning, users, operations, policies):  # noqa: F811
    send = users[0]
    with operations.users.store.transaction() as connection:
        verify_schedule_extension(connection)
    with pytest.raises(ContextChanged):
        planning("sources", expected_context=context(operations, sid=OPERATOR.sid))
    before = send("/inventory/detail", body={"part_number": "COMP"})[1]["result"]
    draft = {"demand_ids": ["demand:SO1:UTLN-TEST:1"]}
    body = save(planning, draft, OPERATOR.sid)
    key = str(uuid4())
    first = planning("command", OPERATOR.sid, key=key, **body)
    assert first[0] == 200 and first[1]["revision"] == "1"
    assert first == planning("command", OPERATOR.sid, key=key, **body)
    assert planning("command", OPERATOR.sid, key=key, **(body | {"name": "Mutated"}))[1]["error"] == "changed_command"
    saved = first[1]
    with pytest.raises(Forbidden):
        planning("command", OPERATOR.sid, **decision(saved, "review"))
    assert planning("command", **decision(saved, "review"))[1]["error"] == "schedule_unverified"
    assert planning("command", **decision(saved, "firm"))[1]["error"] == "schedule_transition"
    edit = save(
        planning,
        draft | {"rules": [{"part_number": "COMP", "days": 3}]},
        expected_revision="1",
        scenario_id=saved["scenario_id"],
    )
    with ThreadPoolExecutor(2) as pool:
        attempts = [pool.submit(planning, "command", **(edit | {"name": name})) for name in ("One", "Two")]
    assert sorted(a.result()[0] for a in attempts) == [200, 409]
    assert first == planning("command", OPERATOR.sid, key=key, **body)
    policies[3].execute(
        "UPDATE companion_service.principals SET account_name=%s WHERE sid=%s", (r"OFFICE\Alex", OPERATOR.sid)
    )
    record = planning("open", scenario_id=saved["scenario_id"])[1]
    assert record["history"][1]["actor_name"] == "Alex"
    assert [e["revision"] for e in record["history"]] == ["2", "1"]
    assert record["entry"]["actor_sid"] == ADMIN.sid
    assert record["run"]["projection"]["lines"][1]["lead_days"] == 3
    old = planning("open", scenario_id=saved["scenario_id"], revision="1")[1]
    assert old["run"]["projection"]["lines"][1]["lead_days"] == 12
    assert old["entry"]["actor_sid"] == OPERATOR.sid and old["latest_revision"] == "2"
    assert old["entry"]["actor_name"] == "Alex"
    assert len(planning("list")[1]["entries"]) == 1
    # Retained evidence from an administrator cannot confer a purchasing grant.
    policies[3].execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    operator_record = planning("open", OPERATOR.sid, scenario_id=saved["scenario_id"])[1]
    assert not operator_record["run"]["inputs"]["purchasing"]
    assert before == send("/inventory/detail", body={"part_number": "COMP"})[1]["result"]
    assert configure(send, operations, system="planning", expected_revision="1", mode="off", members=[])[0] == 200
    with pytest.raises(Forbidden):
        planning("open", scenario_id=saved["scenario_id"])
    with pytest.raises(Forbidden):
        planning("command", OPERATOR.sid, key=key, **body)


def test_make_suggestions_disappear_with_dispatch_supervision_or_purchasing(
    planning,
    users,  # noqa: F811
    operations,  # noqa: F811
    policies,  # noqa: F811
    monkeypatch,
):
    send = users[0]
    assert configure(send, operations, system="lead-times", expected_revision="1")[0] == 200
    assert configure(send, operations, system="dispatch", expected_revision="2", supervisors=[OPERATOR.sid])[0] == 200
    owner = policies[3]
    owner.execute("UPDATE companion_service.principals SET purchasing=true WHERE sid=%s", (OPERATOR.sid,))
    monkeypatch.setitem(
        sys.modules, "book_builder.service.dispatch_links", SimpleNamespace(released_jobs_for_system=lambda _: [])
    )
    monkeypatch.setitem(
        sys.modules,
        "book_builder.service.observed_lead_links",
        SimpleNamespace(
            approved_leads_for_system=lambda _: [dict(part_number="COMP", kind="make", days=2, supplier_id=None)]
        ),
    )
    draft = {"demand_ids": ["demand:SO1:UTLN-TEST:1"]}
    body = save(planning, draft, OPERATOR.sid)
    key = str(uuid4())
    saved = planning("command", OPERATOR.sid, key=key, **body)[1]
    ref = saved["scenario_id"]
    line = planning("open", OPERATOR.sid, scenario_id=ref)[1]["run"]["projection"]["lines"][1]
    assert line["lead_days"] == 12 and line["approved"][0]["days"] == 2

    def assert_hidden():
        assert not planning("list", OPERATOR.sid)[1]["entries"]
        with pytest.raises(Forbidden):
            planning("open", OPERATOR.sid, scenario_id=ref)
        with pytest.raises(Forbidden):
            planning("command", OPERATOR.sid, key=key, **body)

    assert configure(send, operations, system="dispatch", expected_revision="3")[0] == 200
    assert_hidden()
    assert planning("sources", OPERATOR.sid)[1]["inputs"]["leads_state"] == "buy_only"
    assert configure(send, operations, system="dispatch", expected_revision="4", supervisors=[OPERATOR.sid])[0] == 200
    assert planning("open", OPERATOR.sid, scenario_id=ref)[0] == 200
    owner.execute("UPDATE companion_service.principals SET purchasing=false WHERE sid=%s", (OPERATOR.sid,))
    assert_hidden()
    assert planning("sources", OPERATOR.sid)[1]["inputs"]["leads_state"] == "unavailable_for_employee"


def test_private_sales_binding_is_rechecked_before_review_and_firm_and_released_by_withdrawal(
    planning,
    users,  # noqa: F811
    operations,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    send = users[0]
    assert configure(send, operations, system="sales", expected_revision="1")[0] == 200
    current = dict(
        line_id="R1",
        order_number="PILOT",
        part_number="COMP",
        quantity="1",
        unit="EA",
        required_on=(date.today() + timedelta(days=90)).isoformat(),
    )
    monkeypatch.setitem(
        sys.modules, "book_builder.service.sales_links", SimpleNamespace(sales_demand_for_system=lambda _: [current])
    )
    verified(operations, planning("sources")[1], tmp_path)
    draft = {
        "demand_ids": ["sales:R1"],
        "calendars": [{"name": "Shop", "owner": "Floor", "capacity": 1}],
        "rules": [{"part_number": "COMP", "center": "Shop"}],
    }
    body = save(planning, draft)
    assert planning("command", **(body | {"preview_id": "f" * 64}))[1]["error"] == "schedule_inputs_changed"
    saved = planning("command", **body)[1]
    current["quantity"] = "3"
    assert planning("command", **decision(saved, "review"))[1]["error"] == "schedule_inputs_changed"
    assert planning("open", scenario_id=saved["scenario_id"])[1]["stale"]
    current["quantity"] = "1"
    reviewed = planning("command", **decision(saved, "review"))[1]
    key = str(uuid4())
    first = planning("command", key=key, **decision(reviewed, "firm"))
    assert first[0] == 200 and first[1]["action"] == "firm"
    assert first == planning("command", key=key, **decision(reviewed, "firm"))
    with operations.users.store.transaction() as connection:
        booking = connection.execute(
            "SELECT booking FROM companion_service.schedule_current WHERE action='firm'"
        ).fetchone()["booking"]
    assert (booking["kind"], booking["part_number"], booking["demand_id"]) == ("sales", "COMP", "sales:R1")
    assert len(booking["centers"]["shop"]["days"]) == 12
    duplicate = planning("command", **save(planning, draft, name="Second"))[1]
    reviewed_duplicate = planning("command", **decision(duplicate, "review"))[1]
    assert planning("command", **decision(reviewed_duplicate, "firm"))[1]["error"] == "schedule_already_firm"
    assert configure(send, operations, system="sales", expected_revision="2", mode="off", members=[])[0] == 200
    supervisor = planning("list")[1]
    assert supervisor["entries"] == []
    assert supervisor["restricted"] == [{"scenario_id": saved["scenario_id"], "revision": "3"}]
    employee = planning("list", OPERATOR.sid)[1]
    assert not employee["entries"] and not employee["restricted"]
    with pytest.raises(Forbidden):
        planning("open", scenario_id=saved["scenario_id"])
    with pytest.raises(Forbidden):
        planning("command", key=key, **decision(reviewed, "firm"))
    withdraw = decision(first[1], "withdraw")
    with pytest.raises(Forbidden):
        planning("command", OPERATOR.sid, **withdraw)
    assert planning("command", **decision(reviewed, "withdraw"))[1]["error"] == "stale_schedule"
    release_key = str(uuid4())
    receipt = planning("command", key=release_key, **withdraw)
    assert receipt[0] == 200 and receipt[1]["action"] == "withdraw"
    assert receipt == planning("command", key=release_key, **withdraw)
    assert planning("command", **withdraw)[1]["error"] == "stale_schedule"
    assert not planning("list")[1]["restricted"]
    with pytest.raises(Forbidden):
        planning("open", scenario_id=saved["scenario_id"])
    with operations.users.store.transaction() as connection:
        assert not connection.execute(
            "SELECT booking FROM companion_service.schedule_current WHERE action='firm'"
        ).fetchone()
    assert configure(send, operations, system="sales", expected_revision="3")[0] == 200
    restored = planning("open", scenario_id=saved["scenario_id"])[1]
    assert [row["action"] for row in restored["history"]] == ["withdraw", "firm", "review", "save"]
    assert restored["entry"]["reason"] == withdraw["reason"] and restored["entry"]["name"] == "Fixture"
    assert planning("command", **decision(reviewed_duplicate, "firm"))[1]["error"] == "schedule_inputs_changed"

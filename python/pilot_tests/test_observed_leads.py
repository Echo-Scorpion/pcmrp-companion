"""Signed routes on disposable PostgreSQL. Only the simulated practice writer receives intents."""

import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.observed_lead_links import approved_leads_for_system
from book_builder.service.observed_lead_schema import verify_observed_leads
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_purchase_blankets import _release, _result, agreement  # noqa: F401
from pilot_tests.test_purchase_fulfillment import delivery  # noqa: F401
from pilot_tests.test_purchase_orders import _at, orders, selection  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, counts, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401
from pilot_tests.test_supplier_quotes import buyer  # noqa: F401


@pytest.fixture
def leads(users, operations):  # noqa: F811
    send, _, _ = users

    def request(path="query", *, sid=OPERATOR.sid, key=None, **values):
        body = {"expected_context": context(operations, sid=sid)}
        if path == "query":
            body["kind"] = "buy"
        return send(
            f"/lead-times/{path}",
            sid,
            body=body | values,
            command_id=(key or str(uuid4())) if path == "review" else "",
        )

    return request


def review(group):
    return {
        "reason": "Reviewed the production sample and dates",
        "expected_revision": (group["latest"] or {}).get("revision", "0"),
        "expected_evidence": group["evidence"],
        "basis": group["basis"],
        "action": "publish",
    }


def approved(service):
    with service.users.store.transaction() as connection:
        verify_observed_leads(connection)
        return approved_leads_for_system(connection)


def test_release_to_inspection_is_one_sample_and_supervisor_decisions_never_edit_live_policy(
    users,  # noqa: F811
    operations,  # noqa: F811
    orders,  # noqa: F811
    selection,  # noqa: F811
    agreement,  # noqa: F811
    leads,
    policies,  # noqa: F811
):
    send, _, _ = users
    assert configure(send, operations, system="lead-times")[0] == 200
    assert leads()[1]["groups"] == []  # agreement header alone
    before = counts(policies[3])
    current = _result(orders("save", _release(agreement, selection, 2)))

    def change(action, **fields):
        nonlocal current
        current = _result(orders("command", _at(current, action=action, **fields)))

    change("submit")
    assert leads()[1]["groups"] == []
    change("approve_issue")
    today = date.today().isoformat()
    change("acknowledge", confirmation=dict(reference="S-1", acknowledged_on=today, promised_date=today))
    goods = dict(
        line_id=current["document"]["lines"][0]["line_id"],
        stock_quantity="6",
        received_date=today,
        packing_slip="S1",
    )
    change("receive_po", receipt=goods)
    hold = goods | dict(packing_slip="S2", area="Hold")
    change("receive_po", receipt=hold)
    (held,) = leads()[1]["groups"]
    assert held["estimate"]["excluded"] == 1 and held["estimate"]["samples"] == 0
    assert leads("review", sid=ADMIN.sid, **review(held)) == (409, {"error": "no_lead_sample"})
    change(
        "accept_receipt", receipt=hold | dict(area="Stores", receiver_number=current["receipts"][-1]["receiver_number"])
    )
    (group,) = leads(search="007 Supply")[1]["groups"]
    assert group["basis"]["part_number"] == "007" and group["estimate"]["samples"] == 1
    assert group["estimate"]["days"] == 0 and group["estimate"]["on_time"] == 1
    (line,) = leads(basis=group["basis"])[1]["observations"]
    assert line["source"] == "release" and line["agreement_id"] == agreement["order_id"]
    assert line["first_available"] == line["full_usable"] == line["start"] == today
    assert (line["quantity"], line["usable"], line["purchase_quantity"]) == ("12", "12", "2")
    assert line["weight"] == 1 and line["on_time"] is True
    assert leads("review", sid=ADMIN.sid, **review(held)) == (409, {"error": "stale_lead"})
    with pytest.raises(Forbidden):
        leads("review", **review(group))
    with pytest.raises(Rejected):
        leads("review", sid=ADMIN.sid, **review(group), days=500)
    assert approved(operations) == []

    key = str(uuid4())
    publication = review(group)
    saved = leads("review", sid=ADMIN.sid, key=key, **publication)
    assert saved[0] == 200 and saved[1]["decision"]["days"] == 0
    assert saved == leads("review", sid=ADMIN.sid, key=key, **publication)
    assert leads("review", sid=ADMIN.sid, key=key, **(publication | {"reason": "Changed"})) == (
        409,
        {"error": "changed_command"},
    )
    assert approved(operations) == [dict(part_number="007", kind="buy", supplier_id="V1", days=0)]
    assert configure(send, operations, system="lead-times", expected_revision="1", mode="off", members=[])[0] == 200
    assert approved(operations) == []
    with pytest.raises(Forbidden):
        leads("review", sid=ADMIN.sid, key=key, **publication)
    assert configure(send, operations, system="lead-times", expected_revision="2")[0] == 200
    reopened = leads(basis=group["basis"])[1]
    assert reopened["reviews"] == [saved[1]["decision"]]
    withdrawal = review(reopened["groups"][0]) | dict(action="withdraw")
    assert leads("review", sid=ADMIN.sid, **withdrawal)[1]["decision"]["revision"] == "2"
    assert saved == leads("review", sid=ADMIN.sid, key=key, **publication)
    assert approved(operations) == []
    assert counts(policies[3]) == before
    with (
        pytest.raises(psycopg.errors.InsufficientPrivilege),
        operations.users.store.transaction(write=True) as connection,
    ):
        connection.execute("DELETE FROM companion_service.observed_lead_reviews")


def test_every_source_is_checked_before_and_after_history_and_on_scope_changes(
    users,  # noqa: F811
    operations,  # noqa: F811
    leads,
    monkeypatch,
):
    send, save, _ = users
    assert save(purchasing=False)[0] == 200
    with pytest.raises(Forbidden):
        leads(sid=ADMIN.sid)
    assert configure(send, operations, system="lead-times", members=[OTHER, OPERATOR.sid])[0] == 200
    for name in ("query", "history"):
        with pytest.raises(Forbidden):
            leads(name, sid=OTHER)
    with pytest.raises(ContextChanged):
        leads(expected_context=context(operations, sid=ADMIN.sid))
    with pytest.raises(Rejected):
        leads(limit=101)
    assert save(expected=OTHER, revision="1", purchasing=True)[0] == 200
    result = leads("history", sid=OTHER)[1]
    assert result["captured"] and any(line["po_number"] == "000001" for line in result["lines"])
    assert all("cost" not in line and "terms" not in line for line in result["lines"])
    report = operations.inventory.buyer_report

    def revoke(*args):
        page = report(*args)
        assert save(expected=OTHER, revision="2", purchasing=False)[0] == 200
        return page

    monkeypatch.setattr(operations.inventory, "buyer_report", revoke)
    with pytest.raises(Forbidden):
        leads("history", sid=OTHER)
    assert configure(send, operations, system="lead-times", expected_revision="1", mode="off", members=[])[0] == 200
    with pytest.raises(Forbidden):
        leads()


def test_dispatch_and_review_are_separate_grants_and_two_reviewers_have_one_winner(
    users,  # noqa: F811
    operations,  # noqa: F811
    leads,
    monkeypatch,
):
    send, _, _ = users
    jobs = []
    calls = []

    def released(connection):
        calls.append(connection)
        return jobs

    monkeypatch.setitem(
        sys.modules, "book_builder.service.dispatch_links", SimpleNamespace(released_jobs_for_system=released)
    )
    assert configure(send, operations, system="lead-times", supervisors=[OPERATOR.sid])[0] == 200
    with pytest.raises(Forbidden):
        leads(kind="make")
    assert configure(send, operations, system="dispatch", expected_revision="1")[0] == 200
    with pytest.raises(Forbidden):
        leads(kind="make")
    assert not calls
    assert configure(send, operations, system="dispatch", expected_revision="2", supervisors=[OPERATOR.sid])[0] == 200
    assert leads(kind="make")[1]["groups"] == []
    now = (datetime.now(UTC) - timedelta(days=1)).replace(hour=12)
    jobs.append(
        dict(
            job_id="A",
            part_number="COMP",
            revision="B",
            quantity="15",
            unit="EA",
            required_on=now.date().isoformat(),
            released_at=(now - timedelta(days=2)).isoformat(),
            completed_at=None,
        )
    )
    (pending,) = leads(kind="make")[1]["groups"]
    assert pending["estimate"]["samples"] == 0
    jobs[0]["completed_at"] = now.isoformat()
    jobs[0].update(elapsed_seconds=172800, active_seconds=3600, labor_seconds=7200)
    assert leads("review", **review(pending)) == (409, {"error": "stale_lead"})
    (group,) = leads(kind="make")[1]["groups"]
    assert group["estimate"]["days"] == 2
    (row,) = leads(kind="make", basis=group["basis"])[1]["observations"]
    assert (row["elapsed_hours"], row["active_hours"], row["labor_hours"]) == (48, 1, 2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(leads, "review", sid=sid, **review(group)) for sid in (ADMIN.sid, OPERATOR.sid)]
        assert sorted(f.result()[0] for f in futures) == [200, 409]
    assert approved(operations) == [dict(part_number="COMP", supplier_id=None, kind="make", days=2)]
    assert configure(send, operations, system="dispatch", expected_revision="3", mode="off", members=[])[0] == 200
    assert approved(operations) == []
    with pytest.raises(Forbidden):
        leads(kind="make")
    with pytest.raises(Forbidden):
        leads("review", **review(group))
    assert leads(kind="buy")[1]["groups"] == []

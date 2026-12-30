"""Signed service and append-only PostgreSQL integration. Only runs with the owned pilot cluster."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.sales_links import SalesRefresh, sales_demand_for_system
from book_builder.service.sales_schema import verify_sales_extension
from book_builder.service.source_publication import PublicationConflict
from book_builder.service.store import Forbidden
from book_builder.service.systems import require_system
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_sales_domain import document, item, portion, sales_data
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import generation, store  # noqa: F401
from tests.test_source_generation import prepare


def projected(operations):  # noqa: F811
    with operations.users.store.transaction() as connection:
        operations.users.store.state(connection)
        require_system(connection, ADMIN, "planning")
        return sales_demand_for_system(connection)


def change(operations, send, action, previous=None, *, sid=ADMIN.sid, key=None, **more):  # noqa: F811
    body = {
        "expected_context": context(operations, sid=sid),
        "action": action,
        "expected_generation": operations.inventory.policy.read(ADMIN).generation_id,
        "order_id": previous["order_id"] if previous else None,
        "expected_revision": previous["revision"] if previous else None,
        "reason": "Requested by customer",
    } | more
    return send("/sales/change", sid, command_id=key or str(uuid4()), body=body)


def detail(send, receipt, **options):
    code, result = send("/sales/detail", body={"order_id": receipt["order_id"]} | options)
    assert code == 200
    return result


def test_sales_is_opt_in_revocable_and_append_only(users, operations):  # noqa: F811
    send, save, _ = users
    assert save()[0] == 200
    with pytest.raises(Forbidden):
        send("/sales/list")
    with pytest.raises(Forbidden):
        change(operations, send, "save", document=document())
    assert send("/sales-orders/search", OPERATOR.sid)[1]["result"]["items"][0]["sales_order"] == "SO1"
    assert configure(send, operations, system="sales")[0] == 200
    with pytest.raises(Forbidden):
        send("/sales/source", OTHER)
    key = str(uuid4())
    actor = {"sid": OPERATOR.sid, "key": key}
    result = change(operations, send, "save", document=document(), **actor)
    assert result[0] == 200
    assert result == change(operations, send, "save", document=document(), **actor)
    assert change(operations, send, "save", document=document(customer="Different"), **actor)[1] == {
        "error": "changed_command",
    }
    assert send("/sales/list")[1]["total"] == 1
    with pytest.raises(Forbidden):
        change(operations, send, "confirm", result[1], sid=OPERATOR.sid)
    with pytest.raises(ContextChanged):
        change(operations, send, "confirm", result[1], expected_context=context(operations, sid=OPERATOR.sid))
    with pytest.raises(Rejected):
        change(operations, send, "save", document=document(), actor_sid=OPERATOR.sid)
    with operations.users.store.transaction() as connection:
        verify_sales_extension(connection)
    with (
        pytest.raises(psycopg.errors.InsufficientPrivilege),
        operations.users.store.transaction(write=True) as connection,
    ):
        connection.execute("DELETE FROM companion_service.sales_revisions WHERE false")
    assert configure(send, operations, system="sales", expected_revision="1", mode="off", members=[])[0] == 200
    with pytest.raises(Forbidden):
        change(operations, send, "save", document=document(), **actor)
    assert send("/sales-orders/search")[0] == 200
    assert configure(send, operations, system="sales", expected_revision="2", supervisors=[OPERATOR.sid])[0] == 200
    issued = change(operations, send, "confirm", result[1], sid=OPERATOR.sid)
    assert issued[1]["status"] == "open"
    assert detail(send, issued[1])["history"][0]["actor_sid"] == OPERATOR.sid
    assert configure(send, operations, system="sales", expected_revision="3")[0] == 200
    with pytest.raises(Forbidden):
        change(operations, send, "hold", issued[1], sid=OPERATOR.sid)


@pytest.fixture
def sales(users, operations, monkeypatch):  # noqa: F811
    send, save, _ = users
    monkeypatch.setattr("book_builder.service.sales.planning_as_of_date", lambda: "2026-12-24")
    save()
    assert configure(send, operations, system="sales", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])[0] == 200
    assert configure(send, operations, expected_revision="1", system="planning")[0] == 200

    def apply(*args, **options):
        return change(operations, send, *args, **options)

    return send, apply


def test_edit_race_lost_receipt_reopen_amend_hold_fulfill_and_cancel(sales, operations, policies):  # noqa: F811
    send, apply = sales
    before = send("/inventory/detail", body={"part_number": "COMP"})[1]["result"]
    _, draft = apply("save", sid=OPERATOR.sid, document=document())
    original = detail(send, draft)["document"]

    def attempt(sid):
        return apply("save", draft, sid=sid, document=original | {"ship_to": sid})

    with ThreadPoolExecutor(2) as workers:
        attempts = list(workers.map(attempt, (OPERATOR.sid, OTHER)))
    assert sorted(code for code, _ in attempts) == [200, 409]
    assert next(value for code, value in attempts if code == 409) == {"error": "sales_stale"}
    current = next(value for code, value in attempts if code == 200)
    assert not projected(operations)
    _, opened = apply("confirm", current, sid=OTHER)
    assert opened["status"] == "open"
    line = projected(operations)[0]
    assert line["quantity"] == "10" and line["part_number"] == "COMP"
    _, duplicate = apply("save", document=document(customer_po="po-100"))
    assert apply("confirm", duplicate)[1] == {"error": "sales_duplicate"}
    key = str(uuid4())
    amount = {"line_id": line["line_id"], "quantity": "3", "fulfilled_on": "2026-12-23"}
    delivered = apply("fulfill", opened, key=key, fulfillment=amount)
    assert delivered[0] == 200
    assert projected(operations) == (line | {"quantity": "7"},)
    doc = detail(send, delivered[1])["document"]
    doc["lines"][0].update(quantity="2")
    assert apply("amend", delivered[1], document=doc)[1] == {"error": "sales_fulfilled"}
    doc["lines"][0].update(quantity="10", promised_on="2027-01-03", required_on="2027-01-01")
    _, amended = apply("amend", delivered[1], document=doc, sid=OTHER)
    assert projected(operations) == (line | {"quantity": "7", "required_on": "2027-01-01"},)
    assert apply("fulfill", opened, key=key, fulfillment=amount) == delivered
    _, held = apply("hold", amended)
    assert not projected(operations)
    assert send("/sales/report", body={"mode": "open"})[1]["total"] == 0
    assert send("/sales/report", body={"mode": "remaining"})[1]["items"][0]["balance"]["remaining"] == "7"
    _, resumed = apply("resume", held)
    assert projected(operations)[0]["quantity"] == "7"
    assert send("/sales/report", body={"mode": "monthly"})[1]["groups"][0]["group"] == "2027-01"
    _, cancelled = apply("cancel", resumed)
    assert not projected(operations)
    latest = detail(send, cancelled)
    assert latest["balances"][line["line_id"]]["fulfilled"] == "3"
    assert [event["action"] for event in latest["history"]] == [
        "cancel",
        "resume",
        "hold",
        "amend",
        "fulfill",
        "confirm",
        "save",
        "save",
    ]
    assert detail(send, cancelled, revision="1")["document"] == original
    assert policies[3].execute("SELECT count(*) FROM companion_service.sales_revisions").fetchone() == (9,)
    assert send("/inventory/detail", body={"part_number": "COMP"})[1]["result"] == before
    # The cancelled revision supersedes earlier indexed PO keys.
    assert apply("confirm", duplicate)[0] == 200
    assert len(projected(operations)) == 1


def test_new_draft_from_source_or_companion_and_concurrent_duplicate_rejection(sales, operations):  # noqa: F811
    send, apply = sales
    source = send("/sales/source")[1]
    line = source["items"][0]
    assert line["order_number"] == "SO1"
    assert send("/sales/parts", body={"query": "COMP"})[1]["items"][0]["unit"] == "EA"
    template = {"source": "pcmrp", "order_number": "SO1", "revision": None, "selected": [line["source_line_id"]]}
    assert apply("duplicate", template=template, expected_generation="0" * 64)[0] == 409
    _, copied = apply("duplicate", template=template, sid=OPERATOR.sid)
    copy = detail(send, copied)
    assert copy["order"]["status"] == "draft" and copy["totals"] is None
    assert copy["origin"]["generation_id"] == source["generation_id"]
    assert apply("confirm", copied)[1]["error"] == "sales_incomplete"
    _, one = apply("save", document=document())
    _, two = apply("save", document=document())
    with ThreadPoolExecutor(2) as workers:
        results = list(workers.map(lambda draft: apply("confirm", draft), (one, two)))
    assert sorted(code for code, _ in results) == [200, 409]
    assert next(value for code, value in results if code == 409)["error"] == "sales_duplicate"
    assert len(projected(operations)) == 1
    winner = next(value for code, value in results if code == 200)
    number = detail(send, winner)["order"]["order_number"]
    _, fresh = apply(
        "duplicate", template={"source": "companion", "order_number": number, "revision": winner["revision"]}
    )
    assert detail(send, fresh)["document"]["customer_po"] == ""
    assert len(projected(operations)) == 1


def test_refresh_respects_actual_aerial_gate_and_removes_new_native_overlap(sales, operations, policies):  # noqa: F811
    send, apply = sales
    _, sources, root, _ = policies

    def refresh(**kwargs):
        sealed = prepare(root / uuid4().hex, sales_data(root.parent / uuid4().hex, **kwargs), capture=uuid4().hex)
        sources.publish(sealed, expected_generation=sources.current().generation.generation_id)
        return sealed.generation_id

    first = refresh()
    _, draft = apply("save", document=document(lines=[item(part_number="UTLN123", quantity="1")]))
    key = str(uuid4())
    opened = apply("confirm", draft, key=key, expected_generation=first)
    assert opened[1]["status"] == "open"
    assert not projected(operations)
    assert send("/sales/report", body={"mode": "open"})[1]["items"][0]["balance"]["blocked"] == "aerial_backlog"
    refresh(kind="A")
    assert apply("confirm", draft, key=key, expected_generation=first) == opened
    assert projected(operations)[0]["part_number"] == "UTLN123"
    refresh(kind="A", po="PO-100")
    assert not projected(operations)
    assert send("/sales/report", body={"mode": "open"})[1]["items"][0]["balance"]["blocked"] == "native_order"


def test_blanket_release_history_and_disabled_system_do_not_create_live_demand(sales, operations):  # noqa: F811
    send, apply = sales
    _, draft = apply(
        "save",
        document=document(
            lines=[
                item(
                    quantity="50",
                    blanket=True,
                    releases=[portion("10"), portion("15")],
                )
            ]
        ),
    )
    _, confirmed = apply("confirm", draft)
    projected_lines = projected(operations)
    assert [row["quantity"] for row in projected_lines] == ["10", "15"]
    assert len({row["line_id"] for row in projected_lines}) == 2
    record = detail(send, confirmed)
    cap = record["balances"][record["document"]["lines"][0]["line_id"]]
    assert cap["unreleased"] == "25" and cap["firm"] == "25"
    assert configure(send, operations, expected_revision="2", system="sales", mode="off", members=[])[0] == 200
    assert projected(operations) == ()


def test_completed_part_disappears_while_another_release_is_still_due(sales, operations, policies):  # noqa: F811
    send, apply = sales
    _, sources, root, _ = policies
    first = prepare(root / uuid4().hex, sales_data(root.parent / uuid4().hex, kind="A"), capture=uuid4().hex)
    sources.publish(first, expected_generation=sources.current().generation.generation_id)
    _, draft = apply(
        "save",
        document=document(
            lines=[
                item(part_number="UTLN123", quantity="1"),
                item(blanket=True, releases=[portion()]),
            ]
        ),
    )
    _, opened = apply("confirm", draft)
    aerial, release = projected(operations)
    _, partial = apply(
        "fulfill",
        opened,
        fulfillment={
            "line_id": aerial["line_id"],
            "quantity": "1",
            "fulfilled_on": "2026-12-22",
        },
    )
    # A fresh verified source no longer contains the already delivered aerial.
    sources.publish(generation(root, stock=8), expected_generation=first.generation_id)
    assert projected(operations) == (release,)
    delivery = {"line_id": release["line_id"], "quantity": "3", "fulfilled_on": "2026-12-23"}
    assert apply("fulfill", partial, fulfillment=delivery, expected_generation=first.generation_id) == (
        409,
        {"error": "sales_source_changed"},
    )
    _, held = apply("hold", partial)
    _, resumed = apply("resume", held)
    assert apply("fulfill", partial, fulfillment=delivery) == (409, {"error": "sales_stale"})
    _, delivered = apply("fulfill", resumed, fulfillment=delivery)
    assert projected(operations) == (release | {"quantity": "7"},)
    doc = detail(send, delivered)["document"]
    doc["lines"][1]["releases"][0]["required_on"] = "2027-01-04"
    _, amended = apply("amend", delivered, document=doc)
    assert projected(operations) == (release | {"quantity": "7", "required_on": "2027-01-04"},)
    doc["lines"][0]["quantity"] = "2"
    assert apply("amend", amended, document=doc) == (409, {"error": "sales_part"})
    _, result = apply("fulfill", amended, fulfillment=delivery | {"quantity": "7"})
    assert result["status"] == "fulfilled" and projected(operations) == ()


def test_cancel_keeps_the_delivered_serial_only(sales, operations):  # noqa: F811
    send, apply = sales
    _, draft = apply("save", document=document(lines=[item(quantity="1", serial="SN-A"), item(serial="SN-B")]))
    _, opened = apply("confirm", draft)
    first = projected(operations)[0]
    _, filled = apply(
        "fulfill",
        opened,
        fulfillment={
            "line_id": first["line_id"],
            "quantity": "1",
            "fulfilled_on": "2026-12-22",
        },
    )
    _, cancelled = apply("cancel", filled)
    assert detail(send, cancelled)["balances"][first["line_id"]]["fulfilled"] == "1"
    _, reused = apply("save", document=document(customer_po="PO-102", lines=[item(serial="sn-a")]))
    assert apply("confirm", reused) == (409, {"error": "sales_duplicate"})
    _, available = apply("save", document=document(lines=[item(serial="sn-b")]))
    assert apply("confirm", available)[0] == 200
    assert len(projected(operations)) == 1


def test_sales_reenabled_during_publication_needs_retry(sales, operations, policies, monkeypatch):  # noqa: F811
    send, apply = sales
    _, sources, root, _ = policies
    _, draft = apply("save", document=document())
    assert apply("confirm", draft)[0] == 200
    before = projected(operations)
    previous = sources.current()
    assert configure(send, operations, expected_revision="2", system="sales", mode="off", members=[])[0] == 200
    candidate = generation(root, stock=6)
    capture = SalesRefresh.capture

    def enable_after_capture(refresh, reader):
        capture(refresh, reader)
        assert refresh.catalog is None
        assert configure(send, operations, expected_revision="3", system="sales")[0] == 200

    with monkeypatch.context() as patch:
        patch.setattr(SalesRefresh, "capture", enable_after_capture)
        with pytest.raises(PublicationConflict, match="Sales"):
            sources.publish(candidate, expected_generation=previous.generation.generation_id)
    assert sources.current() == previous and projected(operations) == before
    published = sources.publish(candidate, expected_generation=previous.generation.generation_id)
    assert published.generation == candidate and projected(operations) == before


def test_report_page_refuses_a_new_earlier_order_until_refresh(sales):
    send, apply = sales
    _, draft = apply("save", document=document(lines=[item(), item()]))
    assert apply("confirm", draft)[0] == 200
    query = {"mode": "open", "limit": 1}
    _, first = send("/sales/report", body=query)
    second = query | {"offset": 1, "basis": first["basis"]}
    assert send("/sales/report", body=second)[0] == 200
    _, new = apply("save", document=document(customer_po="PO-103", lines=[item(required_on="2026-12-02")]))
    assert apply("confirm", new)[0] == 200
    assert send("/sales/report", body=second) == (409, {"error": "sales_report_changed"})
    _, refreshed = send("/sales/report", body=query)
    assert refreshed["items"][0]["order_id"] == new["order_id"]
    assert send("/sales/report", body=second | {"basis": refreshed["basis"]})[1]["items"] == first["items"]

"""Pure sales decisions and a tiny detached pc/MRP source. No database server or supplied data."""

import json
from contextlib import nullcontext
from datetime import date
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from book_builder.service.sales_copy import duplicate_companion, duplicate_native
from book_builder.service.sales_domain import balances, money, new_draft, sum_money, transition
from book_builder.service.sales_links import SalesRefresh, projected_lines, sales_demand_for_system
from book_builder.service.sales_reports import sales_report
from book_builder.service.sales_repository import _reference_keys, _validate_projection
from book_builder.service.sales_source import SalesCatalog, order_keys
from book_builder.service.sales_values import (
    SalesChange,
    SalesConflict,
    SalesCopy,
    SalesDocument,
    SalesReportQuery,
    SalesSourceQuery,
)
from book_builder.service.store import StoreConflict
from tests.test_source_generation import make_plan, prepare, source_files, write_table

TODAY = date(2026, 12, 24)
CONTEXT = {"instance_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "actor_sid": "S-1-5-21-1-2-3-1001"}
GENERATION = "b" * 64
ENVELOPE = {"contract": "companion-v1", "context": CONTEXT}


def portion(quantity="10", **values):
    return {
        "line_id": None,
        "quantity": quantity,
        "requested_on": "2026-12-17",
        "promised_on": "2026-12-20",
        "required_on": "2026-12-18",
    } | values


def item(**values):
    return (
        portion()
        | {
            "part_number": "COMP",
            "description": "Boom bracket",
            "unit": "EA",
            "unit_price": "12.555",
            "discount_pct": "10",
            "tax_pct": "5.125",
            "serial": "",
            "blanket": False,
            "releases": [],
            "comments": "Round corners",
        }
        | values
    )


def document(**values):
    return {
        "ordered_on": "2026-12-01",
        "account_number": "P01",
        "customer": "North utility",
        "customer_po": "PO-100",
        "contact": "Alex",
        "bill_to": "110 Main",
        "ship_to": "South dock",
        "ship_via": "Truck",
        "terms": "Net 30",
        "currency": "USD",
        "comments": "Call first",
        "lines": [item()],
    } | values


def parsed(**values):
    return SalesDocument.model_validate_json(json.dumps(document(**values)))


def change(action, **values):
    return SalesChange.model_validate_json(
        json.dumps(
            {
                "action": action,
                "expected_context": CONTEXT,
                "order_id": "1",
                "expected_revision": "1",
                "expected_generation": GENERATION,
                "reason": "Reviewed with customer",
            }
            | values
        )
    )


def confirmed(**values):
    return transition(change("confirm"), new_draft(parsed(**values)), "draft", TODAY)[1]


def row(snapshot, *, status="open", revision=2, order_id=1, blocked=None):
    return {
        "order_id": order_id,
        "revision": revision,
        "status": status,
        "snapshot": snapshot.model_dump(mode="json"),
        "blocked": blocked or {},
    }


def fulfill(key, quantity="3", **values):
    return change("fulfill", fulfillment={"line_id": key, "quantity": quantity, "fulfilled_on": "2026-12-20"} | values)


def test_only_released_checked_orders_in_an_enabled_system_enter_planning():
    class Disabled:
        def execute(self, query):
            assert "system_changes" in query
            return self

        def fetchone(self):
            return {"mode": "off"}

    assert sales_demand_for_system(Disabled()) == ()
    snapshot = confirmed()
    for status in ("held", "draft", "fulfilled", "cancelled"):
        assert not list(projected_lines(row(snapshot, status=status)))
    assert not list(projected_lines(row(snapshot) | {"blocked": None}))


def test_duplicate_search_keys_normalize_names_and_keep_serials_distinct_from_customer_ids():
    keys = set(_reference_keys(parsed(lines=[item(serial="AA 101")])))
    assert keys == set(
        _reference_keys(
            parsed(
                account_number="p01", customer="North  UTILITY", customer_po="po-100", lines=[item(serial="aa  101")]
            )
        )
    )
    other = parsed(account_number="p02", customer="South utility", lines=[item(serial="P01")])
    assert keys.isdisjoint(_reference_keys(other))
    same = parsed(account_number="p02", customer="South utility", lines=[item(serial="AA 101")])
    assert len(keys.intersection(_reference_keys(same))) == 1


def test_blanket_releases_only_reschedule_fulfill_and_never_double_count():
    snapshot = confirmed(lines=[item(blanket=True, quantity="50", releases=[portion(), portion("15")])])
    line = snapshot.document.lines[0]
    first, second = line.releases
    assert len({first.line_id, second.line_id, line.line_id}) == 3
    assert [p["quantity"] for p in projected_lines(row(snapshot))] == ["10", "15"]
    assert balances(snapshot, "open", {})[line.line_id].unreleased == "25"
    assert balances(snapshot, "open", {})[line.line_id].firm == "25"
    with pytest.raises(SalesConflict, match="sales_quantity"):
        transition(fulfill(line.line_id), snapshot, "open", TODAY)
    status, partial = transition(fulfill(first.line_id), snapshot, "open", TODAY)
    assert status == "open"
    assert list(projected_lines(row(partial)))[0] == {
        "line_id": first.line_id,
        "order_number": "CS-000001",
        "part_number": "COMP",
        "quantity": "7",
        "unit": "EA",
        "required_on": "2026-12-18",
    }
    edit = partial.document.model_dump(mode="json")
    release = edit["lines"][0]["releases"][0]
    release.update(promised_on="2027-01-08", required_on="2027-01-05")
    _, amended = transition(change("amend", document=edit), partial, status, TODAY)
    assert amended.first_promises[first.line_id] == date(2026, 12, 20)
    assert amended.document.lines[0].releases[0].promised_on == date(2027, 1, 8)
    assert list(projected_lines(row(amended)))[0]["required_on"] == "2027-01-05"
    release["quantity"] = "2"
    with pytest.raises(SalesConflict, match="sales_fulfilled"):
        transition(change("amend", document=edit), partial, status, TODAY)
    edit["lines"][0]["releases"].pop(0)
    with pytest.raises(SalesConflict, match="sales_fulfilled"):
        transition(change("amend", document=edit), partial, status, TODAY)


@pytest.mark.parametrize("reason", ["part_missing", "stock_unit", "native_serial"])
def test_fulfillment_checks_the_selected_release_and_keeps_other_source_blocks(reason):
    initial = confirmed(lines=[item(quantity="1"), item(blanket=True, releases=[portion()], part_number="B")])
    first, other = initial.document.lines
    delivery = other.releases[0].line_id
    problems = {first.line_id: reason}
    catalog = SimpleNamespace(blocked=lambda _: problems)
    fill = fulfill(delivery)
    _, partial = transition(fill, initial, "open", TODAY)
    # Unrelated open lines keep their blocks even when we can deliver this release.
    blocked = _validate_projection(fill, catalog, partial)
    assert blocked == problems
    assert [(p["line_id"], p["quantity"]) for p in projected_lines(row(partial, blocked=blocked))] == [(delivery, "7")]
    _, prior = transition(fulfill(first.line_id, "1"), initial, "open", TODAY)
    _, completed = transition(fulfill(delivery, "10"), prior, "open", TODAY)
    assert _validate_projection(fulfill(delivery, "10"), catalog, completed) == problems
    assert _validate_projection(change("resume"), catalog, prior) == problems
    # Target checks apply even when this very fulfillment would close the whole order.
    problems[other.line_id] = reason
    with pytest.raises(SalesConflict, match="sales_duplicate" if reason == "native_serial" else "sales_part"):
        _validate_projection(fulfill(delivery, "10"), catalog, completed)
    problems[other.line_id] = "aerial_backlog"
    with pytest.raises(SalesConflict, match="sales_part"):
        _validate_projection(fill, catalog, partial)


def test_cancel_reserves_delivered_serials_including_blanket_and_serialized_aerial():
    initial = confirmed(
        lines=[
            item(serial="SN-1", quantity="1"),
            item(part_number="UTLN123", serial="tag-2", blanket=True, releases=[portion()]),
            item(serial="unused"),
        ]
    )
    first, second, _ = initial.document.lines
    _, partial = transition(fulfill(first.line_id, "1"), initial, "open", TODAY)
    _, partial = transition(fulfill(second.releases[0].line_id), partial, "open", TODAY)
    status, cancelled = transition(change("cancel"), partial, "open", TODAY)
    assert status == "cancelled"
    keys = _reference_keys(cancelled.document, delivered=cancelled.fulfilled)
    assert {tuple(json.loads(key)) for key in keys} == {("serial", "SN-1"), ("serial", "UTLN123"), ("serial", "TAG-2")}
    assert _reference_keys(cancelled.document, delivered={}) == []


def test_amendment_rechecks_changed_lines_and_global_native_order_overlap():
    initial = confirmed(lines=[item(quantity="1"), item(part_number="B")])
    first, second = initial.document.lines
    _, delivered = transition(fulfill(first.line_id, "1"), initial, "open", TODAY)
    blocked = {first.line_id: "part_missing"}
    catalog = SimpleNamespace(blocked=lambda _: blocked)

    def amend(**updates):
        doc = delivered.document.model_dump(mode="json")
        doc["lines"][1]["quantity"] = "15"
        doc["lines"][0].update(updates)
        command = change("amend", document=doc)
        _, amended = transition(command, delivered, "open", TODAY)
        return _validate_projection(command, catalog, amended, delivered)

    assert amend() == blocked
    with pytest.raises(SalesConflict, match="sales_part"):
        amend(quantity="2")
    blocked.update({first.line_id: "native_order", second.line_id: "native_order"})
    with pytest.raises(SalesConflict, match="sales_duplicate"):
        amend()


def test_resume_checks_outstanding_releases_but_excludes_the_unscheduled_blanket_balance():
    initial = confirmed(lines=[item(blanket=True, quantity="50", releases=[portion()]), item(part_number="B")])
    first = initial.document.lines[0]
    catalog = SimpleNamespace(blocked=lambda _: {first.line_id: "stock_unit"})
    with pytest.raises(SalesConflict, match="sales_part"):
        _validate_projection(change("resume"), catalog, initial)
    _, delivered = transition(fulfill(first.releases[0].line_id, "10"), initial, "open", TODAY)
    blocked = _validate_projection(change("resume"), catalog, delivered)
    assert [p["part_number"] for p in projected_lines(row(delivered, blocked=blocked))] == ["B"]
    assert balances(delivered, "open", blocked)[first.line_id].unreleased == "40"


def test_publication_refuses_missing_catalog_only_when_newly_enabled_orders_need_checks():
    class Connection:
        mode = "off"
        orders = []

        def execute(self, statement):
            if "to_regclass" in statement:
                return SimpleNamespace(fetchone=lambda: {"name": "sales_schema"})
            if "system_changes" in statement:
                return SimpleNamespace(fetchone=lambda: {"mode": self.mode})
            assert "sales_current" in statement
            return SimpleNamespace(fetchall=lambda: self.orders)

    connection = Connection()
    store = SimpleNamespace(transaction=lambda: nullcontext(connection), state=lambda _: {})
    refresh = SalesRefresh(store)
    refresh.capture(None)
    connection.mode = "pilot"
    refresh.record(connection, GENERATION)
    connection.orders = [{"order_id": 1}]
    with pytest.raises(StoreConflict, match="Sales"):
        refresh.record(connection, GENERATION)
    connection.mode = "off"
    refresh.record(connection, GENERATION)


def test_supervisor_changes_preserve_fulfillment_and_history():
    snapshot = confirmed()
    key = snapshot.document.lines[0].line_id
    status, partial = transition(fulfill(key), snapshot, "open", TODAY)
    assert balances(partial, status, {})[key].remaining == "7"
    with pytest.raises(SalesConflict, match="sales_quantity"):
        transition(fulfill(key, "7.000001"), partial, status, TODAY)
    with pytest.raises(SalesConflict, match="sales_quantity"):
        transition(fulfill(key, fulfilled_on="2027-01-02"), partial, status, TODAY)
    with pytest.raises(SalesConflict, match="sales_reason"):
        transition(change("cancel", reason="  "), partial, status, TODAY)
    status, held = transition(change("hold"), partial, status, TODAY)
    assert status == "held"
    assert balances(held, status, {})[key].firm == "0"
    with pytest.raises(SalesConflict, match="sales_transition"):
        transition(fulfill(key), held, status, TODAY)
    status, resumed = transition(change("resume"), held, status, TODAY)
    assert balances(resumed, status, {})[key].projected == "7"
    assert transition(fulfill(key, "7"), resumed, status, TODAY)[0] == "fulfilled"
    status, cancelled = transition(change("cancel"), resumed, status, TODAY)
    assert balances(cancelled, status, {})[key].remaining == "0"
    assert cancelled.fulfilled[key] == "3"
    assert not snapshot.fulfilled and partial.fulfillment.quantity == "3"
    with pytest.raises(SalesConflict, match="sales_transition"):
        transition(change("resume"), cancelled, status, TODAY)


def test_ids_are_server_issued_and_cannot_be_reassigned_across_parents():
    with pytest.raises(SalesConflict, match="sales_identity"):
        new_draft(parsed(lines=[item(line_id="a" * 32)]))
    snapshot = confirmed(lines=[item(blanket=True, releases=[portion()]), item(blanket=True, releases=[portion()])])
    edit = snapshot.document.model_dump(mode="json")
    first, second = edit["lines"]
    first["releases"], second["releases"] = second["releases"], first["releases"]
    with pytest.raises(SalesConflict, match="sales_identity"):
        transition(change("amend", document=edit), snapshot, "open", TODAY)
    first["releases"], second["releases"] = [], []
    second["line_id"] = first["line_id"]
    with pytest.raises(SalesConflict, match="sales_identity"):
        transition(change("amend", document=edit), snapshot, "open", TODAY)
    with pytest.raises(SalesConflict, match="sales_releases"):
        new_draft(parsed(lines=[item(quantity="10", blanket=True, releases=[portion("5.01"), portion("5")])]))


@pytest.mark.parametrize(
    "field,value",
    [
        ("unit_price", 2.3),
        ("discount_pct", "100.01"),
        ("tax_pct", "-0.1"),
        ("quantity", "0"),
        ("quantity", "1e4"),
        ("quantity", "1.0000001"),
        ("required_on", "2026-02-29"),
        ("part_number", " "),
        ("fulfilled", "10"),
    ],
)
def test_wire_rejects_ambiguous_quantities_fields_or_dates(field, value):
    with pytest.raises(ValidationError):
        parsed(lines=[item(**{field: value})])


def test_decimal_rounding_explicit_unknowns_and_required_commitment_fields():
    line = parsed().lines[0]
    amounts = money(line, "10", "USD")
    assert amounts.model_dump() == {
        "gross": "125.55",
        "discount": "12.56",
        "net": "112.99",
        "tax": "5.79",
        "total": "118.78",
    }
    assert money(line, "1", "JPY").gross == "13"
    assert money(line, "1", "KWD").gross == "12.555"
    assert money(line, "0.001", "USD").gross == "0.01"
    assert sum_money([amounts, None]) is None
    assert sum_money([amounts, amounts]).total == "237.56"
    for values, code in [
        ({"contact": "", "ship_to": ""}, "sales_incomplete"),
        ({"lines": [item(promised_on=None)]}, "sales_dates"),
        ({"lines": [item(unit_price=None)]}, "sales_prices"),
        ({"lines": [item(tax_pct=None)]}, "sales_prices"),
        ({"currency": None}, "sales_prices"),
    ]:
        draft = new_draft(parsed(**values))
        with pytest.raises(SalesConflict, match=code):
            transition(change("confirm"), draft, "draft", TODAY)
    assert money(parsed(lines=[item(tax_pct=None)]).lines[0], "1", "USD") is None


def test_copy_requires_a_new_po_and_never_takes_releases_serials_or_fulfillments():
    original = confirmed(lines=[item(serial="S-101"), item(blanket=True, releases=[portion()])])
    template = SalesCopy(source="companion", order_number="CS-000001", revision="1")
    copied = duplicate_companion(template, original.document, TODAY)
    assert not copied.document.customer_po and not copied.fulfilled and not copied.first_promises
    assert not copied.document.lines[0].serial and not copied.document.lines[1].releases
    assert set(copied.origin.line_sources.values()) == {line.line_id for line in original.document.lines}
    assert not (copied.origin.line_sources.keys() & set(copied.origin.line_sources.values()))
    changed = copied.document.model_dump(mode="json") | {"customer_po": "po-100"}
    _, saved = transition(change("save", document=changed), copied, "draft", TODAY)
    with pytest.raises(SalesConflict, match="sales_duplicate"):
        transition(change("confirm"), saved, "draft", TODAY)
    with pytest.raises(SalesConflict, match="sales_duplicate"):
        order_keys(parsed(lines=[item(serial="S1"), item(serial="s1")]))


def test_dated_reports_keep_promises_separate_from_required_dates_and_currency():
    first = confirmed(
        lines=[
            item(
                blanket=True,
                quantity="50",
                releases=[
                    portion(),
                    portion("15", promised_on="2027-01-09", required_on="2027-01-03"),
                ],
            )
        ]
    )
    key = first.document.lines[0].releases[0].line_id
    _, first = transition(fulfill(key), first, "open", TODAY)
    cad = confirmed(currency="CAD", customer="East", customer_po="PO2", lines=[item(quantity="2")])
    rows = [row(first), row(cad, order_id=2), row(cad, order_id=3, status="held")]

    def report(mode, **values):
        return sales_report(ENVELOPE, rows, SalesReportQuery(mode=mode, **values), TODAY, GENERATION)

    assert report("open").total == 3
    assert [r.balance.remaining for r in report("remaining").items] == ["7", "2", "2", "15", "25"]
    assert report("remaining").items[-1].kind == "unreleased"
    assert report("overdue", as_of=date(2026, 12, 20)).total == 0
    assert report("overdue").total == 2
    assert [g.remaining for g in report("monthly").groups] == ["2", "7", "15"]
    assert [(g.group, g.currency) for g in report("customer").groups] == [
        ("P01 · East", "CAD"),
        ("P01 · North utility", "USD"),
    ]
    assert report("monthly", query="North", from_on=date(2027, 1, 1)).items[0].balance.remaining == "15"
    page = report("open", limit=1)
    assert report("open", offset=1, basis=page.basis).total == 3
    rows[0]["revision"] += 1
    with pytest.raises(SalesConflict, match="sales_report_changed"):
        report("open", offset=1, basis=page.basis)


def test_report_navigation_requires_refresh_after_an_earlier_due_line_is_inserted():
    rows = [row(confirmed(lines=[item(required_on="2026-12-28") for _ in range(41)]))]

    def page(**kwargs):
        return sales_report(ENVELOPE, rows, SalesReportQuery(mode="open", **kwargs), TODAY, GENERATION)

    first = page()
    assert len(first.items) == 40
    assert page(offset=40, basis=first.basis).items[0].line_id != first.items[-1].line_id
    rows.append(row(confirmed(customer_po="PO-NEW"), order_id=2))
    for options in ({"offset": 40, "basis": first.basis}, {"offset": 0, "basis": first.basis}, {"offset": 40}):
        with pytest.raises(SalesConflict, match="sales_report_changed"):
            page(**options)
    refreshed = page()
    assert refreshed.items[0].order_id == "2" and refreshed.basis != first.basis
    assert page(offset=40, basis=refreshed.basis).items[0].line_id == first.items[-1].line_id


def sales_data(root, *, kind="P", po="PO-OLD"):
    files = source_files(root, extra_parts=[dict(PARTNO="UTLN123", PART_ASSY=kind, UNIT="EA", POUNIT="EA")])
    write_table(
        root,
        "DEMO",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10); "
        "CUSTCORP C(30); ACCOUNTNO C(10); CUSTPONO C(15); SERIAL C(15); DESCRIPT C(30)",
        [
            dict(
                SONO="SO-10",
                PARTNO="COMP",
                ORQTYREQ=10,
                QTYSHIP=3,
                COMPLETE="N",
                DATEREQ="12/20/2026",
                CUSTCORP="North utility",
                ACCOUNTNO="P01",
                CUSTPONO=po,
                SERIAL="SN-42",
                DESCRIPT="Weldment",
            ),
            dict(
                SONO="SO-10",
                PARTNO="COMP",
                ORQTYREQ=1,
                COMPLETE="N",
                CUSTCORP="North utility",
                ACCOUNTNO="P01",
                CUSTPONO=po,
            ),
            dict(SONO="SO-11", PARTNO="COMP", ORQTYREQ=3, QTYSHIP=3, COMPLETE="Y"),
        ],
    )
    files["SALES.DBF"] = (root / "DEMO.DBF").read_bytes()
    return files


@pytest.mark.parametrize("kind", ["A", "P"])
def test_verified_lookup_matches_canonical_open_demand_and_actual_aerial_gate(tmp_path, kind):
    files = sales_data(tmp_path / "detached", kind=kind)
    generation = prepare(tmp_path / "sealed", files)
    with generation.open_reader() as (reader, supply):
        catalog = SalesCatalog(reader)
        capture = make_plan(reader, supply).capture()
    for query in ("SO-10", "North", "po-old", "COMP", "SN-42", "weld&42"):
        total, lines = catalog.search(SalesSourceQuery(query=query))
        assert total == 2
    assert [line.source_line_id for line in lines] == [d.demand_id for d in capture.demands]
    assert lines[0].remaining == "7" and lines[0].unit == "EA"
    assert catalog.search(SalesSourceQuery(query="SO-11")) == (0, ())
    template = SalesCopy(source="pcmrp", order_number="SO-10", revision=None, selected=(lines[0].source_line_id,))
    draft = duplicate_native(template, catalog, generation.generation_id, TODAY)
    assert draft.document.lines[0].quantity == "10"
    assert draft.document.lines[0].required_on == date(2026, 12, 20)
    assert not draft.fulfilled and draft.document.lines[0].unit_price is None
    assert draft.origin.generation_id == generation.generation_id and not draft.document.customer_po
    assert set(catalog.blocked(confirmed(customer_po="PO-OLD").document).values()) == {"native_order"}
    assert set(catalog.blocked(confirmed(lines=[item(serial="SN-42")]).document).values()) == {"native_serial"}
    snapshot = confirmed(lines=[item(part_number="UTLN123")])
    blocked = catalog.blocked(snapshot.document)
    assert ("UTLN123" in capture.backlog_aerials) == bool(blocked) == (kind == "P")
    assert bool(list(projected_lines(row(snapshot, blocked=blocked)))) == (kind == "A")
    assert files["SALES.DBF"] == (tmp_path / "detached" / "DEMO.DBF").read_bytes()

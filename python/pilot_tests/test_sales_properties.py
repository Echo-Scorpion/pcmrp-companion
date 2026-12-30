"""Bounded Sales properties using synthetic revisions and a detached in-memory source."""

import json
from contextlib import nullcontext
from datetime import date, datetime, timedelta
from decimal import Decimal
from itertools import product
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from book_builder.service import sales_links
from book_builder.service.sales_copy import duplicate_companion, duplicate_native
from book_builder.service.sales_domain import balances, transition
from book_builder.service.sales_links import projected_lines
from book_builder.service.sales_reports import sales_report, snapshot_of, summary
from book_builder.service.sales_repository import _reference_keys, _validate_projection
from book_builder.service.sales_source import SalesCatalog
from book_builder.service.sales_values import SalesConflict, SalesCopy, SalesReportQuery, SalesSourceQuery
from book_builder.service.store import StoreConflict
from pcmrp.purchase_sizing import PartOrderTerms
from pilot_tests.test_sales_domain import (
    ENVELOPE,
    GENERATION,
    TODAY,
    change,
    confirmed,
    document,
    fulfill,
    item,
    portion,
    row,
)


def report(rows, mode, **query):
    return sales_report(ENVELOPE, rows, SalesReportQuery(mode=mode, **query), TODAY, GENERATION)


def test_sales_customer_totals_keep_account_and_name_as_separate_keys():
    # Both of the first two pairs used to produce the display key "A · B · C".
    customers = [("A · B", "C"), ("A", "B · C"), ('"A"', '"B · C"'), ('"A · B"', "C"), ("A", "C")]
    rows = []
    for (i, (account, name)), unit, currency in product(enumerate(customers, 1), ("EA", "FT"), ("CAD", "USD")):
        for quantity in (i, 10):
            number = len(rows) + 1
            snapshot = confirmed(
                account_number=account,
                customer=name,
                customer_po=f"PO-{number}",
                currency=currency,
                lines=[item(unit=unit, quantity=str(quantity))],
            )
            rows.append(row(snapshot, order_id=number))
    for order in (rows, reversed(rows)):
        groups = report(order, "customer").groups
        for unit, currency in product(("EA", "FT"), ("CAD", "USD")):
            matching = [g for g in groups if g.unit == unit and g.currency == currency]
            assert len({g.group for g in matching}) == len(customers)
            assert sorted((g.lines, int(g.remaining)) for g in matching) == [(2, i) for i in range(11, 16)]


def test_sales_canonical_parts_survive_snapshot_reload_or_fail_before_save():
    # A valid-length wire part of 129 sharp s characters grew to 258 on save, breaking the next inquiry.
    for token, size in product(("A", "é", "ß", "ﬃ"), (1, 85, 86, 127, 128, 129, 255, 256, 257)):
        value = token * size
        fields = dict(order_id=None, expected_revision=None, document=document(lines=[item(part_number=value)]))
        if len(value.upper()) > 256:
            with pytest.raises(ValidationError, match="part_number"):
                change("save", **fields)
            continue
        status, saved = transition(change("save", **fields), None, None, TODAY)
        assert status == "draft"
        assert snapshot_of(row(saved, status=status)) == saved
        assert saved.document.lines[0].part_number == value.upper()


def synthetic_reader(monkeypatch, masters, source_rows=()):
    # Use the real detached index and classification logic. Only the underlying reader is synthetic.
    monkeypatch.setattr(PartOrderTerms, "read_page", lambda conn, keys: {})
    connection = SimpleNamespace(execute=lambda _: SimpleNamespace(fetchall=lambda: masters))
    return SimpleNamespace(snapshot=SimpleNamespace(conn=connection), get_open_sales_orders=lambda: source_rows)


def synthetic_catalog(monkeypatch, masters, source_rows=()):
    return SalesCatalog(synthetic_reader(monkeypatch, masters, source_rows))


def test_sales_refresh_checks_every_open_revision_or_refuses_a_late_activation(monkeypatch):
    # Simulate the boundary between capture and publication without creating a database or a thread.
    reader = synthetic_reader(monkeypatch, [("COMP", "Plate", "P", "EA")])
    documents = [confirmed(), confirmed(customer_po="PO-2", lines=[item(unit="FT")])]
    orders = [
        {"order_id": i, "revision": i + 1, "doc": snapshot.document.model_dump(mode="json")}
        for i, snapshot in enumerate(documents, 1)
    ]
    monkeypatch.setattr(sales_links, "_refresh_enabled", lambda connection: connection.enabled)
    for at_capture, at_publication, count in product((False, True), (False, True), range(3)):
        captured = []
        store = SimpleNamespace(
            transaction=lambda enabled=at_capture: nullcontext(SimpleNamespace(enabled=enabled)),
            state=lambda _: None,
        )
        prepared = sales_links.SalesRefresh(store)
        prepared.capture(reader)
        cursor = SimpleNamespace(executemany=lambda _, checks, output=captured: output.extend(checks))
        connection = SimpleNamespace(
            enabled=at_publication,
            execute=lambda _, rows=orders[:count]: SimpleNamespace(fetchall=lambda: rows),
            cursor=lambda current=cursor: nullcontext(current),
        )
        if at_publication and count and not at_capture:
            with pytest.raises(StoreConflict):
                prepared.record(connection, GENERATION)
            assert not captured
        else:
            prepared.record(connection, GENERATION)
            expected = (
                [
                    (1, 2, GENERATION, {}),
                    (2, 3, GENERATION, {documents[1].document.lines[0].line_id: "stock_unit"}),
                ][:count]
                if at_publication
                else []
            )
            assert [(order, rev, generation, blocks.obj) for order, rev, generation, blocks in captured] == expected


def test_sales_lookup_preserves_three_dates_in_native_copy(monkeypatch):
    leap = date(2024, 2, 29)
    fields = [
        (None, None),
        ("", None),
        ("2025-02-29", None),
        ("2024-2-29", leap),
        (" 2/29/2024 ", leap),
        ("2024-2-29 01:02:03", leap),
        (leap, leap),
        (datetime(2025, 1, 1, 23, 59), date(2025, 1, 1)),
        ("2024-03-01T00:05:00+11:00", date(2024, 3, 1)),
    ]
    masters = [("P", "Plate", "P", "EA")]
    base = dict(SONO="SO7", CUSTCORP="City", ACCOUNTNO="A", CUSTPONO="OldRef", PARTNO="P", QTYORD=8, QTYFILL=3)
    for index, ((required, due), (ship, shipped)) in enumerate(product(fields, repeat=2)):
        order, ordered = fields[(index // len(fields) + index + 1) % len(fields)]
        source = synthetic_catalog(
            monkeypatch,
            masters,
            [base | dict(DATEREQ=required, DATESHIP=ship, ORDERDATE=order), base | {"SERIAL": "Sibling"}],
        )
        total, (line, other) = source.search(SalesSourceQuery(query="oldref & SIBLING"))
        assert total == 2 and line.source_line_id != other.source_line_id
        assert (line.ordered_on, line.required_on, line.ship_date) == (ordered, due, shipped)
        assert line.remaining == "5"
        template = SalesCopy(source="pcmrp", order_number="SO7", revision=None, selected=(line.source_line_id,))
        draft = duplicate_native(template, source, GENERATION, TODAY)
        (copy,) = draft.document.lines
        assert (copy.required_on, copy.requested_on, copy.promised_on, copy.quantity) == (due, None, None, "8")
        assert draft.document.ordered_on == TODAY and draft.document.customer_po == ""
        assert draft.origin.line_sources == {copy.line_id: line.source_line_id}
        assert draft.fulfilled == {} and draft.first_promises == {}
        assert draft.origin.customer_po == "OldRef"


def test_sales_copied_reference_is_searchable_but_cannot_be_reused(monkeypatch):
    native = dict(SONO="SO7", PARTNO="COMP", CUSTCORP="City", ACCOUNTNO="A", CUSTPONO="Old Ref", QTYORD=8)
    catalog = synthetic_catalog(monkeypatch, [("COMP", "Plate", "P", "EA")], [native])
    source = confirmed(customer="City", account_number="A", customer_po="Old Ref")
    copies = (
        duplicate_native(SalesCopy(source="pcmrp", order_number="SO7", revision=None), catalog, GENERATION, TODAY),
        duplicate_companion(
            SalesCopy(source="companion", order_number="CS-000007", revision="2"), source.document, TODAY
        ),
    )
    for draft in copies:
        (copy,) = draft.document.lines
        for po in ("old  REF", "Old Ref", draft.origin.order_number.lower(), "NewRef"):
            revised = document(account_number="A", customer="City", customer_po=po, lines=[item(line_id=copy.line_id)])
            _, saved = transition(change("save", document=revised), draft, "draft", TODAY)
            if po != "NewRef":
                with pytest.raises(SalesConflict, match="sales_duplicate"):
                    transition(change("confirm"), saved, "draft", TODAY)
                continue
            _, accepted = transition(change("confirm"), saved, "draft", TODAY)
            for search in ("old ref & NEWREF", "newref", draft.origin.order_number):
                (match,) = report([row(accepted)], "open", query=search).items
                assert match.customer_po == "NewRef"
            assert report([row(accepted)], "open", query="unrelated").total == 0
            assert not catalog.blocked(accepted.document)


def test_sales_delivery_checks_follow_the_target_and_keep_other_blocks(monkeypatch):
    # A is a normal line, B a release. Reclassifying either unit must not transfer its block to the other.
    parts = ("UTLN100", "UTLN101")
    initial = confirmed(
        lines=[
            item(part_number=parts[0], quantity="1"),
            item(part_number=parts[1], quantity="1", blanket=True, releases=[portion("1")]),
        ]
    )
    heads = initial.document.lines
    ids = (heads[0].line_id, heads[1].releases[0].line_id)
    failures = ("part_missing", "stock_unit", "native_serial", "aerial_backlog", "native_order")
    for bad, target, sibling_done, reason in product(range(2), range(2), (False, True), failures):
        master = [(p, "Lift", "A", "EA") for p in parts]
        native = []
        if reason == "part_missing":
            del master[bad]
        if reason == "stock_unit":
            master[bad] = (parts[bad], "Lift", "A", "FT")
        if reason == "aerial_backlog":
            master[bad] = (parts[bad], "Lift", "P", "EA")
        if reason == "native_serial":
            native.append(dict(SONO="N", PARTNO="OTHER", SERIAL=parts[bad].lower(), QTYORD=1))
        if reason == "native_order":
            native.append(dict(SONO="N", PARTNO="OTHER", ACCTNO=" p01 ", CUSTPO=" po-100 ", QTYORD=1))
        catalog = synthetic_catalog(monkeypatch, master, native)
        prior = initial
        if sibling_done:
            _, prior = transition(fulfill(ids[1 - target], "1"), prior, "open", TODAY)
        delivery = fulfill(ids[target], "1")
        status, saved = transition(delivery, prior, "open", TODAY)
        if bad == target or reason == "native_order":
            expected = "sales_duplicate" if reason.startswith("native_") else "sales_part"
            with pytest.raises(SalesConflict, match=expected):
                _validate_projection(delivery, catalog, saved, prior)
        else:
            blocked = _validate_projection(delivery, catalog, saved, prior)
            assert blocked == {heads[bad].line_id: reason}
            assert not list(projected_lines(row(saved, status=status, blocked=blocked)))
        assert prior.fulfilled.get(ids[target]) is None
        assert status == ("fulfilled" if sibling_done else "open")


def test_sales_mixed_order_conserves_every_fill_hold_and_cancellation_prefix():
    # Independent integer ledger. The two releases cover 3 units of a cap of 3 or 4.
    for step, cap in product((Decimal("1"), Decimal("0.000001")), (3, 4)):

        def amount(n, scale=step):
            return format(scale * n, "f")

        initial = confirmed(
            lines=[
                item(quantity=amount(2), serial="S-1"),
                item(
                    part_number="UTLN20",
                    serial="S-2",
                    blanket=True,
                    quantity=amount(cap),
                    releases=[portion(amount(1)), portion(amount(2))],
                ),
            ]
        )
        single, blanket = initial.document.lines
        ids = [single.line_id, *(r.line_id for r in blanket.releases)]
        for quantities in product(range(3), range(2), range(3)):
            outstanding = dict(zip(ids, (2, 1, 2), strict=True))
            status, snapshot = "open", initial
            for key, n in zip(ids, quantities, strict=True):
                if n:
                    before = snapshot.model_dump()
                    status, snapshot = transition(fulfill(key, amount(n)), snapshot, status, TODAY)
                    outstanding[key] -= n
                    assert snapshot.fulfilled.keys() == before["fulfilled"].keys() | {key}
                remaining = step * (sum(outstanding.values()) + cap - 3)
                assert status == ("open" if remaining else "fulfilled")
                lines = list(projected_lines(row(snapshot, status=status)))
                assert len(lines) == sum(value > 0 for value in outstanding.values())
                assert {p["line_id"]: Decimal(p["quantity"]) for p in lines} == {
                    k: step * v for k, v in outstanding.items() if v
                }
                values = balances(snapshot, status, {})
                assert sum(Decimal(values[line.line_id].remaining) for line in (single, blanket)) == remaining
                assert Decimal(values[blanket.line_id].unreleased) == step * (cap - 3)
                assert all(Decimal(values[k].remaining) == step * v for k, v in outstanding.items())
            if status == "fulfilled":
                with pytest.raises(SalesConflict, match="sales_transition"):
                    transition(change("cancel"), snapshot, status, TODAY)
                continue
            state, held = transition(change("hold"), snapshot, status, TODAY)
            assert state == "held" and not list(projected_lines(row(held, status=state)))
            assert (
                sum(Decimal(p.balance.remaining) for p in report([row(held, status=state)], "remaining").items)
                == remaining
            )
            state, resumed = transition(change("resume"), held, state, TODAY)
            assert state == "open" and list(projected_lines(row(resumed))) == lines
            state, cancelled = transition(change("cancel"), resumed, state, TODAY)
            assert state == "cancelled" and cancelled.fulfilled == snapshot.fulfilled
            assert not list(projected_lines(row(cancelled, status=state)))
            assert all(b.remaining == b.firm == b.unreleased == "0" for b in balances(cancelled, state, {}).values())
            reserved = _reference_keys(cancelled.document, delivered=cancelled.fulfilled)
            expected = ({"S-1"} if quantities[0] else set()) | ({"UTLN20", "S-2"} if any(quantities[1:]) else set())
            assert {tuple(json.loads(key)) for key in reserved} == {("serial", value) for value in expected}
            assert initial.fulfilled == {}


def test_sales_promises_and_fulfillment_limits_survive_reordering_and_amendment():
    original = confirmed(lines=[item(blanket=True, releases=[portion("3"), portion("2")]), item()])
    first = original.document.lines[0].releases[0]
    for n in range(1, 4):
        _, filled = transition(fulfill(first.line_id, str(n)), original, "open", TODAY)
        before = filled.model_dump()
        for qty, held in product(range(1, 5), (False, True)):
            state, snapshot = transition(change("hold"), filled, "open", TODAY) if held else ("open", filled)
            edits = snapshot.document.model_dump(mode="json")
            edits["lines"].reverse()
            releases = edits["lines"][1]["releases"]
            releases.reverse()
            releases[1].update(quantity=str(qty), promised_on="2027-01-01", required_on="2026-12-31")
            amendment = change("amend", document=edits)
            if qty < n:
                with pytest.raises(SalesConflict, match="sales_fulfilled"):
                    transition(amendment, snapshot, state, TODAY)
                continue
            new_state, revised = transition(amendment, snapshot, state, TODAY)
            assert new_state == state
            assert revised.first_promises == original.first_promises
            delivery = revised.document.lines[1].releases[1]
            assert delivery.line_id == first.line_id and delivery.promised_on == date(2027, 1, 1)
            assert revised.fulfilled == {first.line_id: str(n)}
            assert balances(revised, state, {})[first.line_id].remaining == str(qty - n)
        for field, value in (
            ("account_number", "B"),
            ("currency", "CAD"),
            ("ordered_on", "2026-12-02"),
            ("customer_po", "NEW"),
        ):
            edits = filled.document.model_dump(mode="json") | {field: value}
            with pytest.raises(SalesConflict, match="sales_identity"):
                transition(change("amend", document=edits), filled, "open", TODAY)
        assert filled.model_dump() == before


def test_sales_fulfillment_calendar_has_inclusive_order_and_business_date_edges():
    for start in (date(2024, 2, 28), date(2026, 12, 31)):
        order = confirmed(ordered_on=start.isoformat())
        key = order.document.lines[0].line_id
        for span, delta in product(range(4), range(-1, 5)):
            today = start + timedelta(days=span)
            day = start + timedelta(days=delta)
            action = fulfill(key, "0.000001", fulfilled_on=day.isoformat())
            if delta in range(span + 1):
                status, snapshot = transition(action, order, "open", today)
                assert status == "open" and snapshot.fulfillment.fulfilled_on == day
                assert list(projected_lines(row(snapshot)))[0]["quantity"] == "9.999999"
            else:
                with pytest.raises(SalesConflict, match="sales_quantity"):
                    transition(action, order, "open", today)
            assert order.fulfilled == {}


def test_sales_report_date_axes_and_next_required_stay_independent():
    # Place the customer request in another year and vary the two operational dates independently.
    start = date(2024, 2, 28)
    days = [start + timedelta(days=i) for i in range(4)]
    dates = list(product(days, repeat=2))
    lines = [
        item(required_on=due.isoformat(), promised_on=promise.isoformat(), requested_on="2025-01-01", quantity="1")
        for due, promise in dates
    ]
    order = confirmed(ordered_on="2024-01-01", lines=lines)
    for index in range(4):
        _, order = transition(fulfill(order.document.lines[index].line_id, "1"), order, "open", TODAY)
        assert summary(row(order), order).due_on == dates[index + 1][0]
    for first, last, cutoff in product(days, repeat=3):
        if last < first:
            with pytest.raises(ValidationError):
                SalesReportQuery(mode="overdue", from_on=first, through_on=last)
            continue
        remaining = [(due, promised) for due, promised in dates[4:] if first <= due <= last]
        page = report([row(order)], "overdue", from_on=first, through_on=last, as_of=cutoff)
        assert [(p.required_on, p.promised_on) for p in page.items] == sorted(
            [(due, promised) for due, promised in remaining if promised < cutoff], key=lambda pair: pair[1]
        )
    assert [(g.group, g.lines) for g in report([row(order)], "monthly").groups] == [("2024-02", 4), ("2024-03", 8)]


def test_sales_report_windows_partition_one_snapshot_or_reject_drift():
    rows = [row(confirmed(customer_po=f"PO-{n}", lines=[item(quantity=str(n))]), order_id=n) for n in range(1, 8)]
    extra = row(confirmed(customer_po="Earlier", lines=[item(required_on="2026-12-01")]), order_id=8)
    for mode in ("open", "overdue", "monthly", "customer", "remaining"):
        original = report(rows, mode)
        for size in (1, 2, 3, 7, 8):
            chunks = [report(rows, mode, limit=size, offset=n, basis=original.basis) for n in range(0, 8, size)]
            assert tuple(item for page in chunks for item in page.items) == original.items
            assert all(page.groups == original.groups and page.total == 7 for page in chunks)
        for offset in (0, 1, 6, 7):
            options = {"basis": original.basis, "offset": offset}
            for changed in (rows + [extra], rows[1:], [rows[0] | {"revision": 3}, *rows[1:]]):
                with pytest.raises(SalesConflict, match="sales_report_changed"):
                    report(changed, mode, **options)
            with pytest.raises(SalesConflict, match="sales_report_changed"):
                report(rows, mode, query="PO", **options)
            if offset:
                with pytest.raises(SalesConflict, match="sales_report_changed"):
                    report(rows, mode, offset=offset)

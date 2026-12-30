"""Dated Companion backlog and unposted estimates, grouped without mixing units or currencies."""

import json
from collections import defaultdict
from decimal import Decimal, localcontext
from hashlib import sha256

from pcmrp.search import SearchQuery

from .sales_domain import balances, deliveries, money, number, sum_money
from .sales_links import order_number
from .sales_values import (
    SalesBalance,
    SalesConflict,
    SalesReportGroup,
    SalesReportLine,
    SalesReportPage,
    SalesSnapshot,
    SalesSummary,
)


def snapshot_of(row):
    return SalesSnapshot.model_validate_json(json.dumps(row["snapshot"]))


def blocks_for(row, snapshot):
    if row["status"] != "open":
        return {}
    if row["blocked"] is None:
        return {line.line_id: "review_source" for line in snapshot.document.lines}
    return row["blocked"]


def matches(row, matcher):
    document = row["snapshot"]["document"]
    origin = row["snapshot"]["origin"]
    return matcher.matches(
        order_number(row["order_id"]),
        document["customer"],
        document["account_number"],
        document["customer_po"],
        origin["order_number"] if origin else "",
        origin["customer_po"] if origin else "",
        *(value for line in document["lines"] for value in (line["part_number"], line["description"], line["serial"])),
    )


def summary(row, snapshot):
    doc = snapshot.document
    dates = (
        p.required_on
        for line in doc.lines
        for p in deliveries(line)
        if p.required_on and Decimal(p.quantity) > Decimal(snapshot.fulfilled.get(p.line_id, "0"))
    )
    return SalesSummary(
        order_id=str(row["order_id"]),
        order_number=order_number(row["order_id"]),
        revision=str(row["revision"]),
        status=row["status"],
        ordered_on=doc.ordered_on,
        customer=doc.customer,
        customer_po=doc.customer_po,
        line_count=len(doc.lines),
        due_on=None if row["status"] == "cancelled" else min(dates, default=None),
    )


def _portions(line, values, include_unreleased):
    for part in deliveries(line):
        balance = values[part.line_id]
        if Decimal(balance.remaining) > 0:
            yield ("release" if line.blanket else "line"), part, balance
    # The unapportioned balance has no scheduled demand or promise of its own.
    outstanding = values[line.line_id].unreleased
    if include_unreleased and Decimal(outstanding) > 0:
        yield (
            "unreleased",
            line,
            SalesBalance(
                fulfilled="0",
                remaining=outstanding,
                unreleased=outstanding,
                firm="0",
                projected="0",
                blocked=None,
                first_promised_on=None,
                amounts=None,
            ),
        )


def report_lines(row, query, as_of):
    include_all = query.mode == "remaining"
    if row["status"] != "open" and not (include_all and row["status"] == "held"):
        return
    snapshot = snapshot_of(row)
    doc = snapshot.document
    values = balances(snapshot, row["status"], blocks_for(row, snapshot))
    for line in doc.lines:
        for kind, part, balance in _portions(line, values, include_all):
            dated = kind != "unreleased"
            required = part.required_on if dated else None
            if query.from_on and (not required or required < query.from_on):
                continue
            if query.through_on and (not required or required > query.through_on):
                continue
            if query.mode == "overdue" and (not part.promised_on or part.promised_on >= as_of):
                continue
            yield SalesReportLine(
                order_id=str(row["order_id"]),
                order_number=order_number(row["order_id"]),
                revision=str(row["revision"]),
                status=row["status"],
                customer=doc.customer,
                account_number=doc.account_number,
                customer_po=doc.customer_po,
                currency=doc.currency,
                line_id=part.line_id,
                kind=kind,
                part_number=line.part_number,
                unit=line.unit,
                quantity=part.quantity if dated else balance.unreleased,
                requested_on=part.requested_on if dated else None,
                promised_on=part.promised_on if dated else None,
                required_on=required,
                balance=balance,
                open_amounts=money(line, balance.remaining, doc.currency),
            )


def _group(row, mode):
    if mode == "monthly":
        return (row.required_on.isoformat()[:7],)
    if mode == "customer":
        return row.account_number, row.customer
    return ("All matching lines",)


def _group_label(parts):
    # Group on the original fields. Quote embedded separators so two distinct groups also look distinct.
    return " · ".join('"' + part.replace('"', '""') + '"' if "·" in part or '"' in part else part for part in parts)


def _totals(key, lines):
    group, currency, unit = key

    def total(name):
        return number(sum(Decimal(getattr(row.balance, name)) for row in lines))

    with localcontext() as ctx:
        ctx.prec = 60
        return SalesReportGroup(
            group=_group_label(group),
            currency=currency,
            unit=unit,
            lines=len(lines),
            remaining=total("remaining"),
            firm=total("firm"),
            projected=total("projected"),
            open_amounts=sum_money(row.open_amounts for row in lines),
        )


def sales_report(envelope, rows, query, today, generation_id):
    as_of = query.as_of or today
    signature = sha256(
        json.dumps(
            [generation_id, as_of.isoformat(), query.model_dump(mode="json", exclude={"limit", "offset", "basis"})],
            sort_keys=True,
        ).encode()
    )
    matcher = SearchQuery(query.query)
    groups = defaultdict(list)
    items = []
    for row in rows:
        if not matches(row, matcher):
            continue
        for item in report_lines(row, query, as_of):
            groups[(_group(item, query.mode), item.currency, item.unit)].append(item)
            items.append(item)
            signature.update(f"{item.order_id}/{item.revision}/{item.line_id};".encode())
            if len(items) > 10000 or len(groups) > 1000:
                raise SalesConflict("sales_limit")
    basis = signature.hexdigest()
    if (query.offset or query.basis is not None) and query.basis != basis:
        raise SalesConflict("sales_report_changed")
    items.sort(
        key=lambda row: (
            _group(row, query.mode),
            (row.promised_on if query.mode == "overdue" else row.required_on) or as_of.max,
            row.order_number,
        )
    )
    return SalesReportPage(
        **envelope,
        basis=basis,
        generation_id=generation_id,
        as_of=as_of,
        total=len(items),
        items=tuple(items[query.offset : query.offset + query.limit]),
        groups=tuple(_totals(key, lines) for key, lines in sorted(groups.items())),
    )

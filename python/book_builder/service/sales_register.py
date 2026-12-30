"""One row per order. Imported open lines remain the same verified demand."""

from datetime import date

from pcmrp.search import SearchQuery

from .sales_directory_values import ImportedSalesOrder, SalesRegisterPage
from .sales_reports import matches, snapshot_of, summary


def _common(lines, field):
    values = {getattr(line, field) for line in lines if getattr(line, field)}
    return next(iter(values)) if len(values) == 1 else "Multiple" if values else ""


def _imported(catalog, matcher):
    for number, lines in catalog.orders.items():
        if not matcher.matches(
            number,
            *(
                value
                for line in lines
                for value in (
                    line.customer,
                    line.customer_po,
                    line.account_number,
                    line.part_number,
                    line.description,
                    line.serial,
                )
            ),
        ):
            continue
        yield ImportedSalesOrder(
            order_number=number,
            customer=_common(lines, "customer"),
            customer_po=_common(lines, "customer_po"),
            line_count=len(lines),
            ordered_on=min((line.ordered_on for line in lines if line.ordered_on), default=None),
            due_on=min((line.required_on for line in lines if line.required_on), default=None),
        )


def order_register(db, envelope, generation, captured, catalog, query):
    matcher = SearchQuery(query.query)
    rows = []
    if query.origin != "imported":
        for row in db.execute(
            "SELECT order_id,revision,status,snapshot FROM companion_service.sales_current "
            "WHERE (%s::text IS NULL OR status=%s) ORDER BY order_id DESC",
            (query.status, query.status),
        ):
            if matches(row, matcher):
                rows.append(summary(row, snapshot_of(row)))
    if query.origin != "companion" and query.status in (None, "open"):
        rows.extend(_imported(catalog, matcher))
    rows.sort(key=lambda item: (item.ordered_on or date.min, item.order_number), reverse=True)
    return SalesRegisterPage(
        **envelope,
        generation_id=generation,
        captured_at=captured,
        total=len(rows),
        items=tuple(rows[query.offset : query.offset + query.limit]),
    )

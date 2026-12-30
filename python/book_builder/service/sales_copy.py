"""A duplicate has provenance but no inherited transaction, release or fulfillment identities."""

from pydantic import ValidationError

from .sales_domain import new_draft, reset_copy
from .sales_values import SalesConflict, SalesDocument, SalesItem, SalesOrigin


def _selected(options, requested):
    if requested:
        if len(set(requested)) != len(requested) or set(requested) - options.keys():
            raise SalesConflict("sales_copy")
        options = {key: value for key, value in options.items() if key in requested}
    if not 1 <= len(options) <= 100:
        raise SalesConflict("sales_copy")
    return options


def _duplicate(template, generation, customer_po, selected, document):
    draft = new_draft(document)
    origin = SalesOrigin(
        source=template.source,
        order_number=template.order_number,
        revision=template.revision,
        generation_id=generation,
        customer_po=customer_po,
        line_sources={line.line_id: key for line, key in zip(draft.document.lines, selected, strict=True)},
    )
    return draft.model_copy(update={"origin": origin})


def duplicate_native(template, catalog, generation, today):
    lines = catalog.orders.get(template.order_number, ())
    selected = _selected({item.source_line_id: item for item in lines}, template.selected)
    customer = {(item.account_number, item.customer, item.customer_po) for item in selected.values()}
    if template.revision is not None or len(customer) != 1:
        raise SalesConflict("sales_copy")
    account_number, name, po = customer.pop()
    try:
        document = SalesDocument(
            ordered_on=today,
            account_number=account_number,
            customer=name,
            customer_po="",
            contact="",
            bill_to="",
            ship_to="",
            ship_via="",
            terms="",
            currency=None,
            comments="",
            lines=tuple(
                SalesItem(
                    line_id=None,
                    part_number=source.part_number,
                    description=source.description,
                    unit=source.unit,
                    serial="",
                    quantity=source.quantity,
                    unit_price=None,
                    discount_pct="0",
                    tax_pct=None,
                    comments="",
                    requested_on=None,
                    promised_on=None,
                    required_on=source.required_on,
                    blanket=False,
                    releases=(),
                )
                for source in selected.values()
            ),
        )
    except ValidationError as error:
        raise SalesConflict("sales_copy") from error
    return _duplicate(template, generation, po, selected, document)


def duplicate_companion(template, original, today):
    selected = _selected({line.line_id: line for line in original.lines}, template.selected)
    document = original.model_copy(
        update={
            "ordered_on": today,
            "customer_po": "",
            "lines": tuple(reset_copy(line) for line in selected.values()),
        }
    )
    return _duplicate(template, None, original.customer_po, selected, document)

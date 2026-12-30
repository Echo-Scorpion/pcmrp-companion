"""Select actual supplier replies and resolve exact unit/pack quantities on the server."""

from datetime import date
from decimal import Decimal, localcontext
from uuid import uuid4

from pydantic import TypeAdapter, ValidationError

from .purchase_agreements import check_agreement, check_release
from .purchase_catalog import matches_ratio, selected_reference
from .purchase_repository import active_agreement, agreement_usage
from .purchase_values import OrderHeader, PurchaseConflict, PurchaseDocument, PurchaseOrderLine
from .quote_values import Quantity, line_amount, purchase_amounts, quote_basket, shipment_charge
from .quotes import quote_detail

QUANTITY = TypeAdapter(Quantity)


def quantity_text(number):
    try:
        return QUANTITY.validate_python(format(number, "f"))
    except ValidationError as error:
        raise PurchaseConflict("invalid_order_quantity") from error


def _offer(source, part, supplier, revision):
    if not source:
        raise PurchaseConflict("stale_quote")
    offer = next((item for item in source.replies if item.supplier_id == supplier and item.part_number == part), None)
    if not offer or offer.award_block or offer.revision != revision:
        raise PurchaseConflict("stale_quote")
    if offer.valid_until is not None and offer.valid_until < date.today():
        raise PurchaseConflict("expired_quote")
    return offer


def _sources(connection, items):
    return {key: quote_detail(connection, int(key)) for key in {item.request_id for item in items}}


def _line(selection, source, offer, previous, delivery_date, allocation):
    base = next(item for item in source.lines if item.part_number == selection.part_number)
    count = Decimal(selection.purchase_quantity or offer.order_units)
    if allocation:
        count, _ = purchase_amounts(offer, allocation.stock_share)
        if selection.purchase_quantity and Decimal(selection.purchase_quantity) != count:
            raise PurchaseConflict("invalid_order_quantity")
    if offer.minimum_units and count < Decimal(offer.minimum_units):
        raise PurchaseConflict("below_supplier_minimum")
    stock = count * Decimal(offer.units_per_pack)
    if offer.price_basis == "pack":
        if count != count.to_integral_value():
            raise PurchaseConflict("whole_packs_required")
        unit = selection.purchase_unit or "pack"
    else:
        unit = base.stock_unit
    return PurchaseOrderLine(
        split_award=allocation,
        line_id=previous.line_id if previous else uuid4(),
        part_number=base.part_number,
        recommendation=base.recommendation,
        description=base.description,
        request_id=source.request_id,
        requested_quantity=base.quantity,
        purchase_quantity=quantity_text(count),
        purchase_unit=unit,
        stock_quantity=quantity_text(stock.normalize()),
        stock_unit=base.stock_unit,
        units_per_purchase=offer.units_per_pack,
        expected_date=selection.expected_date or delivery_date,
        offer=offer,
        amount=format(line_amount(offer, count), "f"),
    )


def _bind_units(line, selection, reference):
    """Use the recorded conversion only when it agrees with the selected offer."""
    verified_unit = (
        reference.purchase_unit
        if reference and matches_ratio(reference.stock_per_purchase_unit, line.units_per_purchase)
        else None
    )
    unit = line.purchase_unit
    if line.offer.price_basis == "unit":
        if selection.purchase_unit and selection.purchase_unit not in {line.stock_unit, verified_unit}:
            raise PurchaseConflict("invalid_order_unit")
        unit = verified_unit or line.stock_unit
    elif verified_unit and selection.purchase_unit in (None, "pack"):
        # "pack" is the draft placeholder when a reply does not name a purchase unit.
        # Keep a buyer's explicit unit visible for review, even if it conflicts.
        unit = verified_unit
    # The catalog must prove a non-unit conversion when both labels match.
    # A saved pack of packages comes back with the explicit label on edit.
    if (
        line.offer.price_basis == "pack"
        and unit.casefold() == line.stock_unit.casefold()
        and Decimal(line.units_per_purchase) != 1
        and unit != verified_unit
    ):
        raise PurchaseConflict("invalid_order_unit")
    if reference and reference.price_tier and unit != verified_unit:
        reference = reference.model_copy(update={"price_tier": None})
    return line.model_copy(update={"purchase_unit": unit, "catalog": reference})


def verify_seller(document, catalog):
    """An RFQ reply remains pricing authority. Only current master data can authorize an order."""
    if document.supplier_id.lower().startswith("manual:"):
        raise PurchaseConflict("manual_supplier")
    for line in document.lines:
        reference = selected_reference(catalog, line, document.supplier_name)
        if not reference:
            raise PurchaseConflict("supplier_unavailable")
        if not line.catalog or line.catalog.vendor_part_number != reference.vendor_part_number:
            raise PurchaseConflict("supplier_unavailable")
        for recorded in (reference, line.catalog):
            if recorded.purchase_unit != line.purchase_unit or not matches_ratio(
                recorded.stock_per_purchase_unit, line.units_per_purchase
            ):
                raise PurchaseConflict("supplier_units")


def _shipment(command, sources, items):
    """Freight applies to one whole quote, never to an arbitrary subset or combined basket."""
    complete = (
        len(sources) == 1
        and len(items) == len(next(iter(sources.values())).lines)
        and all(Decimal(item.purchase_quantity) == Decimal(item.offer.order_units) for item in items)
    )
    shared = shipment_charge([item.offer for item in items], "freight") if complete else None
    freight = command.freight_override if command.freight_override is not None else shared
    quotes = [item.offer.model_copy(update={"quoted_total": item.amount, "freight": freight}) for item in items]
    basket = quote_basket(quotes, len(items))
    return {
        "total": basket.quoted_total,
        "tax": basket.tax,
        "freight": freight,
        "lot_charge": basket.lot_charge,
        "delivered_total": basket.delivered_total,
        "freight_review": freight is None and any(Decimal(item.offer.freight or "0") > 0 for item in items),
    }


def _header(command, items):
    header = command.model_dump(include=set(OrderHeader.model_fields))
    terms = {item.offer.payment_terms for item in items}
    if (
        not command.terms
        and len(terms) == 1
        and None not in terms
        and (command.order_id is None or "terms" not in command.model_fields_set)
    ):
        header["terms"] = terms.pop()
    return header


def _agreed_item(agreement, item):
    frozen = next((entry for entry in agreement.lines if entry.part_number == item.part_number), None)
    if not frozen or frozen.request_id != item.request_id or frozen.offer.revision != item.reply_revision:
        raise PurchaseConflict("outside_blanket")
    return frozen


def _check_release(connection, document, order_id):
    authority = active_agreement(connection, document.release_of)
    usage = agreement_usage(connection, document.release_of, authority, exclude=order_id)
    check_release(document, authority, usage)


def _release_header(command, agreement):
    if (
        command.supplier_id != agreement.supplier_id
        or command.blanket
        or (command.related_document is not None and command.related_document != agreement.related_document)
        or (command.terms and command.terms != agreement.terms)
    ):
        raise PurchaseConflict("outside_blanket")
    return command.model_copy(update={"terms": agreement.terms, "related_document": agreement.related_document})


def _split_allocation(previous, command):
    """Only the unissued draft can select a newer reply for its original share."""
    original = previous.lines[0]
    selected = command.lines[0]
    changing_reply = selected.reply_revision != original.offer.revision
    if (
        command.blanket
        or len(command.lines) != 1
        or selected.request_id != original.request_id
        or selected.part_number != original.part_number
        or (changing_reply and previous.change != "issue_po")
        or int(selected.reply_revision) < int(original.offer.revision)
    ):
        raise PurchaseConflict("invalid_order_transition")
    if command.freight_override is None:
        raise PurchaseConflict("review_freight")
    return original.split_award


def _check_split_refresh(previous, document):
    """Reprice one leg without changing the requirement, purchase count or rounded stock."""
    old, new = previous.lines[0], document.lines[0]
    if new.offer.revision == old.offer.revision:
        return
    if document.supplier_name != previous.supplier_name:
        raise PurchaseConflict("changed_supplier")
    if document.currency != previous.currency:
        raise PurchaseConflict("mixed_currency")
    if new.request_id != old.request_id or new.offer.specification != old.offer.specification:
        raise PurchaseConflict("stale_quote")
    if (
        Decimal(new.purchase_quantity) != Decimal(old.purchase_quantity)
        or Decimal(new.stock_quantity) != Decimal(old.stock_quantity)
        or Decimal(new.requested_quantity) != Decimal(old.requested_quantity)
    ):
        raise PurchaseConflict("invalid_order_quantity")
    if (
        new.stock_unit != old.stock_unit
        or new.purchase_unit != old.purchase_unit
        or new.offer.price_basis != old.offer.price_basis
        or Decimal(new.units_per_purchase) != Decimal(old.units_per_purchase)
    ):
        raise PurchaseConflict("invalid_order_unit")
    # A withdrawn supplier term must not travel forward as an automatic default.
    if new.offer.payment_terms and document.terms != new.offer.payment_terms:
        raise PurchaseConflict("stale_quote")
    if not new.offer.payment_terms and old.offer.payment_terms and document.terms == old.offer.payment_terms:
        raise PurchaseConflict("stale_quote")


def prepare_order(connection, command, previous=None, *, catalog=None, allocation=None):
    """Treat client prices, conversions or supplier names as invalid inputs, never authority."""
    parent = previous.release_of if previous else command.release_of
    approval = previous.release_revision if previous else command.expected_blanket_revision
    agreement = active_agreement(connection, parent, command.expected_blanket_revision) if parent else None
    if agreement:
        command = _release_header(command, agreement)
    if command.blanket and (
        command.copy_of
        or (previous and (previous.replacement_for or previous.copy_of or previous.change != "issue_po"))
    ):
        raise PurchaseConflict("outside_blanket")
    if previous and command.supplier_id != previous.supplier_id:
        raise PurchaseConflict("changed_supplier")
    if previous and previous.lines[0].split_award:
        allocation = _split_allocation(previous, command)
    sources = _sources(connection, command.lines)
    supplier = currency = None
    replacement = previous.replacement_for if previous else None
    prior = {line.part_number: line for line in previous.lines} if previous else {}
    items = []
    with localcontext() as ctx:
        ctx.prec = 60
        for item in command.lines:
            source = sources[item.request_id]
            if agreement:
                frozen = _agreed_item(agreement, item)
                offer = frozen.offer
                if not item.purchase_unit:
                    item = item.model_copy(update={"purchase_unit": frozen.purchase_unit})
            else:
                offer = _offer(source, item.part_number, command.supplier_id, item.reply_revision)
            company = next(v for v in source.suppliers if v.supplier_id == command.supplier_id)
            if supplier and company.name != supplier:
                raise PurchaseConflict("changed_supplier")
            if currency and currency != offer.currency:
                raise PurchaseConflict("mixed_currency")
            supplier, currency = company.name, offer.currency
            old = prior.get(item.part_number)
            current = _line(item, source, offer, old, command.delivery_date, allocation)
            # A deliberate save of an editable order refreshes the exact source link.
            # A release keeps the agreement's evidence and checks it again on submission.
            reference = frozen.catalog if agreement else selected_reference(catalog, current, company.name)
            if (
                not reference
                and not agreement
                and old
                and old.request_id == item.request_id
                and old.offer.revision == offer.revision
            ):
                reference = old.catalog
                # One retained break cannot prove the price for a new quantity.
                if reference and reference.price_tier and old.purchase_quantity != current.purchase_quantity:
                    reference = reference.model_copy(update={"price_tier": None})
            items.append(_bind_units(current, item, reference))
        if replacement:
            returned = next((i for i, line in enumerate(items) if line.part_number == replacement.part_number), None)
            if returned is None or items[returned].stock_unit != replacement.stock_unit:
                raise PurchaseConflict("invalid_return")
            items[returned] = items[returned].model_copy(update={"requested_quantity": replacement.stock_quantity})
    document = PurchaseDocument(
        **_header(command, items),
        release_of=parent,
        release_revision=approval,
        **_shipment(command, sources, items),
        copy_of=previous.copy_of if previous else parent or command.copy_of,
        replacement_for=replacement,
        change=previous.change if previous else "issue_po",
        change_reason=previous.change_reason if previous else "",
        supplier_name=supplier,
        currency=currency,
        lines=tuple(items),
    )
    if parent:
        _check_release(connection, document, command.order_id)
    if previous and allocation:
        _check_split_refresh(previous, document)
    return document


def verify_award(connection, document, order_id, catalog):
    verify_seller(document, catalog)
    if any(Decimal(item.offer.lot_charge or "0") > 0 for item in document.lines):
        raise PurchaseConflict("unsupported_lot_charge")
    if document.freight_review:
        raise PurchaseConflict("review_freight")
    if not document.ship_to or not document.terms or any(item.expected_date is None for item in document.lines):
        raise PurchaseConflict("incomplete_order")
    if document.release_of:
        # Agreement prices are binding through the last release date. A later
        # reply or expiration of the original RFQ cannot silently reprice it.
        _check_release(connection, document, order_id)
        return
    if document.blanket:
        check_agreement(connection, document, order_id)
    sources = _sources(connection, document.lines)
    for item in document.lines:
        offer = _offer(sources[item.request_id], item.part_number, document.supplier_id, item.offer.revision)
        if offer != item.offer:
            raise PurchaseConflict("stale_quote")

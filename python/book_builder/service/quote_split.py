"""Make two supplier-specific drafts for one exact RFQ line in one write transaction."""

from decimal import Decimal
from uuid import uuid4

from .purchase_catalog import CatalogQuery
from .purchase_repository import append_order, check_duplicates
from .purchase_terms import prepare_order
from .purchase_values import OrderLineSelection, PurchaseConflict, QuoteAllocation, SavePurchaseDraft
from .quote_batches import related_requests


def same_requirement(left, right):
    """A common part number alone cannot identify a build's requirement."""

    def schedule(line):
        return {need["need_by"]: Decimal(need["quantity"]) for need in line.get("needs", ())}

    return (
        left["part_number"] == right["part_number"]
        and left["stock_unit"] == right["stock_unit"]
        and Decimal(left["quantity"]) == Decimal(right["quantity"])
        and left.get("specification") == right.get("specification")
        and schedule(left) == schedule(right)
    )


def _shared_line(connection, first, second, part):
    if first == second:
        return True
    if second not in related_requests(connection, [first]).get(first, ()):
        return False
    rows = connection.execute(
        """SELECT item.value AS line FROM companion_service.quote_requests q
           CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS item(value)
           WHERE q.request_id IN (%s,%s) AND item.value->>'part_number'=%s""",
        (first, second, part),
    ).fetchall()
    return len(rows) == 2 and same_requirement(rows[0]["line"], rows[1]["line"])


def split_catalog(lookup, actor, command):
    """Resolve each seller independently before taking the same write lock as an ordinary award."""
    catalogs = {}
    for vendor in (command.supplier_id, command.split_award.second_supplier_id):
        if not vendor.lower().startswith("manual:"):
            catalogs[vendor] = lookup(actor, CatalogQuery(supplier_id=vendor, parts=(command.lines[0].part_number,)))
    generations = {item["generation_id"] for item in catalogs.values() if item}
    if len(generations) != 1:
        return None
    return {"generation_id": generations.pop(), "vendors": catalogs}


def save_split(connection, actor, command, key, digest, catalog):
    plan = command.split_award
    selected = command.lines[0]
    first, second = int(selected.request_id), int(plan.second_request_id)
    if not _shared_line(connection, first, second, selected.part_number):
        raise PurchaseConflict("stale_quote")

    # Never copy the first seller's instructions, references, terms or dates onto the second PO.
    other = SavePurchaseDraft(
        expected_context=command.expected_context,
        supplier_id=plan.second_supplier_id,
        freight_override=plan.second_freight,
        lines=(
            OrderLineSelection(
                part_number=selected.part_number,
                request_id=plan.second_request_id,
                reply_revision=plan.second_reply_revision,
            ),
        ),
    )
    allocation_id = uuid4()
    vendors = catalog["vendors"] if catalog else {}

    def prepare(draft, quantity):
        return prepare_order(
            connection,
            draft,
            catalog=vendors.get(draft.supplier_id),
            allocation=QuoteAllocation(allocation_id=allocation_id, stock_share=quantity),
        )

    left = prepare(command, plan.first_quantity)
    right = prepare(other, plan.second_quantity)
    a, b = left.lines[0], right.lines[0]
    if a.offer.specification != b.offer.specification:
        raise PurchaseConflict("stale_quote")
    if Decimal(plan.first_quantity) + Decimal(plan.second_quantity) != Decimal(a.requested_quantity):
        raise PurchaseConflict("invalid_order_quantity")
    for document in (left, right):
        check_duplicates(connection, document, None)
    companion = append_order(connection, actor, None, document=right, status="draft", action="create")
    return append_order(
        connection,
        actor,
        None,
        document=left,
        status="draft",
        action="create",
        key=key,
        digest=digest,
        evidence={"split_order_id": str(companion["order_id"])},
    )

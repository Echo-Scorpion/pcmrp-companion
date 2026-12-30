"""Check split repricing against immutable RFQ snapshots without a database or writer."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

import pytest

from book_builder.service import purchase_terms
from book_builder.service.purchase_terms import prepare_order, verify_award
from book_builder.service.purchase_values import PurchaseConflict, QuoteAllocation, SavePurchaseDraft
from book_builder.service.quote_values import QuoteDetail, QuoteSupplier, RequestedQuoteLine, priced_reply

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1001"}
VENDOR = QuoteSupplier(supplier_id="B", name="Second Supply")
PART = RequestedQuoteLine(part_number="007", description="Bracket", quantity="10", stock_unit="EA")
CATALOG = {
    "generation_id": "3",
    "result": {
        "007": {
            "status": "available",
            "stock_unit": "EA",
            "purchase_unit": "EA",
            "stock_per_purchase_unit": "1",
            "options": [VENDOR.model_dump() | {"selectable": True}],
        }
    },
}


def quote(revision, **terms):
    recorded = datetime(2026, 12, 1, tzinfo=UTC)
    values = {
        "price_basis": "unit",
        "units_per_pack": "1",
        "price": "12",
        "currency": "USD",
        "payment_terms": "Net 30",
        "lot_charge": "0",
        "discount_percent": "0",
        "tax_percent": "0",
        "freight": "17",
    }
    row = {
        "terms": json.dumps(values | terms),
        "part_number": PART.part_number,
        "supplier_id": VENDOR.supplier_id,
        "recorded_at": recorded,
        "revision": revision,
    }
    return QuoteDetail(
        request_id="24",
        created_at=recorded,
        suppliers=(VENDOR,),
        lines=(PART,),
        replies=(priced_reply(row, PART),),
        supplier_totals=(),
    )


def draft(revision, *, selected=None, **changes):
    selection = {"request_id": "24", "part_number": "007", "reply_revision": str(revision)}
    command = {
        "expected_context": CONTEXT,
        "supplier_id": "B",
        "ship_to": "Stores",
        "delivery_date": "2089-12-31",
        "freight_override": "5",
        "lines": [selection | (selected or {})],
    }
    if revision > 1:
        command.update(order_id="201", expected_revision="1")
    return SavePurchaseDraft.model_validate_json(json.dumps(command | changes))


@pytest.fixture
def share(monkeypatch):
    current = {24: quote(1)}
    monkeypatch.setattr(purchase_terms, "quote_detail", lambda _, number: current.get(number))
    allocation = QuoteAllocation(allocation_id=uuid4(), stock_share="4")
    original = prepare_order(None, draft(1), catalog=CATALOG, allocation=allocation)
    current[24] = quote(2, price="10", payment_terms="Net 15", discount_percent="10", tax_percent="5")
    return original, current


def test_reviewed_split_refresh_uses_only_this_quantity_and_shipment_and_rechecks_before_issue(share):
    original, current = share
    before = original.model_dump()
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        verify_award(None, original, "201", CATALOG)
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        prepare_order(None, draft(2, selected={"reply_revision": "1"}), original)
    edit = draft(2, selected={"purchase_quantity": "4", "purchase_unit": "EA"}, terms="Net 15")
    revised = prepare_order(None, edit, original, catalog=CATALOG)
    line = revised.lines[0]
    assert original.model_dump() == before
    assert line.split_award == original.lines[0].split_award and line.line_id == original.lines[0].line_id
    assert (line.request_id, line.part_number, line.requested_quantity) == ("24", "007", "10")
    assert (line.purchase_quantity, line.stock_quantity) == ("4", "4")
    assert line.offer == current[24].replies[0] and line.offer.order_units == "10"
    assert (revised.terms, revised.total, revised.freight) == ("Net 15", "36", "5")
    assert Decimal(revised.delivered_total) == Decimal("42.8")
    verify_award(None, revised, "201", CATALOG)
    current[24] = quote(3, price="11")
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        verify_award(None, revised, "201", CATALOG)
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        prepare_order(None, edit, original, catalog=CATALOG)


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"supplier_id": "A"}, "changed_supplier"),
        ({"selected": {"request_id": "23"}}, "invalid_order_transition"),
        ({"selected": {"part_number": "008"}}, "invalid_order_transition"),
        ({"selected": {"purchase_quantity": "10"}}, "invalid_order_quantity"),
        ({"selected": {"reply_revision": "3"}}, "stale_quote"),
        ({"freight_override": None}, "review_freight"),
        ({"blanket": True}, "invalid_order_transition"),
        ({"terms": "Net 30"}, "stale_quote"),
    ],
)
def test_refresh_cannot_reassign_the_share_or_retain_superseded_terms(share, changes, reason):
    original, _ = share
    with pytest.raises(PurchaseConflict, match=reason):
        prepare_order(None, draft(2, **changes), original, catalog=CATALOG)


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"minimum_units": "5"}, "invalid_order_quantity"),
        ({"price_basis": "pack", "units_per_pack": "2"}, "invalid_order_quantity"),
        ({"price_basis": "pack", "units_per_pack": "1"}, "invalid_order_unit"),
        ({"specification": {"document": "BRACKET", "revision": "D"}}, "stale_quote"),
        ({"currency": "EUR"}, "mixed_currency"),
        ({"valid_until": "2000-01-01"}, "expired_quote"),
    ],
)
def test_incompatible_refresh_fails_even_when_client_omits_purchase_quantity(share, changes, reason):
    original, current = share
    current[24] = quote(2, **changes)
    with pytest.raises(PurchaseConflict, match=reason):
        prepare_order(None, draft(2), original, catalog=CATALOG)


def test_refresh_requires_a_live_reply_and_an_unissued_leg(share):
    original, current = share
    for change in ("amend_po", "cancel_po"):
        issued = original.model_copy(update={"change": change})
        with pytest.raises(PurchaseConflict, match="invalid_order_transition"):
            prepare_order(None, draft(2), issued)
    current[24] = current[24].model_copy(update={"replies": ()})
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        prepare_order(None, draft(2), original)


@pytest.mark.parametrize("changed_size", ["2", "3.5"])
def test_split_refresh_keeps_the_existing_packs_and_their_actual_stock(share, changed_size):
    prior, current = share
    packs = {"price_basis": "pack", "units_per_pack": "3"}
    current[24] = quote(1, **packs)
    original = prepare_order(None, draft(1), allocation=prior.lines[0].split_award)
    current[24] = quote(2, **packs, price="21")
    revised = prepare_order(None, draft(2), original)
    line = revised.lines[0]
    assert line.split_award == prior.lines[0].split_award
    assert (line.purchase_quantity, line.stock_quantity, line.amount) == ("2", "6", "42")
    # Two packs still cover the share, but would now deliver either four or seven units.
    current[24] = quote(3, price_basis="pack", units_per_pack=changed_size)
    with pytest.raises(PurchaseConflict, match="invalid_order_quantity"):
        prepare_order(None, draft(3, selected={"purchase_quantity": "2"}), revised)


def test_withdrawn_supplier_terms_must_be_reviewed_before_submission(share):
    original, current = share
    current[24] = quote(2, payment_terms=None)
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        prepare_order(None, draft(2, terms=original.terms), original, catalog=CATALOG)
    blank = prepare_order(None, draft(2, terms=""), original, catalog=CATALOG)
    with pytest.raises(PurchaseConflict, match="incomplete_order"):
        verify_award(None, blank, "201", CATALOG)
    reviewed = prepare_order(None, draft(2, terms="COD"), original, catalog=CATALOG)
    assert reviewed.terms == "COD"
    verify_award(None, reviewed, "201", CATALOG)


def test_only_the_reviewed_exact_reply_can_be_issued(share):
    original, current = share
    latest = current[24]
    blocked = latest.replies[0].model_copy(update={"award_block": "specification"})
    current[24] = latest.model_copy(update={"replies": (blocked,)})
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        prepare_order(None, draft(2), original)
    current[24] = quote(10, price="11", payment_terms="Net 15")
    reviewed = prepare_order(None, draft(10), original, catalog=CATALOG)
    assert reviewed.terms == "Net 15"
    current[24] = quote(10, price="11", payment_terms="Net 45")
    with pytest.raises(PurchaseConflict, match="stale_quote"):
        verify_award(None, reviewed, "201", CATALOG)
    with pytest.raises(PurchaseConflict, match="invalid_order_transition"):
        prepare_order(None, draft(9), reviewed)

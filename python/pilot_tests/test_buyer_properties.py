"""Buyer invariants through the service models. No database, native posting or supplier contact."""

import json
from copy import deepcopy
from datetime import UTC, datetime
from decimal import Decimal
from fractions import Fraction
from itertools import permutations, product
from math import ceil
from uuid import UUID

import pytest

from book_builder.service import purchase_terms, quote_split
from book_builder.service.purchase_agreements import overview
from book_builder.service.purchase_catalog import selected_options
from book_builder.service.purchase_limits import PurchaseLimit, amount_problem
from book_builder.service.purchase_preflight import validate_native_order
from book_builder.service.purchase_terms import prepare_order, verify_award
from book_builder.service.purchase_values import PurchaseConflict, QuoteAllocation, SavePurchaseDraft
from book_builder.service.quote_values import (
    QuoteDetail,
    QuoteSupplier,
    RequestedQuoteLine,
    priced_reply,
    supplier_totals,
)

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1001"}
RECORDED = datetime(2026, 1, 1, tzinfo=UTC)
BASE = {
    "currency": "USD",
    "price_basis": "unit",
    "units_per_pack": "1",
    "price": "1",
    "discount_percent": "0",
    "tax_percent": "0",
    "freight": "0",
    "lot_charge": "0",
    "payment_terms": "Net 30",
}


def request(quantities, vendors, revision=1):
    lines = tuple(
        RequestedQuoteLine(part_number=part, description="Bracket", stock_unit="EA", quantity=quantity)
        for part, quantity in quantities.items()
    )
    replies = tuple(
        priced_reply(
            {
                "part_number": line.part_number,
                "terms": json.dumps(BASE | offers[line.part_number]),
                "revision": revision,
                "supplier_id": vendor,
                "recorded_at": RECORDED,
            },
            line,
        )
        for vendor, offers in vendors.items()
        for line in lines
    )
    return QuoteDetail(
        request_id="17",
        created_at=RECORDED,
        lines=lines,
        suppliers=tuple(QuoteSupplier(supplier_id=vendor, name=vendor + " Supply") for vendor in vendors),
        replies=replies,
        supplier_totals=supplier_totals(replies, len(lines)),
    )


def draft(vendor, parts, revision=1, **updates):
    body = {
        "expected_context": CONTEXT,
        "supplier_id": vendor,
        "ship_to": "Stores",
        "delivery_date": "2036-07-12",
        "lines": [{"part_number": part, "request_id": "17", "reply_revision": str(revision)} for part in parts],
    }
    return SavePurchaseDraft.model_validate_json(json.dumps(body | updates))


@pytest.fixture
def saved_requests(monkeypatch):
    # Substitute only the retained RFQ read. Pricing, draft validation and review run unchanged.
    monkeypatch.setattr(purchase_terms, "quote_detail", lambda records, number: records.get(number))
    return {}


def test_stock_requirements_price_whole_supplier_packs_and_shared_charges_once(saved_requests):
    # Work in rationals, independently of the decimal precision/rounding chosen in the service.
    for quantity, pack, minimum, discount, price in product(
        ("0.000001", "5.999999", "6", "6.000001", "31.125"),
        (None, "1", "2.5", "6"),
        (None, "3"),
        ("0", "17.05", "99.99", "100"),
        ("0.000001", "12.345678"),
    ):
        parts = {"A": quantity, "B": "2"}
        shared = {"freight": "3.50", "lot_charge": "4"}
        offer = shared | {
            "price": price,
            "price_basis": "pack" if pack else "unit",
            "units_per_pack": pack or "1",
            "minimum_units": minimum,
            "discount_percent": discount,
            "tax_percent": "7.125",
        }
        saved_requests[17] = rfq = request(parts, {"V": {"A": offer, "B": shared}})
        expected = Fraction(quantity)
        if pack:
            expected = ceil(expected / Fraction(pack))
        expected = max(expected, int(minimum or "0"))
        amount = expected * Fraction(price) * (1 - Fraction(discount) / 100)
        tax = amount * Fraction(7125, 100_000)
        delivered = amount + 2 + tax + Fraction("7.50")
        assert Fraction(rfq.replies[0].order_units) == expected
        assert Fraction(rfq.replies[0].quoted_total) == amount
        assert Fraction(rfq.supplier_totals[0].delivered_total) == delivered
        order = prepare_order(saved_requests, draft("V", reversed(parts)))
        assert Fraction(order.total) == amount + 2
        assert Fraction(order.tax) == tax
        assert Fraction(order.delivered_total) == delivered
        assert Fraction(order.lines[1].stock_quantity) == expected * Fraction(pack or "1")
        assert order.terms == "Net 30"


def test_basket_and_partial_award_never_infer_an_unconfirmed_charge(saved_requests):
    parts = {"A": "2", "B": "1"}
    for field, freight in product(("freight", "tax_percent", "lot_charge", "discount_percent"), ("0", "12")):
        offers = {"A": {"freight": freight}, "B": {"freight": freight, field: None}}
        saved_requests[17] = rfq = request(parts, {"V": offers})
        assert rfq.supplier_totals[0].delivered_total is None
        assert prepare_order(saved_requests, draft("V", parts)).delivered_total is None
        # The remaining reply is complete, but a shipment price was offered for both parts.
        partial = prepare_order(saved_requests, draft("V", ["A"]))
        assert partial.freight is None and partial.delivered_total is None
        assert partial.freight_review == (freight != "0")
        assert (
            amount_problem(PurchaseLimit(currency="USD", amount="999"), partial, Decimal(0)) == "approval_total_unknown"
        )
        for confirmed in ("0", "1.25"):
            revised = prepare_order(saved_requests, draft("V", ["A"], freight_override=confirmed), partial)
            assert Fraction(revised.delivered_total) == 2 + Fraction(confirmed)
            assert not revised.freight_review
            assert revised.lines[0].line_id == partial.lines[0].line_id
            assert partial.freight is None


def test_approval_compares_every_price_digit_in_the_delivered_total(saved_requests):
    # Valid quote inputs can produce 22 fractional places after discount and tax.
    # The first line is 1,000,002 less one trillionth. The others replace that
    # trillionth exactly, before tax. Even the smallest positive tax crosses the limit.
    parts = {"A": "1000000.999999", "B": "0.000001", "C": "0.000001"}
    command = draft("V", parts)
    for tax, extra in product(("0", "0.0001", "1", "100"), ("0", "0.01")):
        saved_requests[17] = request(
            parts,
            {
                "V": {
                    "A": {"price": "1.000001"},
                    "B": {"price": "0.000001", "discount_percent": "0.01"},
                    "C": {"price": "0.000001", "discount_percent": "99.99", "tax_percent": tax},
                }
            },
        )
        document = prepare_order(saved_requests, command)
        expected = 1_000_002 + Fraction(tax) / 10**18
        assert Fraction(document.delivered_total) == expected
        for cap in ("1000001.99", "1000002", "1000002.01", "1000002.02"):
            limit = PurchaseLimit(currency="USD", amount=cap)
            problem = "above_approval_limit" if expected + Fraction(extra) > Fraction(cap) else None
            assert amount_problem(limit, document, Decimal(extra)) == problem, (tax, extra, cap)


def snapshot(pack, purchase_unit="BOX"):
    # All options deliberately share a name. Only the selected ID should supply an item and price ladder.
    return {
        "generation_id": "synthetic-1",
        "result": {
            "A": {
                "status": "available",
                "stock_unit": "EA",
                "purchase_unit": purchase_unit,
                "stock_per_purchase_unit": str(pack),
                "options": [
                    {
                        "supplier_id": vendor,
                        "name": "V Supply",
                        "selectable": True,
                        "vendor_part_number": vendor + "-STORE",
                        "price_breaks": [
                            {
                                "minimum_purchase": str(threshold),
                                "minimum_stock": str(threshold * pack),
                                "price_per_stock_unit": str(base - threshold),
                            }
                            for threshold in (0, 2, 5)
                        ],
                    }
                    for vendor, base in [("OTHER", 90), ("V", 10)]
                ],
            }
        },
    }


def test_quote_price_survives_competing_catalogs_and_master_changes_gate_submission(saved_requests):
    for pack, count in product((1, 3, 12), (1, 2, 4, 5, 6)):
        offer = {"price_basis": "pack", "price": "12.75", "units_per_pack": str(pack)}
        saved_requests[17] = request({"A": str(pack * count)}, {"V": {"A": offer}})
        catalog = snapshot(pack)
        terms = catalog["result"]["A"]
        command = draft("V", ["A"])
        document = prepare_order(saved_requests, command, catalog=catalog)
        line = document.lines[0]
        assert line.catalog.vendor_part_number == "V-STORE"
        assert line.purchase_unit == "BOX"
        assert Fraction(line.amount) == count * Fraction("12.75")
        expected = 10 if count == 1 else 8 if count < 5 else 5
        assert int(line.catalog.price_tier.price_per_stock_unit) == expected
        original = document.model_dump_json()

        # A competitor changing price or position can never alter the retained evidence.
        terms["options"][0]["price_breaks"][0]["price_per_stock_unit"] = "0.01"
        terms["options"].reverse()
        assert [option["supplier_id"] for option in selected_options(terms, "V")["options"]] == ["V"]
        verify_award(saved_requests, document, "1", catalog)
        revised = prepare_order(saved_requests, command, document, catalog=catalog)
        assert revised.lines[0] == line
        for field, value in (("vendor_part_number", "Other"), ("name", "Renamed"), ("selectable", False)):
            changed = deepcopy(catalog)
            changed["result"]["A"]["options"][0][field] = value
            with pytest.raises(PurchaseConflict, match="supplier_unavailable"):
                verify_award(saved_requests, document, "1", changed)
        for field, value in (("purchase_unit", "ROLL"), ("stock_per_purchase_unit", str(pack + 1))):
            changed = snapshot(pack)
            changed["result"]["A"][field] = value
            with pytest.raises(PurchaseConflict, match="supplier_units"):
                verify_award(saved_requests, document, "1", changed)
        terms["options"].append(deepcopy(terms["options"][0]))
        with pytest.raises(PurchaseConflict, match="supplier_unavailable"):
            verify_award(saved_requests, document, "1", catalog)
        assert document.model_dump_json() == original


def test_split_pair_conserves_requested_stock_and_keeps_independent_supplier_terms(monkeypatch, saved_requests):
    # Capture only the documents handed to the persistence boundary, never use a live transaction.
    writes = []

    def record(_connection, _actor, _order, **values):
        writes.append(values)
        return {"order_id": len(writes)}

    monkeypatch.setattr(quote_split, "check_duplicates", lambda *_: None)
    monkeypatch.setattr(quote_split, "append_order", record)
    for share, delta, pack in product(range(1, 10), (-1, 0, 1), (1, 3, 5)):
        other = 10 - share + delta
        if other < 1:
            continue
        writes.clear()
        saved_requests[17] = request(
            {"A": "10"},
            {
                "V": {"A": {"price": "3", "minimum_units": "4", "freight": "80"}},
                "Y": {
                    "A": {"price_basis": "pack", "units_per_pack": str(pack), "price": "12", "payment_terms": "Net 10"}
                },
            },
        )
        command = draft(
            "V",
            ["A"],
            freight_override="3",
            notes="Left only",
            split_award={
                "first_quantity": str(share),
                "second_quantity": str(other),
                "second_supplier_id": "Y",
                "second_request_id": "17",
                "second_reply_revision": "1",
                "second_freight": "5",
            },
        )
        if delta:
            with pytest.raises(PurchaseConflict, match="invalid_order_quantity"):
                quote_split.save_split(saved_requests, None, command, None, None, None)
            assert writes == []
            continue
        quote_split.save_split(saved_requests, None, command, None, None, None)
        right, left = writes
        assert left["evidence"] == {"split_order_id": "1"}
        a, b = left["document"], right["document"]
        assert (a.supplier_id, a.terms, a.notes, a.freight) == ("V", "Net 30", "Left only", "3")
        assert (b.supplier_id, b.terms, b.notes, b.freight) == ("Y", "Net 10", "", "5")
        assert a.lines[0].split_award.allocation_id == b.lines[0].split_award.allocation_id
        assert int(a.lines[0].split_award.stock_share) == share
        assert int(b.lines[0].split_award.stock_share) == other
        packs = ceil(Fraction(other, pack))
        assert int(a.lines[0].stock_quantity) == max(4, share)
        assert int(b.lines[0].stock_quantity) == packs * pack
        assert Fraction(a.delivered_total) == 3 * max(4, share) + 3
        assert Fraction(b.delivered_total) == 12 * packs + 5


def test_repricing_a_split_never_changes_its_awarded_units_or_earlier_evidence(saved_requests):
    for pack, share in product((1, 3, 5), (1, 4, 6)):
        offer = {"price_basis": "pack", "units_per_pack": str(pack), "price": "10"}
        allocation = QuoteAllocation(allocation_id=UUID(int=1), stock_share=str(share))
        saved_requests[17] = request({"A": "10"}, {"V": {"A": offer}})
        catalog = snapshot(pack)
        old = prepare_order(
            saved_requests, draft("V", ["A"], freight_override="4"), allocation=allocation, catalog=catalog
        )
        frozen = old.model_dump_json()
        saved_requests[17] = request({"A": "10"}, {"V": {"A": offer | {"price": "9", "payment_terms": "Net 14"}}}, 2)
        newer = draft("V", ["A"], revision=2, freight_override="4", terms="Net 14", order_id="1", expected_revision="1")
        with pytest.raises(PurchaseConflict, match="stale_quote"):
            verify_award(saved_requests, old, "1", catalog)
        revised = prepare_order(saved_requests, newer, old, catalog=catalog)
        verify_award(saved_requests, revised, "1", catalog)
        assert revised.lines[0].line_id == old.lines[0].line_id
        assert revised.lines[0].split_award == allocation
        assert revised.lines[0].purchase_unit == old.lines[0].purchase_unit
        assert Fraction(revised.delivered_total) == ceil(Fraction(share, pack)) * 9 + 4
        with pytest.raises(PurchaseConflict, match="invalid_order_unit"):
            prepare_order(saved_requests, newer, old, catalog=snapshot(pack, "ROLL"))
        assert old.model_dump_json() == frozen


def test_order_review_only_passes_exact_stock_prices_and_supported_purchase_currency(saved_requests):
    # A single pack costs its quoted gross. Both per-stock prices must have integer millionths.
    limit = 10_000_000
    for size, price, discount in product(
        ("0.000001", "0.001", "0.5", "1", "3", "6", "9999999.999", "10000000"),
        ("0", "0.000001", "0.000003", "1", "2.375", "9", "9999999.999999", "10000000"),
        ("0", "0.01", "25", "100"),
    ):
        terms = {"price_basis": "pack", "price": price, "units_per_pack": size, "discount_percent": discount}
        saved_requests[17] = request({"A": size}, {"V": {"A": terms}})
        reviewed = prepare_order(saved_requests, draft("V", ["A"]))
        ratio = Fraction(size)
        gross = Fraction(price) / ratio
        net = gross * (1 - Fraction(discount) / 100)
        problem = None
        if ratio >= limit or (ratio * 1000).denominator != 1:
            problem = "invalid_order_quantity"
        elif max(Fraction(price), gross) >= limit or any((cost * 1_000_000).denominator != 1 for cost in (gross, net)):
            problem = "invalid_order_unit"
        for operation in ("issue_po", "amend_po"):
            if problem:
                with pytest.raises(PurchaseConflict, match=problem):
                    validate_native_order(reviewed, operation)
            else:
                validate_native_order(reviewed, operation)
    for currency in ("EUR", "CAD"):
        saved_requests[17] = request({"A": "3"}, {"V": {"A": {"currency": currency}}})
        reviewed = prepare_order(saved_requests, draft("V", ["A"]))
        for operation in ("issue_po", "amend_po"):
            with pytest.raises(PurchaseConflict, match="unsupported_order_currency"):
                validate_native_order(reviewed, operation)
        assert reviewed.currency == currency


def test_only_identical_build_requirements_can_share_a_split_across_requests():
    dates = ("2030-02-03", "2030-02-04", "2030-03-31")
    for amounts in product((1, 2), repeat=3):
        needs = [{"need_by": day, "quantity": str(count)} for day, count in zip(dates, amounts, strict=True)]
        original = {
            "part_number": "A",
            "stock_unit": "EA",
            "quantity": "10",
            "specification": {"document": "FRAME", "revision": "A"},
            "needs": needs,
        }
        for order in permutations(needs):
            other = original | {"quantity": "10.00", "needs": [n | {"quantity": n["quantity"] + ".0"} for n in order]}
            assert quote_split.same_requirement(original, other)
            for change in (
                {"part_number": "B"},
                {"stock_unit": "FT"},
                {"quantity": "10.000001"},
                {"specification": {"document": "FRAME", "revision": "B"}},
                {"needs": order[:2]},
                {"needs": [order[0] | {"need_by": "2030-04-01"}, *order[1:]]},
                {"needs": [order[0] | {"quantity": "1.5"}, *order[1:]]},
            ):
                assert not quote_split.same_requirement(original, other | change)


def test_pending_blanket_changes_cannot_free_capacity_or_count_a_release_twice(saved_requests):
    quantities = (1, 3, 5)
    docs = {}
    for count in (*quantities, 20):
        saved_requests[17] = request({"A": str(count)}, {"V": {"A": {}}})
        docs[count] = prepare_order(saved_requests, draft("V", ["A"], blanket=count == 20))
    agreement = docs[20]
    # One independent posted release has already consumed three. A second
    # proposed reduction cannot restore availability until the change posts.
    fixed = ("open", docs[3], docs[3], ())
    for old, proposed in product((0, *quantities), quantities):
        for phase in ("draft", "submitted", "approved", "sending", "uncertain"):
            release = (phase, docs[proposed], docs.get(old), ())
            for releases in ([fixed, release], [release, fixed]):
                scope = overview(agreement, releases)
                assert (scope.release_count, scope.pending_count) == (2, 1)
                row = scope.balances[0]
                assert int(row.committed) == 3 + old
                assert int(row.remaining) == 17 - max(old, proposed)
                assert int(row.committed) + int(row.reserved) + int(row.remaining) == 20
        posted = overview(agreement, [fixed, ("open", docs[proposed], docs[proposed], ())])
        assert int(posted.balances[0].remaining) == 17 - proposed
        assert int(posted.balances[0].reserved) == 0

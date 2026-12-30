"""Receiver freight properties. Cents are counted independently of the decimal wire values."""

from itertools import combinations, permutations, product
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service.purchase_freight import compare_freight, freight_summary, recovered_freight, shipment_freight
from book_builder.service.purchase_receipts import check_amendment
from book_builder.service.purchase_values import AdditionalFreight, FreightInvoice, PurchaseConflict
from tests.test_replacement_delivery import movement


def _money(cents):
    return f"{cents // 100}.{cents % 100:02}"


def _order(approved, events=(), invoices=()):
    document = SimpleNamespace(freight=approved)
    return SimpleNamespace(
        status="partial" if events else "open",
        revision="8",
        receipts=events,
        freight_summary=freight_summary(document, events, invoices),
    )


def _request(slip, extra=0, reviewed=0):
    fee = AdditionalFreight(amount=_money(extra), reviewed_shipment_total=_money(reviewed)) if extra else None
    return SimpleNamespace(receipt=SimpleNamespace(packing_slip=slip), extra_freight=fee)


def test_receiver_freight_limit_does_not_depend_on_how_the_same_total_was_split():
    for cents in (99_998, 99_999, 100_000, 100_001):
        for extra in (0, 1, cents // 2, cents):
            order = _order(_money(cents - extra))
            command = _request("PS-1", extra, cents)
            if cents <= 99_999:
                assert shipment_freight(order, command)["charge"] == _money(cents)
            else:
                with pytest.raises(PurchaseConflict, match="shipment_freight_changed"):
                    shipment_freight(order, command)


def test_ambiguous_receiver_freight_never_takes_the_last_charge_or_masks_missing_history():
    # Both rows identify the same Receiver. A dict keyed by number used to silently discard one.
    for first, last in ((None, "0.00"), ("0.00", None), ("8.00", "0.00"), ("0.00", "8.00")):
        events = [movement("receive_po", "Stores", "1", freight_charged=value) for value in (first, last)]
        order = _order("8.00", events)
        invoice = FreightInvoice(reference="BILL-1", receivers=("000079",), amount="8.00")
        with pytest.raises(PurchaseConflict, match="unverified_freight"):
            compare_freight(order, invoice)
        with pytest.raises(PurchaseConflict, match="unverified_freight"):
            recovered_freight(order, {"000079": "8.00"})
        assert order.freight_summary.remaining is None


def test_every_arrival_order_consumes_approved_freight_once_and_movement_never_rebills():
    for initial, sequence in product((None, 0, 1, 800, 99_990), permutations(range(3))):
        approved = _money(initial) if initial is not None else None
        events = []
        for index, line in enumerate(sequence):
            order = _order(approved, events)
            slip = f"PS-{line}"
            number = f"{line + 1:06}"
            expected = (initial or 0) if index == 0 else 0
            assert shipment_freight(order, _request(slip))["charge"] == _money(expected)
            # The second shipment alone has an approved extra 25 cents.
            fee = 25 if index == 1 else 0
            if fee:
                with pytest.raises(PurchaseConflict, match="shipment_freight_changed"):
                    shipment_freight(order, _request(slip, fee, expected + fee + 1))
            charged = shipment_freight(order, _request(slip, fee, expected + fee))
            assert charged["charge"] == _money(expected + fee)
            receipt = movement(
                "receive_po",
                "Hold",
                "3",
                receiver_number=number,
                packing_slip=slip,
                line_id=f"00000000-0000-4000-8000-{line + 1:012}",
                freight_charged=charged["charge"],
                extra_freight=charged.get("extra"),
            )
            events.append(receipt)
            after = _order(approved, events)
            assert after.freight_summary.approved == approved
            assert after.freight_summary.assigned == _money((initial or 0) + (25 if index else 0))
            assert after.freight_summary.remaining == "0.00"
            with pytest.raises(PurchaseConflict, match="shipment_freight_changed"):
                shipment_freight(after, _request(slip.lower(), 1, 1))
            for action, target in (
                ("correct_receipt", "Hold"),
                ("accept_receipt", "Stores"),
                ("reject_receipt", "Return"),
            ):
                events.append(
                    movement(
                        action, target, "1", line_id=str(receipt.line_id), receiver_number=number, packing_slip=slip
                    )
                )
                assert _order(approved, events).freight_summary == after.freight_summary


def test_invoice_receiver_subsets_ignore_unrelated_charges_and_require_an_explicit_supersession():
    cents = {"000079": 800, "000080": 0, "000081": 25}
    events = [
        movement(
            "receive_po",
            "Stores",
            "1",
            receiver_number=number,
            freight_charged=_money(fee),
            packing_slip=f"S-{number}",
            extra_freight="0.25" if fee == 25 else None,
        )
        for number, fee in cents.items()
    ]
    for size in range(1, 4):
        for subset in combinations(cents, size):
            expected = sum(cents[n] for n in subset)
            first = FreightInvoice(reference="BILL-1", receivers=subset, amount=_money(expected + 1))
            saved = compare_freight(_order("8.00", events), first)
            assert (saved.assigned, saved.difference) == (_money(expected), "0.01")
            current = _order("8.00", events, (saved,))
            current.revision = saved.revision
            for number in cents:
                another = FreightInvoice(reference="BILL-2", receivers=(number,), amount="0.00")
                if number in subset:
                    with pytest.raises(PurchaseConflict, match="invoice_receivers"):
                        compare_freight(current, another)
                else:
                    assert compare_freight(current, another).assigned == _money(cents[number])
            for stale in (None, "1"):
                with pytest.raises(PurchaseConflict, match="invoice_receivers"):
                    compare_freight(current, first.model_copy(update={"supersedes": stale}))
            correction = first.model_copy(
                update={"receivers": tuple(reversed(subset)), "amount": _money(expected), "supersedes": saved.revision}
            )
            corrected = compare_freight(current, correction)
            assert corrected.difference == "0.00" and corrected.revision != saved.revision
            assert current.freight_summary.invoices == (saved,)
            assert current.freight_summary.assigned == "8.25"


def test_invoice_correction_releases_only_its_own_receivers_and_reference():
    cents = {"000079": 800, "000080": 0, "000081": 25, "000082": 0}
    events = [
        movement(
            "receive_po",
            "Stores",
            "1",
            receiver_number=number,
            freight_charged=_money(fee),
            packing_slip=f"S-{number}",
            extra_freight="0.25" if fee == 25 else None,
        )
        for number, fee in cents.items()
    ]
    # Three independent bills, one spare Receiver. Losing even a zero-charge reservation is a conflict.
    owners = {"000079": "BILL-A", "000080": "BILL-B", "000081": "BILL-C"}
    for sequence in permutations(owners):
        order = _order("8.00", events)
        revisions = {}
        for number in sequence:
            bill = FreightInvoice(reference=owners[number], receivers=(number,), amount=_money(cents[number]))
            saved = compare_freight(order, bill)
            revisions[number] = saved.revision
            order = _order("8.00", events, (*order.freight_summary.invoices, saved))
            order.revision = saved.revision
        original = order.freight_summary.model_copy(deep=True)
        for target, size in product(owners, range(1, len(cents) + 1)):
            reserved = owners.keys() - {target}
            for subset in combinations(cents, size):
                total = sum(cents[n] for n in subset)
                for reference in (*owners.values(), "CREDIT"):
                    correction = FreightInvoice(
                        reference=reference.lower(),
                        receivers=subset,
                        amount=_money(total),
                        supersedes=revisions[target],
                    )
                    if reserved.intersection(subset) or reference in {owners[n] for n in reserved}:
                        with pytest.raises(PurchaseConflict, match="invoice_receivers"):
                            compare_freight(order, correction)
                    else:
                        updated = compare_freight(order, correction)
                        assert (updated.assigned, updated.difference) == (_money(total), "0.00")
                        assert updated.supersedes == revisions[target] and updated.revision not in revisions.values()
                    assert order.freight_summary == original


def test_historical_freight_requires_the_exact_receiver_set_and_preserves_every_known_charge():
    charges = {"000079": "8.00", "000080": "0.00", "000081": "0.01"}
    for mask in range(1, 8):
        events = [
            movement(
                "receive_po",
                "Stores",
                "1",
                receiver_number=number,
                freight_charged=None if mask & (1 << index) else charge,
            )
            for index, (number, charge) in enumerate(charges.items())
        ]
        order = _order("8.01", events)
        assert order.freight_summary.assigned is None and order.freight_summary.remaining is None
        with pytest.raises(PurchaseConflict, match="unverified_freight"):
            shipment_freight(order, _request("NEXT"))
        assert recovered_freight(order, charges) == {"receiver_freight": charges}
        for index, number in enumerate(charges):
            missing = dict(charges)
            del missing[number]
            invalid = [missing, charges | {"000088": "1.00"}, charges | {number: "0.001"}]
            if not mask & (1 << index):
                invalid.append(charges | {number: "7.99"})
            for proposed in invalid:
                with pytest.raises(PurchaseConflict, match="unverified_freight"):
                    recovered_freight(order, proposed)


def test_received_freight_survives_unrelated_line_changes_and_unknown_is_not_zero():
    entry = movement("receive_po", "Stores", "1")
    received = SimpleNamespace(line_id=entry.line_id, stock_quantity="5", stock_unit="EA", units_per_purchase="1")
    other = SimpleNamespace(line_id=UUID(int=2), stock_quantity="9")
    amounts = (None, "0", "0.00", "0.01", "8", "8.00")
    for approved, proposed, swapped in product(amounts, amounts, (True, False)):
        doc = SimpleNamespace(change="amend_po", lines=[other, received], freight=approved)
        replacement = SimpleNamespace(lines=[received, other] if swapped else doc.lines, freight=proposed)
        order = SimpleNamespace(status="draft", receipts=(entry,), issued_document=doc, document=doc)
        if approved == proposed or {approved, proposed} in ({"0", "0.00"}, {"8", "8.00"}):
            check_amendment(order, replacement)
        else:
            with pytest.raises(PurchaseConflict, match="received_freight"):
                check_amendment(order, replacement)
        assert order.issued_document.freight == approved

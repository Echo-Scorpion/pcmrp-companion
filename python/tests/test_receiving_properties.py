"""Check Companion's receipt ledger with independent pieces and rational purchase units."""

from decimal import Decimal
from fractions import Fraction
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service.purchase_receipts import balances, fulfillment_state, validate_receipt
from book_builder.service.purchase_values import PurchaseConflict
from tests.test_replacement_delivery import movement

HELD = movement("receive_po", "Hold", "1", posted_revision="6")
DISPOSITIONS = (("accept_receipt", "Stores"), ("reject_receipt", "Return"), ("correct_receipt", "Hold"))


def _document(quantity, ratio="1"):
    line = SimpleNamespace(line_id=HELD.line_id, stock_quantity=str(quantity), units_per_purchase=ratio)
    return SimpleNamespace(lines=[line])


def test_dispositions_cannot_draw_from_a_missing_or_smaller_receiver():
    """A release alone used to create usable stock when the PO had enough headroom."""
    for operation, destination in DISPOSITIONS:
        for held in range(3):
            source = (HELD.model_copy(update={"stock_quantity": str(held)}),) if held else ()
            other = movement("receive_po", "Hold", "3", receiver_number="000080", packing_slip="S-2")
            excess = movement(operation, destination, str(held + 1))
            for events in ((*source, excess), (*source, other, excess), (excess, *source, other)):
                with pytest.raises(PurchaseConflict, match="invalid_inspection"):
                    balances(_document(10), events)


def _project(doc, events, pieces):
    result = balances(doc, events)
    line = result[0]
    # The oracle gives each physical piece exactly one current location.
    for field, location in (
        ("usable_quantity", "Stores"),
        ("held_quantity", "Hold"),
        ("rejected_quantity", "Return"),
        ("open_quantity", "open"),
    ):
        assert Decimal(getattr(line, field)) == pieces.count(location)
    assert [(item.receiver_number, int(item.quantity)) for item in line.holds] == (
        [(HELD.receiver_number, pieces.count("Hold"))] if "Hold" in pieces else []
    )
    state = "received" if "open" not in pieces and "Hold" not in pieces else "partial"
    if all(place == "open" for place in pieces):
        state = "open"
    assert fulfillment_state(result) == state
    return SimpleNamespace(document=doc, receipts=events, po_number="002071", status=state, balances=result)


def _command(event):
    return SimpleNamespace(action=event.operation, receipt=event, reason="Verified", inspection_revision=None)


def test_piece_destinations_conserve_each_prefix_and_only_a_correction_reopens_the_order():
    for size in range(1, 5):
        for direct, pending, corrected in product((0, 2), (0, 1), range(size)):
            for released in range(size - corrected + 1):
                for returned in range(size - corrected - released + 1):
                    for reverse in (False, True) if released and returned else (False,):
                        pieces = ["open"] * (size + direct + pending)
                        document = _document(len(pieces))
                        events = []
                        order = _project(document, events, pieces)
                        release = ("accept_receipt", "Stores", released)
                        reject = ("reject_receipt", "Return", returned)
                        steps = [
                            ("receive_po", "Stores", direct),
                            ("receive_po", "Hold", size),
                            ("correct_receipt", "Hold", corrected),
                            *((reject, release) if reverse else (release, reject)),
                        ]
                        for operation, area, count in steps:
                            if not count:
                                continue
                            event = movement(operation, area, str(count))
                            arriving = operation == "receive_po"
                            if arriving and area == "Stores":
                                event = event.model_copy(update={"receiver_number": "000080", "packing_slip": "S-2"})
                            request = event.model_copy(update={"receiver_number": None}) if arriving else event
                            validate_receipt(order, _command(request))
                            for _ in range(count):
                                index = pieces.index("open" if arriving else "Hold")
                                pieces[index] = "open" if operation == "correct_receipt" else area
                            events.append(event)
                            order = _project(document, events, pieces)


def test_stock_and_purchase_thousandths_are_independent_except_on_release():
    amounts = (
        "0.0001",
        "0.001",
        "0.002",
        "0.003",
        "0.006",
        "0.032",
        "1",
        "1249999.999",
        "1250000",
        "9999999.999",
        "10000000",
    )
    operations = (("receive_po", "Stores"), *DISPOSITIONS)
    for ratio, (operation, area), quantity in product(("0.125", "1", "1.5", "1.75", "3", "6.4"), operations, amounts):
        # Give the request enough headroom so the unit guard is the only limiting factor.
        doc = _document(20_000_000, ratio)
        events = [] if operation == "receive_po" else [HELD.model_copy(update={"stock_quantity": "20000000"})]
        order = SimpleNamespace(
            document=doc, receipts=events, po_number="002071", status="partial", balances=balances(doc, events)
        )
        request = movement(operation, area, quantity)
        if operation == "receive_po":
            request = request.model_copy(update={"receiver_number": None})
        units = [Fraction(quantity)]
        if operation != "accept_receipt":
            units.append(Fraction(quantity) / Fraction(ratio))
        if all((value * 1000).denominator == 1 and value < 10_000_000 for value in units):
            validate_receipt(order, _command(request))
        else:
            with pytest.raises(PurchaseConflict, match="invalid_receipt_unit"):
                validate_receipt(order, _command(request))

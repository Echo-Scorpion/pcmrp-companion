"""A readable label reference identifies a frozen Receiver plan, never stock authority."""

import pytest

from book_builder.service.purchase_values import PurchaseConflict
from tests.test_receipt_reviews import IDENTITY, INSPECT, _order, _record
from tests.test_replacement_delivery import movement


def _labels(*boxes, recounted=False):
    return IDENTITY | dict(
        kind="labels", recounted=recounted, boxes=[{"area": area, "quantity": count} for area, count in boxes]
    )


def test_label_set_totals_use_the_selected_receiver_and_current_destination():
    original = _order()
    labels = _labels(("Hold", "12"), ("Hold", "8"))
    proof = _record(original, labels)
    assert proof.review.boxes[1].quantity == "8"
    assert original.balances[0].held_quantity == "20" and original.balances[0].usable_quantity == "0"
    for proposal in (
        _labels(("Hold", "19")),
        _labels(("Stores", "20")),
        _labels(("Hold", "19.9999"), ("Hold", "0.0001")),
        labels | {"posted_revision": "5"},
        labels | {"receiver_number": "000001"},
    ):
        with pytest.raises(PurchaseConflict):
            _record(original, proposal)
    after = _order(reviews=[proof])
    with pytest.raises(PurchaseConflict, match="label_recount"):
        _record(after, labels, "8")
    _record(after, labels | {"recounted": True}, "8")


def test_recount_after_release_cannot_reuse_the_old_destination_or_relabel_returned_units():
    approved = _record(_order(), INSPECT)
    released = movement("accept_receipt", "Stores", "12", posted_revision="9", inspection_revision="7")
    returned = movement(
        "reject_receipt", "Return", "2", posted_revision="11", inspection_revision="7", debit_number="000911"
    )
    order = _order(released, returned, reviews=[approved])
    with pytest.raises(PurchaseConflict, match="label_recount"):
        _record(order, _labels(("Hold", "6")), "12")
    with pytest.raises(PurchaseConflict):
        _record(order, _labels(("Hold", "8"), ("Stores", "12"), recounted=True), "12")
    _record(order, _labels(("Hold", "6"), ("Stores", "12"), recounted=True), "12")
    _record(order, _labels(("Stores", "12"), recounted=True), "12")
    order.pending_operation = "correct_receipt"
    with pytest.raises(PurchaseConflict):
        _record(order, _labels(("Stores", "12"), recounted=True), "12")


def test_label_set_rejects_ambiguous_release_history_even_when_destination_totals_match():
    release = movement("accept_receipt", "Stores", "12", posted_revision="8")
    for fields in ({"area": "Hold"}, {"posted_revision": None}, {"posted_revision": "6"}):
        order = _order(release.model_copy(update=fields))
        with pytest.raises(PurchaseConflict, match="invalid_receipt_review"):
            _record(order, _labels(("Stores", "12"), recounted=True), "9")

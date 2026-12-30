"""Exact stock quantities at the bin, independent of deliveries and orders."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.lean_kanban import KanbanCard, RefillEvent, next_refill
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_lean_rules import CONTEXT, refill

CARD = KanbanCard(
    card_id="CELL4",
    part_number="Clip",
    source_kind="buy",
    source="Supplier",
    area="Line",
    bin="Left",
    second_bin="Right",
    stock_unit="EA",
    trigger="5",
    refill="20",
    order_quantity="2",
    order_unit="BOX",
)


def place(event, amount, unit="EA"):
    return refill("refill", event, placed_quantity=amount, stock_unit=unit)


def test_partial_reorder_supply_change_and_final_placement_keep_one_requested_amount():
    start = next_refill(refill("request"), None, card=CARD)
    first = next_refill(place("1", "12"), start, card=CARD)
    assert (first.state, first.placed_quantity, first.placed_total, first.remaining_quantity) == (
        "requested",
        "12",
        "12",
        "8",
    )
    assert next_refill(refill("request"), first, card=CARD) == first
    ordered = next_refill(refill("reorder", "2", reference="PO 40"), first, card=CARD)
    changed = next_refill(refill("update_supply", "3", reference="PO 40 L3"), ordered, card=CARD)
    for current in (ordered, changed):
        assert current.state == "reordered" and current.placed_quantity is None
        assert current.placed_total == "12" and current.remaining_quantity == "8"
    partial = next_refill(place("4", "1"), changed, card=CARD)
    assert partial.state == "reordered" and not partial.supply_updated and partial.remaining_quantity == "7"
    done = next_refill(refill("refill", "5"), partial, card=CARD)
    assert (done.state, done.placed_quantity, done.placed_total, done.remaining_quantity) == (
        "refilled",
        "7",
        "20",
        "0",
    )
    assert done.reference == "PO 40 L3" and done.request == start.request == "1"
    again = next_refill(refill("request", "6"), done, card=CARD)
    assert (again.request, again.placed_total, again.remaining_quantity) == ("7", "0", "20")


def test_exact_fractional_placement_has_no_rounding_and_cancellation_retains_evidence():
    card = CARD.model_copy(update={"stock_unit": "kg", "refill": "0.301"})
    start = next_refill(refill("request"), None, card=card)
    first = next_refill(place("1", "0.100", "kg"), start, card=card)
    second = next_refill(place("2", "0.2", "kg"), first, card=card)
    assert second.placed_total == "0.3" and second.remaining_quantity == "0.001"
    stopped = next_refill(refill("cancel", "3", reason="Bin retired"), second, card=card)
    assert stopped.state == "cancelled" and stopped.placed_total == "0.3" and stopped.remaining_quantity == "0.001"
    assert stopped.placed_quantity is None and stopped.reason == "Bin retired"
    assert next_refill(place("3", "0.001", "kg"), second, card=card).state == "refilled"
    with pytest.raises(LeanConflict, match="lean_transition"):
        next_refill(place("4", "0.001", "kg"), stopped, card=card)


@pytest.mark.parametrize(
    "fields",
    [
        {"placed_quantity": "1"},
        {"stock_unit": "EA"},
        {"placed_quantity": None, "stock_unit": None},
        *(
            {"placed_quantity": value, "stock_unit": "EA"}
            for value in ("0", "0.000", "-1", "1.0001", "1e2", "1,000", "", 1)
        ),
    ],
)
def test_explicit_bad_quantity_never_becomes_the_all_placed_shortcut(fields):
    with pytest.raises(ValidationError):
        refill("refill", "1", **fields)


def test_no_excess_conversions_or_mutation_of_another_action():
    start = next_refill(refill("request"), None, card=CARD)
    first = next_refill(place("1", "12"), start, card=CARD)
    for invalid in [place("2", "8.001"), place("2", "1", "BOX"), place("2", "1", "ea")]:
        with pytest.raises(LeanConflict, match="kanban_quantity"):
            next_refill(invalid, first, card=CARD)
    with pytest.raises(LeanConflict, match="stale_lean"):
        next_refill(place("1", "1"), first, card=CARD)
    for action in ("request", "reorder", "cancel", "update_supply"):
        with pytest.raises(ValidationError):
            refill(action, "1", placed_quantity="12", stock_unit="EA")
    with pytest.raises(ValidationError):
        RefillEvent.model_validate_json(json.dumps(first.model_dump(mode="json") | {"remaining_quantity": "9"}))


def test_original_command_bytes_and_old_events_still_work():
    command = refill("refill", "1")
    assert command.model_dump_json() == json.dumps(
        dict(
            expected_context=CONTEXT,
            card_id="CELL4",
            version="2",
            expected_event="1",
            action="refill",
            reference=None,
            expected_date=None,
            reason=None,
        ),
        separators=(",", ":"),
    )
    old = dict(event="1", request="1", state="requested", reference=None, expected_date=None, reason=None)
    original = RefillEvent.model_validate(old)
    assert not original.placed_quantity and original.placed_total is None
    assert next_refill(place("1", "12"), original, card=CARD).remaining_quantity == "8"
    assert next_refill(command, original, card=CARD).placed_quantity == "20"

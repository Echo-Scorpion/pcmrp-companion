"""Focused print event transitions with synthetic card state. No printer or database."""

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_values import KanbanHeadings
from book_builder.service.lean_kanban import ConfirmLabels
from book_builder.service.lean_values import LeanConflict, stored
from pilot_tests.test_kanban_bulk_edit import CONTEXT


def confirm(**fields):
    return stored(ConfirmLabels, dict(expected_context=CONTEXT, cards=[dict(key="BIN-1", version="1")], **fields))


def test_headings_extend_old_cards_without_changing_earlier_saved_requests():
    assert KanbanHeadings().model_dump() == {
        "trigger": "When this many remain",
        "refill": "Replenish this many",
        "source": "From",
        "purchase": "Purchase",
    }
    names = KanbanHeadings(
        description="Tool",
        part="Code",
        location="Stores",
        price="Price",
        freight="Carriage",
        ordered="Ordered",
        order_number="Order",
        delivery="Due",
    )
    assert names.model_dump()["ordered"] == "Ordered"
    with pytest.raises(ValidationError):
        KanbanHeadings(ordered=" " * 5)
    with pytest.raises(ValidationError):
        KanbanHeadings(price="x" * 25)


def test_only_version_checked_bin_placements_can_have_a_layout():
    assert set(confirm().model_dump()) == {"expected_context", "cards"}
    for layout in ("bin", "both", "first", "second"):
        assert confirm(action="place", layout=layout, expected_prints=["3"]).layout == layout
    for fields in [
        dict(action="place", layout="second"),
        dict(action="place", layout="pull", expected_prints=["1"]),
        dict(action="place", layout="back", expected_prints=["2"]),
        dict(action="place", layout="both", size="a6", expected_prints=["3"]),
        dict(action="printed", layout="second"),
        dict(action="queue", layout="first"),
    ]:
        with pytest.raises(ValidationError):
            confirm(**fields)


def test_one_print_never_places_both_bins_and_reprinting_does_not_change_its_peer():
    from book_builder.service.kanban_labels import label_status

    def step(action, layout, first, second):
        row = dict(first_bin_status=first, second_bin_status=second)
        return label_status(row, action, layout)

    assert step("printed", "both", "due", "due") == "printed"
    assert step("place", "first", "printed", "printed") == "printed"
    assert step("place", "second", "placed", "printed") == "placed"
    assert step("printed", "second", "placed", "placed") == "printed"
    assert step("place", "first", "printed", "due") == "due"
    assert step("place", "first", "printed", None) == "placed"
    assert step("printed", "pull", "placed", "placed") == "placed"
    assert step("printed", "back", "placed", "due") == "due"
    assert step("place", None, "due", "due") == "placed"  # Older whole-card commands.
    for layout in ("both", "second", None):
        with pytest.raises(LeanConflict, match="lean_transition"):
            step("place", layout, "printed", "due")
    with pytest.raises(LeanConflict, match="kanban_patch"):
        step("printed", "second", "due", None)
    with pytest.raises(LeanConflict, match="lean_transition"):
        label_status(dict(first_bin_status="due", second_bin_status="due", print_id=2), "place", None)

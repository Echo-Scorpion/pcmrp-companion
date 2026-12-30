"""Bounded properties of released card operations. No database or device fixtures."""

from datetime import date
from decimal import Decimal
from itertools import combinations, pairwise, permutations, product
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_labels import label_status
from book_builder.service.kanban_links import card_links
from book_builder.service.kanban_values import KanbanSupply
from book_builder.service.lean_kanban import KanbanCard, RefillEvent, next_refill
from book_builder.service.lean_values import LeanConflict
from pilot_tests.test_lean_rules import refill

CARD = dict(
    card_id="CELL4",
    part_number="007",
    source_kind="buy",
    source="Fixture Hardware",
    area="Bench",
    bin="A1",
    stock_unit="kg",
    trigger="0",
    order_quantity="2",
    order_unit="BOX",
)


def partitions(total):
    """Every ordered positive partition is the set of cuts between its units."""
    for count in range(total):
        for cuts in combinations(range(1, total), count):
            yield tuple(upper - lower for lower, upper in pairwise((0, *cuts, total)))


def kilograms(ticks):
    return f"{ticks // 1000}.{ticks % 1000:03d}"


def check_balance(event, total, counted):
    assert Decimal(event.requested_quantity) * 1000 == total
    assert Decimal(event.placed_total) * 1000 == counted
    assert Decimal(event.remaining_quantity) * 1000 == total - counted
    assert event.stock_unit == "kg"
    # Every intermediate step must survive storage before another scan can see it.
    assert RefillEvent.model_validate_json(event.model_dump_json()) == event


def test_kanban_every_small_partition_conserves_stock_across_scan_order_and_placement():
    for count, paired in product(range(1, 7), (False, True)):
        card = KanbanCard(**CARD, refill=kilograms(count), second_bin="A2" if paired else None)
        for parts in partitions(count):
            # Reorder and correct its reference before any placement, between any two, or never.
            for order_at in range(len(parts) + 1):
                current = next_refill(refill("request"), None, card=card)
                check_balance(current, count, 0)
                for index, amount in enumerate(parts):
                    counted = sum(parts[:index])
                    if order_at == index:
                        for action, reference in (("reorder", "A"), ("update_supply", "B")):
                            command = refill(action, current.event, reference=reference)
                            current = next_refill(command, current, card=card)
                            assert current.reference == reference and current.placed_quantity is None
                            assert current.supply_updated == (action == "update_supply")
                            check_balance(current, count, counted)
                            with pytest.raises(LeanConflict, match="stale_lean"):
                                next_refill(command, current, card=card)
                    # Another operator may have read the other bin before this placement.
                    assert next_refill(refill("request"), current, card=card) == current
                    command = refill("refill", current.event, placed_quantity=kilograms(amount), stock_unit="kg")
                    after = next_refill(command, current, card=card)
                    assert after.request == "1" and int(after.event) == int(current.event) + 1
                    assert Decimal(after.placed_quantity) * 1000 == amount
                    check_balance(after, count, counted + amount)
                    if index + 1 == len(parts):
                        assert after.state == "refilled"
                    else:
                        assert after.state == ("reordered" if index >= order_at else "requested")
                    with pytest.raises(LeanConflict, match="stale_lean"):
                        next_refill(command, after, card=card)
                    current = after
                # A delayed empty-bin scan cannot start the next cycle.
                with pytest.raises(LeanConflict, match="stale_lean"):
                    next_refill(refill("request"), current, card=card)
                again = next_refill(refill("request", current.event), current, card=card)
                assert again.request == again.event == str(int(current.event) + 1)
                assert again.reference is None
                check_balance(again, count, 0)


def test_kanban_placement_boundaries_reject_wrong_units_and_preserve_cancelled_evidence():
    for count in (2, 999, 1000, 1001, 999_999_999_999):
        card = KanbanCard(**CARD, refill=kilograms(count))
        start = next_refill(refill("request"), None, card=card)
        for first in {1, count // 2, count - 1}:
            placed = refill("refill", "1", placed_quantity=kilograms(first), stock_unit="kg")
            partial = next_refill(placed, start, card=card)
            for unit, qty in (("kg", count - first + 1), ("BOX", 1), ("KG", 1)):
                wrong = refill("refill", "2", placed_quantity=kilograms(qty), stock_unit=unit)
                with pytest.raises(LeanConflict, match="kanban_quantity"):
                    next_refill(wrong, partial, card=card)
                check_balance(partial, count, first)
            cancel = next_refill(refill("cancel", "2", reason="Fixture change"), partial, card=card)
            check_balance(cancel, count, first)
            assert cancel.state == "cancelled" and cancel.placed_quantity is None
            with pytest.raises(LeanConflict, match="lean_transition"):
                next_refill(refill("refill", "3"), cancel, card=card)
            complete = next_refill(refill("refill", "2"), partial, card=card)
            check_balance(complete, count, count)
            assert Decimal(complete.placed_quantity) * 1000 == count - first


def test_kanban_verified_line_survives_each_interleaving_and_cannot_be_freed_by_manual_notes():
    card = KanbanCard(**CARD, refill="3")
    key = dict(order_id="3", revision="8", line_id=UUID(int=1))
    line = KanbanSupply(
        **key,
        po_number="0007",
        line_number=1,
        supplier=card.source,
        open_quantity="1.000001",
        stock_unit="kg",
        expected_date=date(2030, 1, 1),
        split=False,
    )
    later = date(2030, 2, 1)
    update = line.model_copy(update={"revision": "9", "expected_date": later})
    for actions, close in product(permutations(("link", "place", "refresh")), ("cancel", "refill")):
        if actions.index("refresh") < actions.index("link"):
            continue
        event = next_refill(refill("request"), None, card=card)
        attached = None
        counted = 0
        for action in actions:
            if action == "place":
                counted += 1000
                cmd = refill("refill", event.event, stock_unit="kg", placed_quantity="1")
                event = next_refill(cmd, event, card=card)
            else:
                attached = line if action == "link" else update
                values = key | {"revision": attached.revision}
                cmd = refill("reorder" if action == "link" else "update_supply", event.event, line=values)
                with pytest.raises(LeanConflict, match="kanban_supply"):
                    next_refill(cmd, event, card=card)
                event = next_refill(cmd, event, attached, card=card)
            check_balance(event, 3000, counted)
            assert event.line == attached and event.request == "1"
            if attached:
                assert event.expected_date == attached.expected_date
                for fields in (
                    dict(reference="B"),
                    dict(expected_date=later),
                    dict(reference="A", expected_date=later),
                ):
                    with pytest.raises(LeanConflict, match="kanban_supply"):
                        next_refill(refill("update_supply", event.event, **fields), event, card=card)
        identical = refill("update_supply", event.event, line=key | {"revision": "9"})
        assert next_refill(identical, event, update, card=card) == event
        end = next_refill(refill(close, event.event, reason="Stopped" if close == "cancel" else None), event, card=card)
        assert end.line == update and end.request == "1"
        check_balance(end, 3000, 1000 if close == "cancel" else 3000)
        fresh = next_refill(refill("request", end.event), end, card=card)
        assert fresh.line is None and fresh.reference is None and fresh.expected_date is None


def test_kanban_all_bin_states_change_only_the_printed_or_placed_subset():
    # Treat each bin as a separate physical obligation. A pull or order log has none.
    stages = ("due", "printed", "placed")
    for first, second in product(stages, (None, *stages)):
        row = dict(first_bin_status=first, second_bin_status=second, print_id=1)
        bins = {"first": first} | ({"second": second} if second else {})
        for layout in ("pull", "back", "first", "second", "bin", "both"):
            for action in ("printed",) if layout in {"pull", "back"} else ("printed", "place"):
                scope = set(bins) if layout in ("bin", "both") else {layout} & bins.keys()
                due = {name for name, status in bins.items() if status == "due"}
                waiting = {name for name, status in bins.items() if status == "printed"}
                if layout == "second" and not second:
                    with pytest.raises(LeanConflict, match="kanban_patch"):
                        label_status(row, action, layout)
                elif action == "place" and scope & due:
                    with pytest.raises(LeanConflict, match="lean_transition"):
                        label_status(row, action, layout)
                else:
                    due -= scope
                    waiting = (waiting | scope) if action == "printed" else (waiting - scope)
                    expected = "printed" if waiting else "due" if due else "placed"
                    assert label_status(row, action, layout) == expected
        assert row == dict(first_bin_status=first, second_bin_status=second, print_id=1)


def test_kanban_link_permissions_follow_new_slot_uses_including_reactivation():
    # Approval is needed only for new uses. Unchanged links stay printable while Procedures is off.
    def uses(card):
        attached = {("first", card.procedure_id), ("second", card.second_procedure_id)}
        if card.design.qr_target == "procedure":
            attached.add(("first QR", card.procedure_id))
        if card.design.qr_target == "procedure2":
            attached.add(("second QR", card.second_procedure_id))
        return {(kind, code) for kind, code in attached if code}

    variants = []
    for pair, qr, retired in product(
        ((None, None), ("A", None), ("B", None), ("A", "B"), ("B", "A")),
        ("refill", "procedure", "procedure2"),
        (False, True),
    ):
        values = dict(procedure_id=pair[0], second_procedure_id=pair[1], retired=retired)
        if qr == "procedure2" and not pair[1] or qr == "procedure" and not pair[0]:
            with pytest.raises(ValidationError):
                KanbanCard(**CARD, **values, refill="1", design={"qr_target": qr})
            continue
        variants.append(KanbanCard(**CARD, **values, refill="1", design={"qr_target": qr}))
    for prior, after in product([None, *variants], variants):
        base = (
            None
            if not prior
            else dict(
                procedure_id=prior.procedure_id,
                second_procedure_id=prior.second_procedure_id,
                retired=prior.retired,
                qr_target=prior.design.qr_target,
            )
        )
        previous = uses(prior) if prior and (not prior.retired or after.retired) else set()
        assert card_links(base, after) == {code for _, code in uses(after) - previous}

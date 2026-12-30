"""A dated split describes open stock on one line and never changes the order."""

import json
from types import SimpleNamespace
from uuid import UUID

import pytest
from pydantic import ValidationError

from book_builder.service.purchase_values import PurchaseConflict, SupplierConfirmation

LINE = UUID(int=1)
OTHER = UUID(int=2)
SIMPLE = {
    "reference": "AC-17",
    "acknowledged_on": "2025-01-03",
    "promised_date": "2025-01-09",
    "tracking": "",
    "lines": [],
}


def portion(day, quantity, line=LINE):
    return {"line_id": str(line), "promised_date": day, "stock_quantity": quantity}


TUESDAY = portion("2025-01-07", "6")
FRIDAY = portion("2025-01-10", "4")


def read_confirmation(**values):
    return SupplierConfirmation.model_validate_json(json.dumps(SIMPLE | values))


def issued(previous=None, remaining="10"):
    return SimpleNamespace(
        status="open",
        issued_revision="3",
        document=SimpleNamespace(lines=[SimpleNamespace(line_id=line) for line in (LINE, OTHER)]),
        balances=[
            SimpleNamespace(line_id=OTHER, open_quantity="1.25"),
            SimpleNamespace(line_id=LINE, open_quantity=remaining),
        ],
        confirmation=previous,
        split_review_lines=(),
    )


def test_ignore_order_and_decimal_spelling_when_detecting_a_repeated_confirmation():
    before = issued(read_confirmation(split_promises=[TUESDAY, FRIDAY]))
    repeated = [FRIDAY | {"stock_quantity": "4.00"}, TUESDAY]
    with pytest.raises(PurchaseConflict, match="unchanged_confirmation"):
        read_confirmation(split_promises=repeated).check(before)
    read_confirmation(split_promises=repeated, tracking="Next truck").check(before)
    before.split_review_lines = (LINE,)
    read_confirmation(split_promises=repeated).check(before)


def test_split_balances_each_line_independently_and_keeps_the_exact_wire_values():
    portions = [
        TUESDAY,
        portion("2025-01-07", "0.000001", OTHER),
        FRIDAY,
        portion("2025-01-10", "1.249999", OTHER),
    ]
    promise = read_confirmation(split_promises=portions)
    promise.check(issued())
    assert promise.model_dump(mode="json") == SIMPLE | {"split_promises": portions}


def test_legacy_shape_stays_unchanged_but_cannot_overwrite_a_split():
    legacy = read_confirmation()
    legacy.check(issued())
    assert legacy.model_dump_json() == json.dumps(SIMPLE, separators=(",", ":"))
    active = issued(read_confirmation(split_promises=[TUESDAY, FRIDAY]))
    for edit in (legacy, read_confirmation(split_promises=None)):
        with pytest.raises(PurchaseConflict, match="split_promise_required"):
            edit.check(active)
    # Only a split-aware client explicitly requests a return to the single date.
    read_confirmation(split_promises=[]).check(active)


@pytest.mark.parametrize("value", ["0", "-1", "1.0000001", "1e-3", 1.25, None])
def test_each_portion_uses_positive_exact_stock_quantity_strings(value):
    with pytest.raises(ValidationError):
        read_confirmation(split_promises=[TUESDAY, FRIDAY | {"stock_quantity": value}])


@pytest.mark.parametrize(
    ("portions", "overrides"),
    [
        ([TUESDAY | {"stock_quantity": "10"}], []),
        ([TUESDAY, portion("2025-01-07", "4")], []),
        ([TUESDAY, portion("2025-01-02", "4")], []),
        ([TUESDAY, portion("2025-01-10", "4", UUID(int=3))], []),
        ([TUESDAY, FRIDAY], [{"line_id": str(LINE), "promised_date": "2025-01-09"}]),
    ],
)
def test_no_ambiguous_dates_quantities_or_other_lines(portions, overrides):
    with pytest.raises(PurchaseConflict, match="invalid_confirmation"):
        read_confirmation(split_promises=portions, lines=overrides).check(issued())


@pytest.mark.parametrize("remaining", ["0", "4", "9.999999", "10.000001"])
def test_schedule_must_match_the_open_balance_at_save(remaining):
    with pytest.raises(PurchaseConflict, match="invalid_split_quantity"):
        read_confirmation(split_promises=[TUESDAY, FRIDAY]).check(issued(remaining=remaining))

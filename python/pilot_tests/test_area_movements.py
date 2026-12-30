"""Exact stock effects shared by the synthetic receiving and stockroom examples."""

from decimal import Decimal

import pytest

from book_builder.pilot.area_movements import AreaBalances, MovementConflict


def test_each_delivery_has_one_destination_and_only_accepted_units_cover_demand():
    opening = AreaBalances()
    accepted = opening.move({"STORES": Decimal("8")})
    held = accepted.move({"AREA3": Decimal("3")})
    assert opening.position().to_make == "6"
    assert accepted.position().planning_available == "2"
    assert held.position().planning_available == "2"
    assert held.position().total_on_hand == "11"
    assert held.position().inspection == "3"
    with pytest.raises(MovementConflict, match="insufficient_stock"):
        held.move({"STORES": Decimal("-8.000001"), "AREA2": Decimal("8.000001")})
    assert held.position().stores == "8" and held.position().paint == "0"


def test_shared_movement_rejects_unknown_areas_invalid_openings_and_nonexact_legs():
    for value in [Decimal("-0.1"), Decimal("10000000"), Decimal("NaN"), Decimal("0.0000001"), 1.1]:
        with pytest.raises(MovementConflict):
            AreaBalances(stores=value)
    opening = AreaBalances(stores=Decimal("9999999.999999"), paint=Decimal("1"))
    for deltas in [
        {},
        {"AREA4": Decimal("1")},
        {"STORES": 0.1},
        {"STORES": Decimal("1.0000001")},
        {"STORES": Decimal("Infinity")},
        {"STORES": Decimal("0")},
        {"AREA2": Decimal("-0.000001"), "STORES": Decimal("0.000001")},
    ]:
        with pytest.raises(MovementConflict):
            opening.move(deltas)
    assert opening.paint == Decimal("1")

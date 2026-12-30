"""Print the quantity supplied by planning, preserving fractional stock units."""

from decimal import Decimal


def quantity_text(value: int | float | Decimal, minimum_places: int = 0) -> str:
    number = Decimal(str(value))
    if not number.is_finite():
        raise ValueError("A document quantity must be finite")
    whole, _, fraction = format(number if number else Decimal(0), "f").partition(".")
    fraction = fraction.rstrip("0").ljust(minimum_places, "0")
    return f"{whole}.{fraction}" if fraction else whole

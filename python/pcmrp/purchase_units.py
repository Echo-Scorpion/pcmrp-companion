"""Units shared by pc/MRP purchase sizing and supplier terms."""

from typing import Any

# A conversion such as feet per yard does not establish a physical pack.
PACKAGE_UNITS = frozenset({"BOX", "BX", "CASE", "CS", "CARTON", "CTN", "PACK", "PK", "PKG", "PACKAGE", "BAG"})


def unit(value: Any) -> str | None:
    return (value.strip().upper() or None) if isinstance(value, str) else None


def purchase_package(stock, purchase, ratio) -> bool:
    """9.70P can explicitly price a pack of packs with identical labels."""
    return purchase in PACKAGE_UNITS and (stock != purchase or (ratio is not None and ratio > 1))

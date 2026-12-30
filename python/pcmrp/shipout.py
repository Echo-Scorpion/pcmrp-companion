"""Shipout identification rules. See design doc Section 9."""


def is_shipout(description: str) -> bool:
    """Determine if a part is a shipout item based on its description."""
    desc = description.strip().upper()

    if "SHIPOUT" in desc:
        return True

    if "KIT, S/O" in desc:
        return True

    if desc.startswith("MANUAL,"):
        return True

    if "COVER, BSKT" in desc:
        return True

    return False

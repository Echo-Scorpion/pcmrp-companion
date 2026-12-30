"""Validate a full Part Types move against the ordered catalog inside the writer's transaction."""


def ranked_types(current: list[str], expected: list[str], ordered: list[str]) -> list[tuple[int, str]]:
    """Only change positions. Two editors may not replace each other's ordering silently."""
    for selection in (expected, ordered):
        if (
            not isinstance(selection, list)
            or not selection
            or any(not isinstance(name, str) or not name.strip() for name in selection)
            or len(set(selection)) != len(selection)
        ):
            raise ValueError("Choose each part type exactly once.")
    if expected != current:
        raise ValueError("The order changed. Check the latest list and move the type again.")
    if set(ordered) != set(current):
        raise ValueError("Include every current part type exactly once.")
    return list(enumerate(ordered, 1))


def verify_positions(saved: list[tuple[int, str]], intended: list[tuple[int, str]]) -> None:
    """An ignored update can succeed without reaching the requested order."""
    if saved != intended:
        raise RuntimeError("Could not save the complete type order. Check the list and try again.")

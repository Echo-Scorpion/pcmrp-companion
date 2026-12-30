"""Compare a complete official BOM readback with a reviewed Companion revision."""

from collections.abc import Iterable, Mapping
from decimal import Decimal, InvalidOperation

from .bom_values import EngineeringBomLine

FIELDS = ("part_number", "item_number", "quantity", "reference", "effective_from", "effective_to")


def _fields(line: EngineeringBomLine | Mapping) -> Mapping:
    return line.model_dump() if isinstance(line, EngineeringBomLine) else line


def _equal_quantity(left, right) -> bool:
    try:
        a, b = Decimal(str(left)), Decimal(str(right))
        return a.is_finite() and b.is_finite() and a == b
    except (InvalidOperation, ValueError):
        return False


def compare_observed_bom(
    approved_lines: Iterable[EngineeringBomLine | Mapping],
    observed_lines: Iterable[EngineeringBomLine | Mapping],
    *,
    expected_parent: str,
    observed_parent: str,
    expected_revision: str,
    observed_revision: str,
    expected_kind: str,
    observed_kind: str,
    numeric_items: bool = False,
    require_header_comment: bool = False,
    expected_comment: str = "",
    observed_comment: str | None = None,
) -> tuple[str, ...]:
    """Return every discrepancy. Position, multiplicity and signed quantities are significant."""
    differences = []
    for label, left, right in (
        ("parent", expected_parent, observed_parent),
        ("revision", expected_revision, observed_revision),
        ("classification", expected_kind, observed_kind),
    ):
        if left != right or (label != "revision" and not left):
            differences.append(label)
    if require_header_comment and (observed_comment is None or expected_comment != observed_comment):
        differences.append("header_comment")
    approved, observed = list(approved_lines), list(observed_lines)
    if len(approved) != len(observed):
        differences.append("line_count")
    for position, (wanted, actual) in enumerate(zip(approved, observed, strict=False), start=1):
        left, right = _fields(wanted), _fields(actual)
        for field in FIELDS:
            if field not in left or field not in right:
                differences.append(f"line:{position}:{field}")
                continue
            numeric = field == "quantity" or (numeric_items and field == "item_number")
            same = _equal_quantity(left[field], right[field]) if numeric else left[field] == right[field]
            if not same:
                differences.append(f"line:{position}:{field}")
    return tuple(differences)

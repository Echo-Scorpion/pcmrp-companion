"""Allocate native item numbers for new blank BOM occurrences without changing the saved source."""

from decimal import Decimal, InvalidOperation
from itertools import pairwise


def native_item_number(value):
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    if number.is_finite() and 0 <= number <= 9999 and number == number.to_integral_value():
        return int(number)
    return None


def fill_new_item_numbers(lines, source_lines):
    """Fill safe gaps in display order. Explicit numbers and retained native rows are anchors."""
    if all(line["item_number"] for line in lines):
        return lines
    retained = {line["line_id"] for line in source_lines}
    anchors = [(-1, -1)]
    for index, line in enumerate(lines):
        value = line["item_number"]
        if not value and line["line_id"] not in retained:
            continue
        number = native_item_number(value)
        if number is None or number < anchors[-1][1]:
            # This draft needs an explicit numbering correction before it can be released.
            return lines
        anchors.append((index, number))
    anchors.append((len(lines), 10000))
    output = list(lines)
    for (left, lower), (right, upper) in pairwise(anchors):
        count = right - left - 1
        if not count or upper - lower - 1 < count:
            continue
        # Start an empty BOM at 1. Zero can also be used before an existing item.
        start = 1 if lower == -1 and upper > count else lower + 1
        for offset in range(count):
            index = left + offset + 1
            output[index] = lines[index] | {"item_number": str(start + offset)}
    return output


def proposal_lines(snapshot, numeric_items):
    if not numeric_items:
        return snapshot["lines"]
    return fill_new_item_numbers(snapshot["lines"], snapshot["source"]["source_lines"])


def approved_lines(snapshot, approval):
    numbers = approval["details"].get("assigned_item_numbers")
    if not numbers:
        return snapshot["lines"]
    return [
        line | {"item_number": numbers[line["line_id"]]} if line["line_id"] in numbers else line
        for line in snapshot["lines"]
    ]

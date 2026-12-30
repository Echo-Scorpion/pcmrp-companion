"""Normalize the date encodings used by PCMRP and retained snapshots."""

from datetime import date, datetime, timedelta
from typing import Literal

ShipStatus = Literal["OVERDUE", "AT RISK", "ON TRACK", "NO DATE"]


def ship_status(due: date | None, today: date) -> ShipStatus:
    """Use the production order picker's seven-day inclusive risk window."""
    if due is None:
        return "NO DATE"
    if due < today:
        return "OVERDUE"
    if due <= today + timedelta(days=7):
        return "AT RISK"
    return "ON TRACK"


def parse_source_date(value) -> date | None:
    """Return an observed calendar date, leaving blank/invalid values unknown."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > 40:
        return None
    try:
        return datetime.fromisoformat(text).date()
    except ValueError:
        pass
    # Retain the snapshot reader's accepted unpadded legacy date fields.
    for pattern in ("%Y-%m-%d", "%m/%d/%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(text, pattern).date()
        except ValueError:
            continue
    return None


def bom_line_effective(start, end, reference: date) -> bool:
    """Both effective boundaries are inclusive. Blank dates leave that side open."""
    if not start and not end:
        return True
    first, last = parse_source_date(start), parse_source_date(end)
    return (first is None or first <= reference) and (last is None or reference <= last)

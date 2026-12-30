"""Source dates have one interpretation across planning and BOM eligibility."""

from datetime import date, datetime

import pytest

from pcmrp.snapshot_reader import SnapshotReader
from pcmrp.source_dates import parse_source_date


@pytest.mark.parametrize(
    "value",
    [
        date(2026, 10, 20),
        datetime(2026, 10, 20, 12, 30),
        "10/20/2026",
        " 10/20/2026 ",
        "2026-10-20",
        "2026-10-20 12:30:00",
        "2026-10-20T12:30:00-05:00",
    ],
)
def test_calendar_date_preserves_supported_source_encodings(value):
    assert parse_source_date(value) == date(2026, 10, 20)


@pytest.mark.parametrize("value", [None, "", "  /  /", "0 /  /", "02/30/2026", "2026-10-20garbage", False, 20261020])
def test_unknown_date_is_not_invented(value):
    assert parse_source_date(value) is None


@pytest.mark.parametrize("end", ["2026-9-30", "2026-10-1 0:0:0"])
def test_legacy_unpadded_end_date_still_excludes_expired_bom(end):
    assert SnapshotReader._effective({"EFFENDDTE": end}, date(2026, 10, 8)) is False
    assert SnapshotReader._effective({"EFFDTE": "2026-10-9"}, date(2026, 10, 8)) is False

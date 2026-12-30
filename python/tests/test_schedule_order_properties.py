"""Exercise the production priority key against the entire calendar domain."""

from datetime import date

from book_builder.service.schedule_capacity import dated_first


def test_each_calendar_day_follows_its_predecessor_and_precedes_an_unknown_date():
    """Adjacent inequalities and transitivity give the order for all distinct date pairs."""
    undated = dated_first(None)
    day_key = dated_first(date.min)
    source_key = dated_first(date.min.isoformat())
    for ordinal in range(2, date.max.toordinal() + 1):
        day = date.fromordinal(ordinal)
        next_day, next_source = dated_first(day), dated_first(day.isoformat())
        assert day_key < next_day
        assert source_key < next_source
        day_key, source_key = next_day, next_source
    assert day_key < undated
    assert source_key < undated
    assert dated_first(None) == undated

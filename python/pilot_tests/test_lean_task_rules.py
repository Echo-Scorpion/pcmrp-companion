"""Calendar examples are independent of the client, database and Windows time zones."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.lean_task_values import TaskSchedule, deadlines


def schedule(**fields):
    return TaskSchedule.model_validate_json(json.dumps({"first_on": "2027-01-31", "due_time": "08:30"} | fields))


def times(**fields):
    return [due.isoformat() for due in deadlines(schedule(**fields))]


def test_one_time_and_month_end_do_not_drift_after_short_months():
    assert times() == ["2027-01-31T08:30:00-06:00"]
    assert times(repeat="monthly", through="2027-04-30") == [
        "2027-01-31T08:30:00-06:00",
        "2027-02-28T08:30:00-06:00",
        "2027-03-31T08:30:00-05:00",
        "2027-04-30T08:30:00-05:00",
    ]
    assert times(repeat="monthly", every=12, through="2028-01-31", zone="UTC")[-1] == "2028-01-31T08:30:00+00:00"
    assert times(first_on="2028-01-31", repeat="monthly", through="2028-02-29")[-1].startswith("2028-02-29")


def test_weekdays_and_two_week_intervals_keep_wall_clock_across_dst():
    assert times(first_on="2027-03-12", repeat="weekdays", through="2027-03-15") == [
        "2027-03-12T08:30:00-06:00",
        "2027-03-15T08:30:00-05:00",
    ]
    assert times(first_on="2027-03-12", repeat="weekly", every=2, through="2027-03-27", zone="America/New_York") == [
        "2027-03-12T08:30:00-05:00",
        "2027-03-26T08:30:00-04:00",
    ]


def test_skipped_hour_shifts_forward_and_repeated_hour_makes_only_one_due_item():
    assert times(first_on="2027-03-14", due_time="02:30", repeat="daily", through="2027-03-15") == [
        "2027-03-14T03:30:00-05:00",
        "2027-03-15T02:30:00-05:00",
    ]
    assert times(first_on="2027-11-07", due_time="01:30") == ["2027-11-07T01:30:00-05:00"]


@pytest.mark.parametrize(
    "fields",
    [
        {"first_on": "2027-02-29"},
        {"repeat": "weekdays", "through": "2027-02-01"},
        {"repeat": "daily", "through": "2027-01-30"},
        {"repeat": "weekly", "every": 0, "through": "2027-02-28"},
        {"every": 2},
        {"repeat": "daily"},
        {"repeat": "daily", "through": "2097-01-31"},
        {"through": "2027-02-01"},
        {"due_time": "24:00"},
        {"due_time": "12:00:02Z"},
        {"zone": "../somewhere"},
        {"repeat": "monthly", "every": True, "through": "2027-03-31"},
    ],
)
def test_rejects_impossible_ambiguous_or_unbounded_schedules(fields):
    with pytest.raises(ValidationError):
        schedule(**fields)

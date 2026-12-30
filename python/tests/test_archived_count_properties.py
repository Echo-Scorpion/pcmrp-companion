"""Compare historical cycle-count evidence with present-day stock observations."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from fractions import Fraction
from itertools import product
from types import SimpleNamespace

import pytest

from tests.retired_function import retired_functions

COUNTS = "88d37f3de2171ab130a721e456e79e4208fe7e50"


@pytest.fixture
def ledger():
    api = retired_functions(
        COUNTS,
        "python/pcmrp/db.py",
        "_seed_cycle_count_configs",
        "get_cycle_count_configs",
        "set_cycle_count_config",
        "create_cycle_count",
        "create_cycle_count_lines",
        "get_cycle_count",
        "list_cycle_counts",
        "record_count_line",
        "approve_cycle_count_line",
        "update_cycle_count_status",
        "get_cycle_count_accuracy",
    )
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript(
            """
            CREATE TABLE cycle_count_configs(abc_class PRIMARY KEY, tolerance_pct, count_frequency_days, auto_approve);
            CREATE TABLE cycle_counts(
                id INTEGER PRIMARY KEY, method, location, status DEFAULT 'open', created_by,
                approved_by, approved_at, notes, created_at DEFAULT (datetime('now'))
            );
            CREATE TABLE cycle_count_lines(
                id INTEGER PRIMARY KEY, count_id, part_number, location, expected_qty, counted_qty,
                variance_qty, variance_pct, counter, counted_at, approved_by, approved_at
            );
            """
        )
        yield api, SimpleNamespace(conn=db)


def test_repeated_setup_preserved_local_classes_and_count_decisions(ledger):
    api, desk = ledger
    api._seed_cycle_count_configs(desk)
    assert [row["abc_class"] for row in api.get_cycle_count_configs(desk)] == ["A", "B", "C"]
    api.set_cycle_count_config(desk, "A", 4, 15, False)
    api._seed_cycle_count_configs(desk)
    assert api.get_cycle_count_configs(desk)[0] == {
        "abc_class": "A",
        "tolerance_pct": 4,
        "count_frequency_days": 15,
        "auto_approve": 0,
    }
    count = api.create_cycle_count(desk, "blind", "BLOCK", "Sampler")
    rows = [{"part_number": f"P{i}", "location": "BLOCK", "expected_qty": 100} for i in range(6)]
    assert api.create_cycle_count_lines(desk, count, rows) == 6
    lines = api.get_cycle_count(desk, count)["lines"]
    assert [item["part_number"] for item in lines] == [row["part_number"] for row in rows]
    for line, value in zip(lines[:5], (97, 98, 100, 102, 103), strict=True):
        entry = api.record_count_line(desk, line["id"], value, "Counter")
        assert entry["variance_qty"] == value - 100
        assert entry["counter"] == "Counter"
        api.approve_cycle_count_line(desk, entry["id"], "Reviewer")
    assert api.get_cycle_count_accuracy(desk) == {
        "total_lines": 6,
        "counted_lines": 5,
        "ira_pct": 60.0,
        "avg_abs_variance_pct": 2.0,
    }
    # This aggregate used a fixed 2% tolerance despite the separate ABC settings.
    api.update_cycle_count_status(desk, count, "approved", "Lead")
    saved = api.get_cycle_count(desk, count)
    api._seed_cycle_count_configs(desk)
    assert api.get_cycle_count(desk, count) == saved
    assert saved["approved_by"] == "Lead"
    assert [line["approved_by"] for line in saved["lines"]] == ["Reviewer"] * 5 + [None]
    assert api.list_cycle_counts(desk, "open") == []
    assert [r["id"] for r in api.list_cycle_counts(desk, "approved")] == [count]


def test_zero_expected_quantity_was_a_counterexample_to_percentage_accuracy(ledger):
    api, desk = ledger
    count = api.create_cycle_count(desk, "blind", "BIN", "Sampler")
    api.create_cycle_count_lines(desk, count, [{"part_number": "P", "location": "BIN", "expected_qty": 0}])
    (line,) = api.get_cycle_count(desk, count)["lines"]
    observed = api.record_count_line(desk, line["id"], 5, "Counter")
    assert observed["variance_qty"] == 5
    # The retired percentage alone cannot attest to a match. A true comparison says 0/1.
    assert observed["variance_pct"] == 0
    assert api.get_cycle_count_accuracy(desk)["ira_pct"] == 100
    assert observed["counted_qty"] != observed["expected_qty"]


def test_current_stock_observations_preserve_the_signed_difference_including_a_zero_baseline():
    from book_builder.service.recounts import _observation

    row = {"observed": None}
    assert _observation(row) is None
    amounts = ("0", "0.000001", "1.5", "5", "999999999999.999999")
    for balance, quantity in product(("-999999999999.999999", "-2", *amounts), amounts):
        record = _observation(
            {
                "observed": {"quantity": quantity, "generation_id": "a" * 64, "policy_revision": "1"},
                "observed_balance": balance,
                "observed_at": datetime(2026, 12, 28, tzinfo=UTC),
            }
        )
        assert record.balance == balance and record.quantity == quantity
        assert Fraction(record.variance) + Fraction(balance) == Fraction(quantity)
        assert (record.variance == "0") == (Fraction(balance) == Fraction(quantity))

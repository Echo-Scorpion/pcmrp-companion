"""Bounded checks of the actual engineering structure used by Excel, without a database."""

from datetime import date
from fractions import Fraction
from itertools import product

import pytest

from book_builder.service.bom_analysis import AnalysisLimit, project
from pilot_tests.test_engineering_bom_analysis import graph_for, line

TODAY = date(2026, 12, 24)


def test_excel_projection_keeps_effective_positions_shared_paths_and_signed_products():
    """The two active branches have a closed-form list of paths, including two identical items."""
    windows = (
        ({}, True),
        ({"start": "2026-12-24", "end": "2026-12-24"}, True),
        ({"start": "2026-12-25"}, False),
        ({"end": "2026-12-23"}, False),
    )
    factors = ("-2", "0", "0.25", "0.1234567890123456789")
    for (window, active), left, right, build, unit in product(windows, factors, factors, (1, 3), ("EA", "")):
        graph = graph_for(
            {
                "R": [
                    line("a", "P", float(left), **window),
                    line("old", "OMIT", end="2026-12-23"),
                    line("b", "P", float(right)),
                ],
                "P": [line("c", "X", -2), line("d", "X", 0.25), line("e", "R", 1)],
            }
        )
        graph.units.update({"P": unit, "X": "FT", "R": "EA"})
        expected = {}
        for position, occurrence, usage in [(1, "a", left), (3, "b", right)]:
            if position == 1 and not active:
                continue
            count = build * Fraction(usage)
            expected[(position,)] = ((occurrence,), ("R", "P"), count, unit)
            expected[(position, 1)] = ((occurrence, "c"), ("R", "P", "X"), -2 * count, "FT")
            expected[(position, 2)] = ((occurrence, "d"), ("R", "P", "X"), count / 4, "FT")
            expected[(position, 3)] = ((occurrence, "e"), ("R", "P", "R"), count, "EA")
        for levels in (1, 2, "all"):
            rows, _, warnings = project(
                graph, "R", TODAY, build, True, levels=levels, working_usage={"a": left, "b": right}
            )
            assert [row["position_path"] for row in rows] == [
                path for path in expected if levels != 1 or len(path) == 1
            ]
            assert bool(warnings) == (levels != 1)
            for row in rows:
                ids, parts, amount, stock = expected[row["position_path"]]
                assert row["occurrence_path"] == ids
                assert row["path"] == parts
                assert row["unit"] == stock
                assert Fraction(row["extended_text"]) == amount
                assert row["extended"] == float(amount)
                cycle = parts[-1] == "R"
                assert bool(row.get("review")) == (cycle or not unit)
                if cycle:
                    assert "Cycle" in row["review"]


def test_excel_projection_stops_at_the_requested_level_or_raises_before_truncation():
    for length in (1, 2, 127, 128, 129):
        records = {str(i): [line("edge", str(i + 1), -1)] for i in range(length)}
        graph = graph_for(records)
        for depth in (1, 2, 127, 128, "all"):
            if depth == "all" and length == 129:
                with pytest.raises(AnalysisLimit, match="report size"):
                    project(graph, "0", TODAY, 1, True, levels=depth)
                continue
            rows, _, warnings = project(graph, "0", TODAY, 1, True, levels=depth)
            expected = length if depth == "all" else min(length, depth)
            assert len(rows) == expected
            assert not warnings
            for index, row in enumerate(rows, start=1):
                assert row["path"] == tuple(map(str, range(index + 1)))
                assert row["position_path"] == (1,) * index
                assert Fraction(row["extended_text"]) == (-1) ** index

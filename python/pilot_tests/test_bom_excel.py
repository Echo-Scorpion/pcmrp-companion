"""The Excel choice is an Engineering structure read. It never runs a material plan."""

import json
from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from book_builder.service.bom_analysis import AnalysisLimit, analysis, project, saved_analysis_line
from book_builder.service.bom_analysis_values import BomAnalysis, BomAnalysisQuery
from book_builder.service.bom_editor import source_structure
from pilot_tests.test_bom_review_units import Revisions, Stock
from pilot_tests.test_engineering_bom_analysis import graph_for, line


def test_depth_limits_the_walk_before_reading_unrequested_children():
    graph = graph_for(
        {
            "ROOT": [line("a", "PANEL", 2), line("b", "PANEL", -1)],
            "PANEL": [line("r", "RIVET", 3), line("d", "RIVET", -1), line("e", "WIRE", 0.125)],
            "RIVET": [line("loop", "ROOT")] * 20001,
        }
    )
    when = date(2026, 12, 25)
    with pytest.raises(AnalysisLimit):
        project(graph, "ROOT", when, 4, True, levels="all")
    rows, totals, warnings = project(graph, "ROOT", when, 4, True, levels=2)
    assert not warnings
    assert [row["position_path"] for row in rows] == [(1,), (1, 1), (1, 2), (1, 3), (2,), (2, 1), (2, 2), (2, 3)]
    assert [row["extended"] for row in rows] == [8, 24, -8, 1, -4, -12, 4, -0.5]
    assert totals == {"PANEL": 4, "RIVET": 8, "WIRE": 0.5}
    assert len(project(graph, "ROOT", when, 4, True, levels=1)[0]) == 2


def test_structure_query_uses_edited_occurrences_inclusive_dates_and_saved_child_units():
    reader = Stock()
    db = Revisions(reader, "EA")
    header, (panel,) = source_structure(reader, "FRAME", analysis_only=True)
    query = BomAnalysisQuery(
        mode="structure",
        parent_part_number="FRAME",
        source_fingerprint=header["source_fingerprint"],
        structure_levels="all",
        as_of=date(2026, 12, 25),
        build_quantity=2,
        use_child_drafts=True,
        lines=(
            panel.model_copy(update={"quantity": -0.25, "effective_to": "2026-12-25"}),
            panel.model_copy(update={"line_id": "two", "effective_from": "2026-12-26"}),
        ),
    )
    status, result = analysis(reader, db, {}, None, query)
    assert status == 200
    report = BomAnalysis.model_validate_json(json.dumps(result["analysis"]))
    assert [row.extended for row in report.rows] == [-0.5, -2]
    assert report.rows[1].unit == "EA"
    assert "unit" in report.rows[1].review.lower()
    assert report.warnings and not report.changes
    assert report.structure_levels == "all"
    status, limited = analysis(reader, db, {}, None, query.model_copy(update={"structure_levels": 1}))
    assert status == 200
    assert len(limited["analysis"]["rows"]) == 1
    assert not limited["analysis"]["warnings"]


def test_exact_product_is_available_beyond_numeric_cell_precision():
    graph = graph_for({"ROOT": [line("a", "FRAME", 123456789.123)], "FRAME": [line("b", "PIN", 0.123456789)]})
    rows, _, _ = project(graph, "ROOT", date(2026, 12, 25), 1, True, levels="all")
    assert rows[1]["extended_text"] == "15241578.765375706047"


def test_last_supported_level_is_complete_and_deeper_walks_fail_in_full():
    levels = {f"L{i}": [line(f"id{i}", f"L{i + 1}")] for i in range(129)}
    graph = graph_for(levels)
    when = date(2026, 12, 25)
    rows, _, _ = project(graph, "L0", when, 1, True, levels=128)
    assert len(rows) == len(rows[-1]["position_path"]) == 128
    assert rows[-1]["part_number"] == "L128"
    with pytest.raises(AnalysisLimit):
        project(graph, "L0", when, 1, True, levels="all")


def test_preserves_zero_and_exact_underflow_but_stops_out_of_range_products():
    graph = graph_for({"R": [line("zero", "P", 0), line("small", "P", 1e-200)], "P": [line("tiny", "T", -1e-200)]})
    when = date(2026, 12, 25)
    rows, _, _ = project(graph, "R", when, 1, True, levels="all")
    assert [Decimal(r["extended_text"]) for r in rows] == [0, 0, Decimal("1e-200"), Decimal("-1e-400")]
    overflow = graph_for({"R": [line("one", "P", 1e100)], "P": [line("two", "T", -2)]})
    assert len(project(overflow, "R", when, 1, True, levels=1)[0]) == 1
    with pytest.raises(AnalysisLimit):
        project(overflow, "R", when, 1, True, levels="all")


def test_unsaved_decimal_survives_a_service_round_trip_only_for_the_matching_line():
    reader = Stock()
    header, (panel,) = source_structure(reader, "FRAME", analysis_only=True)
    exact = "-0.1234567890123456789"
    query = dict(
        mode="structure",
        parent_part_number="FRAME",
        source_fingerprint=header["source_fingerprint"],
        structure_levels="all",
        as_of=date(2026, 12, 25),
        lines=(panel.model_copy(update={"quantity": float(exact)}),),
    )
    command = BomAnalysisQuery(**query, structure_usage={panel.line_id: exact})
    status, result = analysis(reader, Revisions(reader, "EA"), {}, None, command)
    assert status == 200 and result["analysis"]["structure_count"] == 2
    assert Decimal(result["analysis"]["rows"][1]["extended_text"]) == Decimal("-0.4938271560493827156")
    for mismatch in [{"other": exact}, {panel.line_id: "1.25"}, {panel.line_id: "1e-999"}]:
        with pytest.raises(ValidationError):
            BomAnalysisQuery(**query, structure_usage=mismatch)


def test_structure_identifies_cycles_missing_parts_and_affected_units_without_losing_rows():
    graph = graph_for(
        {
            "ROOT": [line("a", "PANEL"), line("missing", "UNKNOWN"), line("bad", "BLANK")],
            "PANEL": [line("back", "ROOT")],
            "BRACKET": [line("wire", "WIRE")],
            "BLANK": [line("decal", "DECAL")],
        },
        {"ROOT": [saved_analysis_line(line("b", "BRACKET").model_dump() | {"unit": "BOX"})]},
    )
    original = graph.reader.get_part
    graph.reader.get_part = lambda number: None if number == "UNKNOWN" else original(number)
    graph.units["BLANK"] = ""
    when = date(2026, 12, 25)
    rows, _, warnings = project(graph, "ROOT", when, 1, False, levels="all")
    assert warnings
    assert "cycle" in rows[1]["review"].lower()
    assert "missing" in rows[2]["review"].lower()
    assert "unit" in rows[3]["review"].lower()
    assert "parent" in rows[4]["review"].lower()
    saved, _, _ = project(graph, "ROOT", when, 1, True, levels="all")
    assert "unit" in saved[0]["review"].lower() and "parent" in saved[1]["review"].lower()


@pytest.mark.parametrize("depth", [0, -1, 129, 1.5, True, "3"])
def test_invalid_or_non_structural_requests_are_rejected(depth):
    with pytest.raises(ValidationError):
        BomAnalysisQuery(mode="structure", structure_levels=depth, parent_part_number="FRAME")
    with pytest.raises(ValidationError):
        BomAnalysisQuery(mode="planning", structure_levels=2, parent_part_number="FRAME")

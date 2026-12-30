"""A saved BOM keeps the unit recorded at save time when a later capture changes it."""

from datetime import date
from types import SimpleNamespace

import pytest

from book_builder.service.bom_analysis import analysis
from book_builder.service.bom_analysis_index import AnalysisIndex
from book_builder.service.bom_analysis_values import BomAnalysisQuery, BomBranchChoice
from book_builder.service.bom_design_comparison import compare_designs
from book_builder.service.bom_design_comparison_values import CompareDesigns, DesignSelection
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_occurrence import resolve_occurrence
from book_builder.service.bom_occurrence_values import OccurrenceScope
from book_builder.service.bom_packet_occurrences import compare_instructions
from book_builder.service.bom_production_review import _correction
from book_builder.service.bom_production_values import ReadProductionReview
from book_builder.service.bom_workspace import BomProblem


class Stock:
    categories = {}

    def __init__(self):
        self.analysis_index = AnalysisIndex()

    def get_part(self, number):
        return {"REV_LEVEL": "A", "UOM": "BOX" if number == "RIVET" else "EA"}

    def get_bom_components(self, number):
        if number == "PANEL":
            return [{"PARTNO": "RIVET", "ITEMNO": 2, "QTYPER": 4}]
        return [{"PARTNO": "PANEL", "ITEMNO": 1, "QTYPER": 1}] if number == "FRAME" else []

    def parents_with_components(self, parts):
        return set(parts).intersection({"PANEL", "FRAME"})

    def stock_units(self, numbers):
        return {number: self.get_part(number)["UOM"] for number in numbers}


def selection(reader, number):
    header, _ = source_structure(reader, number, analysis_only=True)
    return dict(parent_part_number=number, **header)


class Revisions:
    def __init__(self, reader, unit):
        header, lines = source_structure(reader, "PANEL", analysis_only=True)
        row = lines[0].model_dump()
        if unit is not None:
            row["unit"] = unit
        self.saved = dict(parent_part_number="PANEL", revision=1, lines=[row], **header)

    def execute(self, sql, _params):
        if "UNION ALL" in sql:
            return [dict(self.saved, approval=False)]
        if "SELECT status,details" in sql or "SELECT * FROM companion_service.bom_workspace_events" in sql:
            return SimpleNamespace(fetchone=lambda: None)
        return SimpleNamespace(fetchone=lambda: self.saved, fetchall=lambda: [self.saved])


@pytest.mark.parametrize("recorded", ["EA", None, ""])
def test_identical_numbers_with_changed_or_missing_saved_units_require_review(recorded):
    reader = Stock()
    db = Revisions(reader, recorded)
    identity = selection(reader, "PANEL")
    comparison = compare_designs(
        db,
        reader,
        CompareDesigns(
            action="compare_designs",
            before=DesignSelection(revision=1, **identity),
            after=DesignSelection(**identity),
            match="occurrence",
        ),
    )
    (row,) = comparison["rows"]
    assert (row["before"]["unit"], row["after"]["unit"]) == (recorded or "", "BOX")
    assert row["change"] == "review" and row["fields"] == ["unit"]
    assert any("unit" in text.lower() and "RIVET" in text for text in comparison["warnings"])
    _, correction = _correction(
        db,
        reader,
        ReadProductionReview(action="production_review", revision=1, effective_date=date(2026, 12, 24), **identity),
    )
    assert (correction[0]["quantity"], correction[0]["unit"]) == (4, recorded or "")
    packet = {"part_number": "RIVET", "item_number": "2", "qty_per": 4, "refdesmemo": "", "uom": "BOX"}
    (change,) = compare_instructions([packet], correction)
    assert change["change"] == "review" and change["fields"] == ["unit"]
    assert "unit" in change["reason"].lower()
    if not recorded:
        del packet["uom"]
        (unknown,) = compare_instructions([packet], correction)
        assert unknown["change"] == "review" and unknown["fields"] == ["unit"]
    else:
        packet["uom"] = recorded
        assert compare_instructions([packet], correction) == []


@pytest.mark.parametrize("explicit_branch", [True, False])
def test_selected_child_revision_never_joins_totals_in_another_unit(explicit_branch):
    reader = Stock()
    db = Revisions(reader, "EA")
    header, lines = source_structure(reader, "FRAME", analysis_only=True)
    choice = BomBranchChoice(occurrence_path=(lines[0].line_id,), part_number="PANEL", revision=1)
    query = BomAnalysisQuery(
        mode="structure",
        parent_part_number="FRAME",
        source_fingerprint=header["source_fingerprint"],
        as_of=date(2026, 12, 24),
        use_child_drafts=not explicit_branch,
        branch_choices=(choice,) if explicit_branch else (),
    )
    status, result = analysis(reader, db, {}, None, query)
    assert status == 200
    report = result["analysis"]
    assert report["rows"][1]["unit"] == "EA"
    assert report["changes"][0]["fields"] == ["unit"]
    assert [row["part_number"] for row in report["totals"]] == ["PANEL"]
    assert any("BOX" in text and "EA" in text for text in report["warnings"])


def test_changed_child_units_cannot_be_sent_to_purchase_sizing():
    reader = Stock()
    db = Revisions(reader, "EA")
    query = BomAnalysisQuery(
        mode="planning", parent_part_number="FRAME", as_of=date(2026, 12, 24), use_child_drafts=True
    )
    assert analysis(reader, db, {}, None, query) == (409, {"error": "bom_unit_confirmation"})


def test_working_list_retains_units_only_for_the_same_saved_component():
    reader = Stock()
    db = Revisions(reader, "EA")
    identity = selection(reader, "PANEL")
    _, source = source_structure(reader, "PANEL", analysis_only=True)
    edit = source[0].model_copy(update={"reference": "Double check"})
    query = CompareDesigns(
        action="compare_designs",
        before=DesignSelection(**identity),
        after=DesignSelection(**identity, working_lines=(edit,), editor_revision=1),
        match="occurrence",
    )
    comparison = compare_designs(db, reader, query)
    (row,) = comparison["rows"]
    assert row["change"] == "review"
    assert row["before"]["unit"] == "BOX" and row["after"]["unit"] == "EA"
    assert row["after"]["reference"] == "Double check"
    request = BomAnalysisQuery(
        mode="planning",
        lines=(edit,),
        source_fingerprint=identity["source_fingerprint"],
        parent_part_number="PANEL",
        editor_revision=1,
        as_of=date(2026, 12, 24),
    )
    assert analysis(reader, db, {}, None, request) == (409, {"error": "bom_unit_confirmation"})
    same_as_source = request.model_copy(update={"lines": None, "mode": "structure"})
    status, body = analysis(reader, db, {}, None, same_as_source)
    assert status == 200 and body["analysis"]["rows"][0]["unit"] == "EA"
    assert not body["analysis"]["totals"]
    db.saved["lines"][0]["unit"] = "OLD"
    replacement = edit.model_copy(update={"part_number": "WASHER"})
    changed = query.model_copy(update={"after": query.after.model_copy(update={"working_lines": (replacement,)})})
    (row,) = compare_designs(db, reader, changed)["rows"]
    assert row["after"]["part_number"] == "WASHER" and row["after"]["unit"] == "EA"


def test_a_substitute_cannot_be_reviewed_as_four_boxes_on_a_saved_four_piece_line():
    reader = Stock()
    db = Revisions(reader, "EA")
    scope = OccurrenceScope(
        **selection(reader, "PANEL"),
        component="RIVET",
        revision=1,
        occurrence_path=(db.saved["lines"][0]["line_id"],),
    )
    with pytest.raises(BomProblem) as exc:
        resolve_occurrence(db, reader, scope)
    assert exc.value.code == "bom_unit_confirmation"
    assert resolve_occurrence(db, reader, scope.model_copy(update={"revision": 0})).unit == "BOX"

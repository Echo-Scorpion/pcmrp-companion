"""Only public Book decisions should leave a retained preparation."""

import json
from copy import deepcopy
from hashlib import sha256
from pathlib import Path

import pytest
from pydantic import ValidationError

from book_builder.contract_json import read_object
from book_builder.service.api_contract import DocumentNotFound
from book_builder.service.book_api import BookPreparationView, BookStatusQuery
from book_builder.service.book_components import book_review_json
from tests.test_production_planning_baseline import planning_handler as planning_handler
from tests.test_service_book_documents import captured_book as captured_book


@pytest.fixture
def retained(captured_book):  # noqa: F811
    captured = read_object(Path(captured_book[2]["resource"]["path"]).read_bytes())
    # This desktop fixture predates the service's retained root revision.
    unit = captured["packets"][0][1]["units"][0]
    unit["bom_review"] = {"part_number": unit["part_number"], "revision": "A"}
    return captured


def inspect_review(retained, kind, **options):
    query = BookStatusQuery.model_validate_json(json.dumps({
        "job_id": retained["view"]["preparation_id"],
        "inspection": {"kind": kind, **options},
    }))
    payload = book_review_json(retained["view"], retained, query.inspection)
    assert b'"path":' not in payload and b'"customer_name":' not in payload
    return BookPreparationView.model_validate_json(payload).inspection


def test_inspect_retained_model_and_section_choices_without_leaking_paths(retained):
    packet = retained["packets"][0][1]
    model = packet["infos"][0]["model_prefix"]
    first = inspect_review(retained, "units")
    [unit] = first.units
    assert (unit.part_number, unit.family, unit.sales_order) == ("UTLN1000", model, "S1000")
    assert "shipout" in unit.defaults and "shipout" not in unit.sections
    assert "checklist" not in unit.sections and unit.checklist is None
    assert first.work_orders == tuple(retained["work_order_types"])
    packet["scoped_sections"]["checklist"] = True
    retained["templates"]["checklists"][model] = {
        "base": "Family A", "resource": {"artifact": {"sha256": "b" * 64}, "path": "private/template"}
    }
    retained["templates"]["audits"][model] = {"artifact": {"sha256": "c" * 64}}
    [unit] = inspect_review(retained, "units").units
    assert unit.checklist.name == "Family A"
    assert (unit.checklist.sha256, unit.checklist.audit_sha256) == ("b" * 64, "c" * 64)
    assert "checklist" in unit.sections
    with pytest.raises(DocumentNotFound):
        inspect_review(retained, "units", offset=1)


def test_force_shows_every_printed_occurrence_including_a_shared_part_on_two_paths(retained):
    packet = retained["packets"][0][1]
    frame, panel = packet["tree"]
    second = deepcopy(frame)
    second["net_needed"] = 0
    panel["children"] = [second]
    retained["request"]["forced_work_order_part_numbers"] = ["ASSY-FRAME", "BUY-PANEL", "UNKNOWN"]
    saved = deepcopy(retained)
    effect = inspect_review(retained, "forces")
    assert (effect.added, effect.needed, effect.total) == (1, 1, 4)
    by_status = {row.effect: row for row in effect.rows}
    assert by_status["needed"].work_order == 1
    assert by_status["added"].work_order == 2
    assert by_status["added"].net_needed == 0
    assert by_status["added"].route[0] == "UTLN1000"
    assert "BUY-PANEL" in by_status["added"].route[1]
    assert by_status["excluded"].part_number == "BUY-PANEL"
    assert by_status["unmatched"].part_number == "UNKNOWN"
    assert retained == saved
    frame["net_needed"] = 0
    assert inspect_review(retained, "forces").added == 2
    retained["work_order_types"] = []
    assert inspect_review(retained, "forces").added == 0


def test_inspection_keeps_component_browsing_and_waiting_separate():
    body = {"job_id": "a" * 32}
    assert "inspection" not in BookStatusQuery(**body).model_dump()
    for extra in ({"components": {}}, {"wait_ms": 200}, {"wait_for": "components"}):
        with pytest.raises(ValidationError):
            BookStatusQuery(**body, inspection={"kind": "forces"}, **extra)


def changes(before, after, offset=0):
    job = before["view"]["preparation_id"]
    query = BookStatusQuery(
        job_id=job,
        inspection={"kind": "changes", "compare_to": after["view"]["preparation_id"], "offset": offset},
    )
    payload = book_review_json(before["view"], before, query.inspection, comparison=after)
    assert b"customer_name" not in payload and b"output_dir" not in payload
    assert b"ASSY-FRAME.pdf" not in payload
    return BookPreparationView.model_validate_json(payload).inspection


def test_review_diff_uses_retained_drawing_bytes_and_keeps_unchanged_packets(retained):
    # Two reviews can have the same filenames and still contain a revised drawing.
    for number in range(2, 5):
        packet = deepcopy(retained["packets"][0][1])
        packet["part_numbers"] = [f"UTLN100{number}"]
        packet["infos"][0]["part_number"] = packet["part_numbers"][0]
        packet["units"][0]["part_number"] = packet["part_numbers"][0]
        packet["units"][0]["bom_review"]["part_number"] = packet["part_numbers"][0]
        packet["tree"] = [packet["tree"][1]]
        retained["packets"].append([number, packet])
    original = deepcopy(retained)
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "c" * 32
    assert changes(retained, current).unchanged_packets == 4
    current["drawings"]["manifest"]["files"][0]["artifact"]["sha256"] = "f" * 64
    current["packets"][0][1]["tree"][0]["children"][0]["qty_required"] = 6
    result = changes(retained, current)
    assert (result.drawings, result.quantities, result.unchanged_packets) == (1, 1, 3)
    assert result.total == 2 and result.changed_packets == 1 and not result.unknown_packets
    drawing, quantity = sorted(result.rows, key=lambda row: row.aspect)
    assert drawing.aspect == "drawing" and drawing.current == "f" * 64
    assert "ASSY-FRAME" in drawing.route[-1]
    assert quantity.aspect == "quantity" and "6" in quantity.current
    assert "BUY-BOLT" in quantity.route[-1] and quantity.unit == "UTLN1000"
    assert retained == original


def test_review_diff_keeps_fractional_changes_and_repeated_quantity_paths(retained):
    frame = retained["packets"][0][1]["tree"][0]
    frame["children"].append(deepcopy(frame["children"][0]))
    frame["children"][1]["qty_per"] = 1.000001
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "d" * 32
    current["packets"][0][1]["tree"][0]["children"][1]["qty_per"] = 1.000002
    [row] = changes(retained, current).rows
    assert "occurrence 2" in row.route[-1]
    assert "1.000001" in row.previous and "1.000002" in row.current


def test_review_diff_uses_root_revision_units_and_printed_instructions_without_returning_notes(retained):
    packet = retained["packets"][0][1]
    frame = packet["tree"][0]
    frame["refdesmemo"] = "Synthetic instruction A"
    frame["children"][0]["uom"] = "EA"
    original = deepcopy(retained)
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "c" * 32
    new = current["packets"][0][1]
    new["units"][0]["bom_review"]["revision"] = "B"
    new["tree"][0]["refdesmemo"] = "Synthetic instruction B"
    new["tree"][0]["children"][0]["uom"] = "FT"
    new["tree"][0]["children"][0]["comment"] = "Synthetic part note"
    result = changes(retained, current)
    assert result.changed_packets == 1 and result.unchanged_packets == result.unknown_packets == 0
    assert result.total == 4 and result.quantities == 1
    rows = {row.label: row for row in result.rows}
    root = rows["Root BOM revision"]
    assert root.route == ("UTLN1000",) and root.aspect == "revision"
    assert (root.previous, root.current) == ("A", "B")
    measure = rows["Unit of measure"]
    assert "BUY-BOLT" in measure.route[-1] and (measure.previous, measure.current) == ("EA", "FT")
    memo = rows["BOM instructions · SHA-256"]
    assert "ASSY-FRAME" in memo.route[-1]
    assert memo.previous == sha256(b"Synthetic instruction A").hexdigest()
    assert memo.current == sha256(b"Synthetic instruction B").hexdigest()
    assert rows["Part comments · SHA-256"].current == sha256(b"Synthetic part note").hexdigest()
    assert "Synthetic" not in result.model_dump_json()
    assert retained == original


def test_review_diff_preserves_unknown_for_uncaptured_root_and_component_evidence(retained):
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "d" * 32
    old = retained["packets"][0][1]
    del old["units"][0]["bom_review"]
    del old["tree"][0]["refdesmemo"]
    del old["tree"][0]["children"][0]["uom"]
    del old["tree"][0]["children"][0]["comment"]
    saved = deepcopy(retained)
    result = changes(retained, current)
    assert result.unknown_packets == 1 and result.unchanged_packets == result.changed_packets == 0
    assert {row.label for row in result.rows} == {
        "Root BOM revision", "Unit of measure", "BOM instructions · SHA-256", "Part comments · SHA-256"
    }
    assert all(row.aspect == "unknown" and row.previous is None for row in result.rows)
    assert retained == saved


def test_two_historical_books_with_no_root_evidence_are_not_confirmed_unchanged(retained):
    del retained["packets"][0][1]["units"][0]["bom_review"]
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "d" * 32
    result = changes(retained, current)
    assert result.unknown_packets == 1 and result.unchanged_packets == 0
    [row] = result.rows
    assert row.aspect == "unknown" and row.label == "Root BOM revision"
    assert row.previous is row.current is None


def test_review_diff_matches_each_root_in_a_combined_packet_by_identity(retained):
    packet = retained["packets"][0][1]
    packet["combined"] = True
    packet["part_numbers"].append("KIT-SECOND")
    packet["units"].append(
        {"part_number": "KIT-SECOND", "bom_review": {"part_number": "KIT-SECOND", "revision": "C"}}
    )
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "e" * 32
    units = current["packets"][0][1]["units"]
    units.reverse()
    assert changes(retained, current).unchanged_packets == 1
    units[0]["bom_review"]["revision"] = "D"
    [row] = changes(retained, current).rows
    assert row.route == ("KIT-SECOND",) and (row.previous, row.current) == ("C", "D")
    units[0]["bom_review"]["part_number"] = "OTHER-ROOT"
    result = changes(retained, current)
    assert result.unknown_packets == 1 and result.rows[0].current is None


def test_review_diff_retains_packet_choices_and_unknown_drawing_inputs(retained):
    current = deepcopy(retained)
    current["view"]["preparation_id"] = "b" * 32
    retained["drawings"]["manifest"]["files"] = []
    packet = current["packets"][0][1]
    packet["tree"][0]["rev_level"] = "ECN-2"
    packet["scoped_sections"]["shipout"] = True
    current["request"]["forced_work_order_part_numbers"] = ["ASSY-FRAME"]
    result = changes(retained, current)
    assert result.unknown_packets == 1 and result.unchanged_packets == 0
    assert {"unknown", "revision", "section", "work_order"} <= {row.aspect for row in result.rows}
    with pytest.raises(ValidationError):
        BookStatusQuery(job_id="a" * 32, inspection={"kind": "changes"})
    with pytest.raises(ValidationError):
        BookStatusQuery(job_id="a" * 32, inspection={"kind": "units", "compare_to": "b" * 32})

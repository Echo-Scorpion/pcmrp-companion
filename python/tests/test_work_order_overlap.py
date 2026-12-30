"""The overlap check uses the retained Book's renderer selection, never all BOM lines."""

from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as View

import pytest
from pydantic import ValidationError

from book_builder.contract_json import read_object
from book_builder.service.individual_queries import IndividualSeparateRequest
from book_builder.service.work_order_overlap import book_overlap
from tests.test_production_planning_baseline import planning_handler  # noqa: F401
from tests.test_service_book_documents import captured_book  # noqa: F401

BOOK = "3" * 32
PREPARATION = "4" * 32


def assembly(part, rev, net=2, required=7, kind="Weld"):
    return dict(
        part_number=part, description="Bracket", model_no="", rev_level=rev, level=1,
        qty_per=1, qty_required=required, on_hand=0, effective_available=0, part_assy="A",
        locate="", uom="EA", item_number="01", refdesmemo="", net_needed=net, ticket_type=kind,
        children=[], override_print_file="must stay private",
    )


def build(order, *nodes):
    return dict(sales_order=order, part_numbers=["ROOT"], tree=list(nodes), work_order_count=len(nodes))


def book(*builds):
    return {
        "version": 1, "view": {"preparation_id": PREPARATION},
        "planning": {"as_of_date": "2026-12-24"},
        "work_order_types": ["Weld"], "request": {"forced_work_order_part_numbers": ["FORCED"]},
        "packets": list(enumerate(builds)),
    }


def manual(rev="R1"):
    return View(packets=[View(part_number=part, qty=3, root=View(rev_level=rev)) for part in ("BRKT", "FORCED")])


def test_selected_build_and_revision_are_not_inferred_from_a_part_alone():
    selected = manual()
    original = book(
        build("SO1", assembly("BRKT", "R1"), assembly("BRKT", "R1", 0), assembly("OTHER", "R1")),
        build("SO2", assembly("BRKT", "R2"), assembly("BRKT", "")),
        build("SO3", assembly("BRKT", "R1", kind="Disabled")),
        build("", assembly("BRKT", "R1")),
    )
    snapshot = deepcopy(original)
    result = book_overlap(BOOK, original, selected)
    assert result.job_id == BOOK and result.preparation_id == PREPARATION and result.generated
    first, second, third, fourth = result.builds
    assert first.packet_number == 1 and first.sales_order == "SO1" and first.unit_parts == ("ROOT",)
    assert len(first.lines) == 1 and first.lines[0].quantity == "2"
    assert first.lines[0].match == "same_revision" and selected.packets[0].qty == 3
    assert [line.match for line in second.lines] == ["different_revision", "unknown_revision"]
    assert third.lines == () and fourth.sales_order == ""
    assert original == snapshot and "private" not in result.model_dump_json()
    assert book_overlap(BOOK, original, manual("")).builds[0].lines[0].match == "unknown_revision"


def test_forced_and_repeated_occurrences_keep_renderer_quantities_separate_by_revision():
    nested = assembly("OTHER", "A")
    nested["children"] = [assembly("BRKT", "R1", 0.2)]
    captured = book(build("SO1", assembly("FORCED", "R1", 0, 4), assembly("BRKT", "R1", 0.1), nested))
    match = book_overlap(PREPARATION, captured, manual())
    assert not match.generated
    assert [(row.part_number, row.quantity, row.occurrences) for row in match.builds[0].lines] == [
        ("FORCED", "4", 1), ("BRKT", "0.3", 2)
    ]
    assert match.contains(1) and not match.contains(2)


def test_real_synthetic_book_capture_matches_its_printable_frame(captured_book):  # noqa: F811
    _, _, prepared, _, _, _ = captured_book
    captured = read_object(Path(prepared["resource"]["path"]).read_bytes())
    selected = View(packets=[View(part_number="ASSY-FRAME", qty=3, root=View(rev_level=""))])
    result = book_overlap(prepared["view"]["preparation_id"], captured, selected)
    [build] = result.builds
    assert build.sales_order == "S1000" and build.unit_parts == ("UTLN1000",)
    [line] = build.lines
    assert line.part_number == "ASSY-FRAME" and line.match == "unknown_revision"


@pytest.mark.parametrize("change", [{"reason": " "}, {"packet_number": 0}, {"qty": 2}, {"job_id": BOOK}])
def test_repeat_is_only_a_reason_and_an_existing_packet_reference(change):
    value = {"book_job_id": BOOK, "packet_number": 1, "reason": "Separate repair"}
    assert IndividualSeparateRequest.model_validate(value).reason == "Separate repair"
    with pytest.raises(ValidationError):
        IndividualSeparateRequest.model_validate(value | change)

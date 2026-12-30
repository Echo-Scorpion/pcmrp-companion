"""Exercise the same row and PDF paths used by retained Work Orders and Reports, with synthetic parts."""

import json
from decimal import Decimal
from itertools import permutations, product
from pathlib import Path
from uuid import UUID

import pytest
from pypdf import PdfReader

from book_builder.document_preparation import (
    ReportSelectionError,
    prepared_json_value,
    prepared_node,
    report_content_request,
    report_table_id,
    restored_node,
    select_report_items,
)
from book_builder.make_report import generate_make_report
from book_builder.pdf_generator import generate_standalone_work_order
from book_builder.production_catalog import PrintResolution
from book_builder.production_work_orders import _render_individual_packets, packet_reference
from book_builder.work_order_requirements import capture_manual_requirements
from pcmrp.models import BomNode


def _node(part, *, qty=1, description="Frame", children=None):
    return BomNode(
        part_number=part,
        description=description,
        model_no="",
        rev_level="A",
        level=0,
        qty_per=qty,
        qty_required=qty,
        on_hand=0,
        effective_available=0,
        part_assy="A",
        locate="CELL-1",
        uom="EA",
        item_number="01",
        refdesmemo="",
        net_needed=0,
        children=children or [],
    )


def _render(directory, orders):
    prepared = [(part, qty, _node(part, qty=qty)) for part, qty in orders]
    return _render_individual_packets(
        prepared,
        [],
        [PrintResolution(part) for part, _ in orders],
        {"files": []},
        str(directory),
        "2026-11-05",
        UUID(int=1),
    )


def test_each_packet_and_combined_page_survive_windows_filename_aliases(tmp_path):
    # Different real part numbers can share one display filename after Windows substitutions.
    for index, labels in enumerate([("A/B", "A_B"), ("_CON", "CON"), ("A", "A."), ("A:B", "A?B", "A_B")]):
        for offset in range(len(labels)):
            ordered = labels[offset:] + labels[:offset]
            orders = [(part, 3) for part in ordered]
            result = _render(tmp_path / f"r{index}{offset}", orders)
            paths = [Path(row["output_path"]) for row in result["packets"]]
            assert len({p.name.casefold() for p in paths}) == len(orders), ordered
            merged = PdfReader(result["merged_path"])
            for number, ((part, _), path, sheet) in enumerate(zip(orders, paths, merged.pages, strict=True), 1):
                [single] = PdfReader(path).pages
                text = single.extract_text()
                assert sheet.extract_text() == text
                assert f"{part}  Rev A" in text
                assert packet_reference(UUID(int=1), number) in text


def _row(index, kind="FAB"):
    return {
        "part_number": f"WP{index:03d}",
        "ticket_type": kind,
        "description": f"Frame {index}",
        "qty_required": index + 0.25,
        "on_hand": -0.125,
        "net_needed": index + 0.375,
    }


def test_report_puts_every_reviewed_part_in_exactly_one_case_insensitive_section(tmp_path):
    for index, kinds in enumerate([["FAB", "Fab"], ["fab", "FAB", "Fab", "SAW"], ["Saw", "saw", "CUT"]]):
        rows = [_row(number, kind) for number, kind in enumerate(kinds)]
        path = generate_make_report([], ["ROOT"], str(tmp_path / str(index)), production_order_items=rows)
        text = "\n".join(page.extract_text() for page in PdfReader(path).pages)
        for row in rows:
            assert text.splitlines().count(row["part_number"]) == 1, text


def test_report_keeps_source_punctuation_as_text_and_uses_a_single_safe_filename(tmp_path):
    for index, name in enumerate(["A/B", "L:R", "R<FOOT>", "A" * 256]):
        folder = tmp_path / str(index)
        row = _row(index, "TYPE<LOW>")
        row["description"] = "Angle <LEFT> & pin"
        path = Path(generate_make_report([], [name], str(folder), production_order_items=[row]))
        assert path.parent == folder
        text = "\n".join(page.extract_text() for page in PdfReader(path).pages)
        title = text.split("TYPE<LOW> (", 1)[0]
        assert "".join(title.split()) == "PRODUCTIONORDERREPORT-" + name
        assert row["description"] in text
        assert row["ticket_type"] + " (" in text


def test_repeated_manual_part_sheets_keep_the_original_quantity_and_packet_position(tmp_path):
    # Old individual callers could supply the same part more than once. Each physical page
    # must still describe its own request, independently of the desktop's earlier consolidation.
    for index, order in enumerate(permutations([1, 3, 12])):
        result = _render(tmp_path / str(index), [("FRAME", qty) for qty in order])
        pages = PdfReader(result["merged_path"]).pages
        assert len(pages) == len(order)
        for number, (expected, packet, page) in enumerate(zip(order, result["packets"], pages, strict=True), 1):
            lines = page.extract_text().splitlines()
            assert lines[lines.index("CELL-1") + 1] == str(expected)
            assert packet["qty"] == expected
            assert packet_reference(UUID(int=1), number) in lines
            assert PdfReader(packet["output_path"]).pages[0].extract_text() == page.extract_text()


def test_direct_signed_occurrences_reconcile_unit_previews_and_retained_print_totals():
    # Independent model in quarter units: remove corrections from the end, never credit
    # a different part, and never print a negative pull. Keep the same item number on purpose.
    for entries in product((-8, -1, 0, 3, 4, 7), repeat=3):
        amounts = [max(value, 0) for value in entries]
        debt = sum(max(0, -value) for value in entries)
        for index in reversed(range(3)):
            cancelled = min(debt, amounts[index])
            amounts[index] -= cancelled
            debt -= cancelled
        for quantity in (1, 3, 100):
            children = [_node("CLIP", qty=units / 4) for units in entries]
            children.insert(1, _node("PIN", qty=0.25))
            root = _node("FRAME", qty=quantity, children=children)
            capture_manual_requirements(root, quantity)
            retained = restored_node(json.loads(json.dumps(prepared_node(root), default=prepared_json_value)))
            assert [child.part_number for child in retained.children] == ["CLIP", "PIN", "CLIP", "CLIP"]
            for child, expected in zip(retained.children, [amounts[0], 1, *amounts[1:]], strict=True):
                assert child.qty_required * 4 == expected, entries
                printed = child.work_order_total
                if printed is None:
                    printed = Decimal(str(child.qty_per)) * quantity
                assert printed * 4 == expected * quantity, entries


def test_work_order_page_keeps_adjusted_totals_and_literal_shop_instructions(tmp_path):
    for qty in (1, 3, 7):
        root = _node(
            "FRAME",
            qty=qty,
            children=[
                _node("CLIP", qty=1.5, description="Outer <LEFT> & hook"),
                _node("CLIP", qty=1, description="Inner <RIGHT>"),
                _node("CLIP", qty=-0.25, description="Option"),
            ],
        )
        root.refdesmemo = "Use <BLUE> fixture & clamp"
        capture_manual_requirements(root, qty)
        [page] = PdfReader(generate_standalone_work_order(root, qty, str(tmp_path))).pages
        lines = page.extract_text().splitlines()
        assert root.refdesmemo in lines
        for child, per, total in zip(root.children, [1.5, 1, -0.25], [1.5, 0.75, 0], strict=True):
            start = lines.index(child.description)
            assert lines[start + 2 : start + 4] == [f"{per:.2f}", f"{qty * total:.2f}"]


def test_every_reviewed_report_subsequence_reuses_only_original_quantities_and_respects_filters():
    rows = [_row(0, "FAB"), _row(1, "SAW"), _row(2, "FAB")]
    rows[0]["net_needed"] = 0
    plan = {"snapshot_id": "S", "policy_version": "P", "as_of_date": "2026-11-05"}
    scope = {"aerials": ["ROOT"]}
    table = report_table_id(scope, plan, rows)
    inputs = {"items": rows, "aerial_parts": ["ROOT"], "table_id": table}
    original = [dict(row) for row in rows]
    for count in range(4):
        for subset in permutations(range(3), count):
            selected = [rows[i]["part_number"] for i in subset]
            for needs, kinds in product((False, True), ([], ["fab"], ["saw"], ["fab", "saw"])):
                request = report_content_request(
                    dict(scope, table_id=table, visible_parts=selected, filter_types=kinds, filter_needs_only=needs)
                )
                expected = [
                    original[i]
                    for i in subset
                    if (not needs or i != 0) and (not kinds or ("saw" if i == 1 else "fab") in kinds)
                ]
                assert select_report_items(inputs, request) == expected
                for bad in (selected + ["UNKNOWN"], [*selected, "WP000", "WP000"]):
                    with pytest.raises(ReportSelectionError) as failure:
                        select_report_items(inputs, dict(request, visible_parts=bad))
                    assert failure.value.code == "invalid_rows"
            for field in ("qty_required", "net_needed", "on_hand"):
                updated = [dict(row) for row in rows]
                updated[1][field] += 1
                changed = dict(inputs, items=updated, table_id=report_table_id(scope, plan, updated))
                with pytest.raises(ReportSelectionError) as failure:
                    select_report_items(changed, request)
                assert failure.value.code == "stale_table"
    assert rows == original

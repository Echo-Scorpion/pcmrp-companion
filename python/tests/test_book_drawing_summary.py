"""Production Book drawing counts at the in-process JSON-RPC boundary."""

from collections import Counter
from itertools import count
from pathlib import Path

import pytest

from book_builder import book_assembler
from pcmrp.models import BomNode, TicketType
from tests.pdf_fixtures import write_pdf
from tests.test_production_planning_baseline import _rpc, planning_handler  # noqa: F401


def _component(number):
    kind = TicketType.FAB if number in {"TAB", "PAIR"} else TicketType.WELD
    stock = 1 if number == "STOCK" else 0
    node = BomNode(number, number, "", "A", 0, 1, 1, stock, stock, "A", "", "EA", "0001", "", 1 - stock, kind, [])
    if number == "OMIT":
        node.override_has_print = False
    return node


def _blank_pages(monkeypatch):
    # Keep selection, drawing capture, section accounting and PDF merging real.
    # Replace only the cover, divider and Work Order page painters.
    serial = count()

    def blank(directory):
        path = Path(directory) / f"page-{next(serial)}.pdf"
        write_pdf(path)
        return str(path)

    def sheet(_first, _second, directory, *_args, **_kwargs):
        return blank(directory)

    monkeypatch.setattr(book_assembler, "generate_cover_page", sheet)
    monkeypatch.setattr(book_assembler, "generate_work_order", sheet)
    monkeypatch.setattr(book_assembler, "generate_section_divider", lambda _kind, directory, **_: blank(directory))


@pytest.mark.parametrize(
    "packets, selected_types, orders, found, missing",
    [
        pytest.param([["FRAME", "TAB"]], [], [], [], [], id="no-types"),
        pytest.param([[], ["STOCK"]], ["WELD"], [], [], [], id="empty-tree-and-covered-demand"),
        pytest.param([["OMIT"]], ["WELD"], ["OMIT"], [], [], id="explicit-omission"),
        pytest.param([["FRAME", "TAB"]], ["WELD"], ["FRAME"], ["FRAME"], [], id="two-files-one-hit"),
        pytest.param([["FRAME", "TAB"]], ["FAB"], ["TAB"], [], ["TAB"], id="missing-then-added"),
        pytest.param([["PAIR"]], ["FAB"], ["PAIR"], ["PAIR"], ["PAIR"], id="good-and-two-bad-files"),
        pytest.param(
            [["FRAME", "TAB"], [], ["FRAME", "TAB"], ["STOCK"]],
            ["WELD", "FAB"],
            ["FRAME", "TAB", "FRAME", "TAB"],
            ["FRAME", "FRAME"],
            ["TAB", "TAB"],
            id="repeated-parts-and-empty-last-group",
        ),
        pytest.param(
            [["PAIR", "OMIT"], ["FRAME", "TAB"]],
            ["WELD", "FAB"],
            ["PAIR", "OMIT", "FRAME", "TAB"],
            ["PAIR", "FRAME"],
            ["PAIR", "TAB"],
            id="combined-outcomes",
        ),
    ],
)
def test_production_book_ipc_reconciles_reviewed_drawing_occurrences(
    planning_handler,  # noqa: F811
    tmp_path,
    monkeypatch,
    packets,
    selected_types,
    orders,
    found,
    missing,
):
    """Each reviewed Work Order can contribute one hit, one miss, both, or neither."""
    _blank_pages(monkeypatch)
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    # TAB-OLD is an unrelated part. It cannot satisfy the missing TAB association.
    for name in ("FRAME", "FRAME-Page 2", "PAIR", "OMIT", "TAB-OLD"):
        write_pdf(drawings / f"{name}.pdf", title=name)
    for page in (2, 3):
        (drawings / f"PAIR-Page {page}.pdf").write_bytes(b"synthetic unreadable page")

    books = planning_handler._get_production_documents()
    # The synthetic parts have no inventory lead-time records.
    monkeypatch.setattr(books._planning, "resolved_parts", lambda _parts: {})
    monkeypatch.setattr(books, "_resolve_templates_path", lambda: None)
    monkeypatch.setattr(books, "_shared_output_path", lambda: None)

    def plan(units):
        assert len(units) == len(packets)
        metadata = {
            "mode": "synthetic",
            "authoritative_path": "canonical",
            "writes_permitted": False,
            "snapshot_id": "drawing-fixture",
            "as_of_date": "2026-12-01",
            "policy_version": "fixture",
            "selections": [{"root_planning": {}} for _ in units],
        }
        return metadata, [[_component(part) for part in packet] for packet in packets]

    monkeypatch.setattr(books, "_plan_book_unit_trees", plan)
    monkeypatch.setattr(
        books,
        "_resolve_book_units",
        lambda request: [{"unit_type": "aerial", "part_number": root} for root in request["aerials"]],
    )
    request = {
        "aerials": [f"UNIT-{index}" for index in range(len(packets))],
        "drawings_path": str(drawings),
        "output_path": str(tmp_path / "out"),
        "work_order_types": selected_types,
        "sections": {
            "cover": True,
            "checklist": False,
            "shortage": False,
            "shipout": False,
            "top_level_bom": False,
            "expanded_boms": False,
            "bom_comments": False,
            "production_orders_report": False,
        },
    }
    review = _rpc(planning_handler, "preflight_check", request)
    assert review["missing_drawings"] == sorted(set(missing))
    # A later catalog change must not erase the operator's reviewed warning.
    write_pdf(drawings / "TAB.pdf", title="Added after preflight")
    delivery = {
        **request,
        "delivery_mode": "pdf",
        "idempotency_key": "book-drawing-summary",
        "preparation_id": review["preparation_id"],
        "accepted_warning_ids": review["warning_ids"],
    }
    result = _rpc(planning_handler, "deliver_production_book", delivery)
    assert result["status"] == "completed", result
    replay = _rpc(planning_handler, "deliver_production_book", delivery)
    assert replay["replayed"] is True
    saved = _rpc(planning_handler, "get_production_document_delivery", {"delivery_id": result["delivery_id"]})

    for receipt in (result, replay, saved):
        assert receipt["status"] == "completed"
        assert receipt["delivery_id"] == result["delivery_id"]
        assert receipt["preparation_id"] == review["preparation_id"]
        assert type(receipt["drawings_found"]) is int and type(receipt["drawings_missing"]) is int
        assert receipt["drawings_found"] == len(found)
        assert receipt["drawings_missing"] == len(missing)
        assert receipt["missing_part_numbers"] == missing
        names = [section["name"] for section in receipt["sections"]]
        assert Counter(n[3:] for n in names if n.startswith("wo_")) == Counter(orders)
        assert Counter(n for n in names if n.startswith("drawing_")) == Counter(
            ["drawing_FRAME_p1", "drawing_FRAME_p2"] * found.count("FRAME") + ["drawing_PAIR"] * found.count("PAIR")
        )
        problems = [(p["part_number"], p["reason"], p["filename"]) for p in receipt["drawing_problems"]]
        assert Counter(problems) == Counter(
            [("TAB", "no_association", "")] * missing.count("TAB")
            + [("PAIR", "unreadable_file", f"PAIR-Page {page}.pdf") for page in (2, 3)] * missing.count("PAIR")
        )

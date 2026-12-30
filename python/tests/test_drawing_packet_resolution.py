"""Packet-level parity between preflight, Book and manual Work Orders."""

import pytest
from pypdf import PdfReader

from tests.book_preparation import render_reviewed_book
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


def test_preflight_uses_selected_work_orders_and_print_exclusions(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    handler.db.set_config("drawings_path", str(root))
    params = {
        "aerials": ["UTLN1000"],
        "sections": {"work_orders": {"WELD": True}, "checklist": False},
    }
    assert handler.handle_preflight_check(params)["missing_drawings"] == ["ASSY-FRAME"]
    assert handler.handle_preflight_check({**params, "work_order_types": []})["missing_drawings"] == []
    handler.db.set_override("ASSY-FRAME", has_print=False)
    assert handler.handle_preflight_check(params)["missing_drawings"] == []


def test_print_exclusion_does_not_hide_drawing_association(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    drawing(tmp_path / "ASSY-FRAME.pdf")
    handler.db.set_config("drawings_path", str(tmp_path))
    handler.db.set_override("ASSY-FRAME", has_print=False)
    catalog = handler._production_catalog
    assert len(catalog.list_drawings({"query": "ASSY-FRAME"})) == 1
    assert catalog.query_inventory({"search": "ASSY-FRAME"})["items"][0]["has_drawing"] is True
    documents = handler._get_production_documents()
    params = {"items": [{"part_number": "ASSY-FRAME", "qty": 1}]}
    assert handler.handle_request("preflight_check", params)["missing_drawings"] == []
    packet = documents.generate_individual_work_orders(params)["packets"][0]
    assert packet["drawing_exclusion"] == "explicit_exclusion"
    assert packet["has_drawing"] is False


def test_custom_drawings_agree_in_preflight_book_and_individual(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    drawing(root / "CUSTOM.pdf", "CUSTOM FIRST PAGE", "CUSTOM SECOND PAGE")
    drawing(root / "CUSTOM-Page 2.pdf", "UNSELECTED SUFFIX")
    handler.db.set_config("drawings_path", str(root))
    handler.db.set_override("ASSY-FRAME", print_file="CUSTOM.pdf")
    request = {"aerials": ["UTLN1000"], "sections": {"work_orders": {"WELD": True}, "checklist": False}}
    assert handler.handle_preflight_check(request)["missing_drawings"] == []
    documents = handler._get_production_documents()
    book = documents.generate_production_book({**request, "delivery_mode": "pdf"})
    individual = documents.generate_individual_work_orders({"items": [{"part_number": "ASSY-FRAME", "qty": 3}]})
    for filename in (book["output_path"], individual["merged_path"]):
        text = [page.extract_text() for page in PdfReader(filename).pages]
        assert sum("CUSTOM FIRST PAGE" in page for page in text) == 1
        index = next(i for i, page in enumerate(text) if "CUSTOM FIRST PAGE" in page)
        assert "CUSTOM SECOND PAGE" in text[index + 1]
        assert all("UNSELECTED SUFFIX" not in page for page in text)


def test_partial_bad_drawing_has_same_warning_and_order_in_all_packets(planning_handler, tmp_path):  # noqa: F811
    handler = planning_handler
    root = tmp_path / "request-drawings"
    root.mkdir()
    drawing(root / "ASSY-FRAME-Page 10.pdf", "PAGE TEN")
    drawing(root / "ASSY-FRAME.pdf", "BASE ONE", "BASE TWO")
    drawing(root / "ASSY-FRAME-Instructions-Layout.pdf", "INSTRUCTIONS LAST")
    (root / "ASSY-FRAME-Page 2.pdf").write_bytes(b"invalid drawing")
    handler.db.set_config("drawings_path", str(tmp_path / "wrong-folder"))
    params = {"drawings_path": str(root), "sections": {"checklist": False}, "aerials": ["UTLN1000"]}
    manual = {"drawings_path": str(root), "items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    expected = [{"part_number": "ASSY-FRAME", "filename": "ASSY-FRAME-Page 2.pdf", "reason": "unreadable_file"}]
    documents = handler._get_production_documents()
    for request in (params, manual):
        assert handler.handle_request("preflight_check", request)["drawing_problems"] == expected
    book = render_reviewed_book(documents, params)
    checked = handler.handle_request("preflight_check", manual)
    individual = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **manual,
            "delivery_mode": "pdf",
            "idempotency_key": "partial-drawing-confirmed",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert individual["status"] == "completed", individual
    for result, key in ((book, "output_path"), (individual, "merged_path")):
        assert result["drawing_problems"] == expected
        markers = [page.extract_text().strip() for page in PdfReader(result[key]).pages]
        assert [text for text in markers if text in {"BASE ONE", "BASE TWO", "PAGE TEN", "INSTRUCTIONS LAST"}] == [
            "BASE ONE",
            "BASE TWO",
            "PAGE TEN",
            "INSTRUCTIONS LAST",
        ]


@pytest.mark.parametrize("mode", ["pdf", "print"])
def test_book_uses_captured_drawing_when_source_vanishes_after_selection(
    planning_handler,  # noqa: F811
    tmp_path,
    monkeypatch,
    mode,
):
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "ASSY-FRAME.pdf")
    handler.db.set_config("drawings_path", str(root))
    documents = handler._get_production_documents()
    original = documents._generate_packet_sections

    def remove_after_selection(*args, **kwargs):
        result = original(*args, **kwargs)
        selected.unlink()
        return result

    monkeypatch.setattr(documents, "_generate_packet_sections", remove_after_selection)
    result = documents.generate_production_book(
        {"aerials": ["UTLN1000"], "sections": {"checklist": False}, "delivery_mode": mode}
    )
    paths = [job["output_path"] for job in result["print_jobs"]] if mode == "print" else [result["output_path"]]
    assert any("SYNTHETIC DRAWING" in page.extract_text() for path in paths for page in PdfReader(path).pages)
    assert len(result["drawing_resources"]["files"]) == 1


@pytest.mark.parametrize("excluded", [False, True])
def test_forced_packet_root_retains_captured_print_override(planning_handler, tmp_path, monkeypatch, excluded):  # noqa: F811
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    drawing(root / "CUSTOM.pdf", "ROOT CUSTOM DRAWING")
    handler.db.set_config("drawings_path", str(root))
    handler.db.set_override("ASSY-FRAME", has_print=not excluded, print_file="CUSTOM.pdf")
    documents = handler._get_production_documents()
    monkeypatch.setattr(
        documents,
        "_resolve_book_units",
        lambda _params: [
            {"part_number": "ASSY-FRAME", "unit_type": "part_order", "sales_order": "", "qty": 1},
        ],
    )
    params = {
        "sales_order": ["S1000"],
        "forced_work_order_part_numbers": ["ASSY-FRAME"],
        "sections": {"checklist": False, "work_orders": {"WELD": True}},
    }
    assert handler.handle_request("preflight_check", params)["missing_drawings"] == []
    result = documents.generate_production_book(params)
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert ("ROOT CUSTOM DRAWING" in text) is not excluded

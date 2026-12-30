"""Document generation preserves its public packet contracts outside IPC."""

import tempfile
from copy import deepcopy
from pathlib import Path

import pytest
from pypdf import PdfReader
from reportlab.pdfgen import canvas

from book_builder.pcmrp_snapshot_service import PcmrpSnapshot
from book_builder.production_catalog import ProductionCatalog
from book_builder.production_documents import ProductionDocuments
from book_builder.production_planning_service import ProductionPlanning
from pcmrp.db import LocalDB
from tests.book_preparation import render_reviewed_book
from tests.test_production_planning_baseline import SanitizedPlanningReader, planning_handler  # noqa: F401


def test_report_owner_renders_canonical_full_demand_and_keeps_prior_output(
    planning_handler,  # noqa: F811
):
    documents = planning_handler._get_production_documents()
    params = {"aerials": ["UTLN1000"], "filter_needs_only": False}
    first = documents.generate_make_report(params)
    first_bytes = Path(first["output_path"]).read_bytes()
    pdf = PdfReader(first["output_path"])
    text = "\n".join(page.extract_text() for page in pdf.pages)
    assert len(pdf.pages) == 1
    assert "ASSY-FRAME" in text and "WELDED FRAME" in text
    # The Report uses the order's full demand of three, with two eligible on
    # hand and one to make; it must not adopt Book's one-unit selection rule.
    assert "\n3\n2\n1\n" in text
    second = documents.generate_make_report(params)
    assert second["output_path"] != first["output_path"]
    assert Path(first["output_path"]).read_bytes() == first_bytes
    assert planning_handler.db.list_jobs() == []


def test_book_owner_preserves_ordered_work_order_drawings_and_report_without_printing(
    planning_handler,  # noqa: F811
    tmp_path,
):
    drawings = tmp_path / "book-drawings"
    drawings.mkdir()
    drawing = canvas.Canvas(str(drawings / "ASSY-FRAME.pdf"))
    for marker in ("BOOK DRAWING FIRST PAGE", "BOOK DRAWING SECOND PAGE"):
        drawing.drawString(72, 720, marker)
        drawing.showPage()
    drawing.save()
    planning_handler.handle_request("set_config", {"key": "drawings_path", "value": str(drawings)})
    documents = planning_handler._get_production_documents()
    params = {"aerials": ["UTLN1000"], "sections": {"checklist": False, "production_orders_report": True}}
    groups = documents.generate_production_book({**params, "delivery_mode": "print"})["print_jobs"]
    work_order = next(group for group in groups if group["section_names"][0] == "wo_ASSY-FRAME")
    assert work_order["staple"] is True
    packet = PdfReader(work_order["output_path"])
    assert len(packet.pages) == 3
    assert "ASSY-FRAME" in packet.pages[0].extract_text()
    assert "BOOK DRAWING FIRST PAGE" in packet.pages[1].extract_text()
    assert "BOOK DRAWING SECOND PAGE" in packet.pages[2].extract_text()
    assert groups[-1]["section_names"] == ["production_orders_report"]
    assert groups[-1]["staple"] is True
    book = documents.generate_production_book({**params, "delivery_mode": "pdf"})
    book_pages = [page.extract_text() for page in PdfReader(book["output_path"]).pages]
    group_pages = [page.extract_text() for group in groups for page in PdfReader(group["output_path"]).pages]
    assert book_pages == group_pages
    assert len(book_pages) == 11
    assert planning_handler.db.list_jobs() == []


@pytest.mark.parametrize("workflow", ["book", "report"])
def test_warmed_book_and_report_use_rebound_source_and_output_adapters(
    planning_handler,  # noqa: F811
    tmp_path,
    monkeypatch,
    workflow,
):
    handler = planning_handler
    documents = handler._get_production_documents()
    generate = (
        (lambda params: render_reviewed_book(documents, params))
        if workflow == "book"
        else documents.generate_make_report
    )
    params = {"sales_order": ["S1000"], "sections": {"checklist": False}}
    first = generate(params)
    original = Path(first["output_path"]).read_bytes()
    assert "WELDED FRAME" in "\n".join(page.extract_text() for page in PdfReader(first["output_path"]).pages)

    tables = deepcopy(handler.reader._tables)
    next(part for part in tables["PARTMAST"] if part["PARTNO"] == "ASSY-FRAME")["DESCRIPT"] = "REBOUND BOOK FRAME"
    source = tmp_path / "new-book-source"
    replacement = SanitizedPlanningReader(tables, source)
    monkeypatch.setattr("book_builder.pcmrp_snapshot_service.PcmrpReader", lambda _path: replacement)
    output = tmp_path / "new-book-output"
    shared = tmp_path / "shared-book-output"
    shared.mkdir()
    for key, value in {"pcmrp_path": source, "output_path": output, "shared_output_path": shared}.items():
        handler.handle_request("set_config", {"key": key, "value": str(value)})
    assert handler.handle_request("refresh_data", {})["offline"] is False

    second = generate(params)
    assert Path(second["output_path"]).is_relative_to(output)
    text = "\n".join(page.extract_text() for page in PdfReader(second["output_path"]).pages)
    assert "REBOUND BOOK FRAME" in text and "WELDED FRAME" not in text
    assert Path(first["output_path"]).read_bytes() == original
    if workflow == "book":
        assert Path(second["shared_copy"]).is_relative_to(shared)
        assert Path(second["shared_copy"]).read_bytes() == Path(second["output_path"]).read_bytes()


@pytest.fixture
def document_sources(tmp_path):
    db = LocalDB(str(tmp_path / "local.db"))
    db.set_config("refresh_interval_seconds", "0")
    snapshot = PcmrpSnapshot(
        snapshot_db_path=str(tmp_path / "snapshot.db"),
        local_db=db,
        get_backend=lambda: db,
        emit_event=lambda *_args: None,
        on_refreshed=lambda: None,
    )
    snapshot.source = SanitizedPlanningReader(
        {
            "PARTMAST": [
                {"PARTNO": "ASSY", "DESCRIPT": "MANUAL ASSEMBLY", "PART_ASSY": "A", "LOCATE": "WELD", "ONHAND": 100},
                {"PARTNO": "BOLT", "DESCRIPT": "TEST BOLT", "PART_ASSY": "P", "LOCATE": "STORES", "ONHAND": 0},
            ],
            "BOM": [{"BOMNO": "ASSY", "PARTNO": "BOLT", "QTY": 2, "ITEMNO": "001"}],
            "SALES": [],
        },
        tmp_path / "synthetic",
    )
    snapshot.refresh()
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing = canvas.Canvas(str(drawings / "ASSY.pdf"))
    for marker in ("DRAWING FIRST PAGE", "DRAWING SECOND PAGE"):
        drawing.drawString(72, 720, marker)
        drawing.showPage()
    drawing.save()
    try:
        yield snapshot, db, drawings
    finally:
        snapshot.close()
        db.close()


def test_individual_owner_keeps_manual_quantity_direct_bom_and_drawing_order(document_sources, tmp_path):
    snapshot, db, drawings = document_sources
    planning = ProductionPlanning(snapshot_reader=snapshot.reader, db=db)
    documents = ProductionDocuments(
        snapshot=snapshot,
        db=db,
        planning=planning,
        resolve_output_dir=lambda _params: str(tmp_path),
        catalog=ProductionCatalog(
            snapshot=snapshot,
            db=db,
            planning=planning,
            resolve_data_subdir=lambda _name: str(drawings),
        ),
        make_run_dir=lambda base, serial: tempfile.mkdtemp(prefix=serial, dir=base),
        resolve_templates_path=lambda: None,
        resolve_book_units=lambda _params: [],
        plan_book_unit_trees=lambda _units: ({}, []),
        plan_production_order_items=lambda *_args, **_kwargs: ({}, []),
        report_inputs=lambda *_args, **_kwargs: {},
    )
    result = documents.generate_individual_work_orders({"items": [{"part_number": "ASSY", "qty": 3}]})

    assert len(result["packets"]) == 1
    packet = result["packets"][0]
    assert (packet["part_number"], packet["qty"], packet["has_drawing"]) == ("ASSY", 3, True)
    pdf = PdfReader(packet["output_path"])
    assert len(pdf.pages) == 3
    assert float(pdf.pages[0].mediabox.width) > float(pdf.pages[0].mediabox.height)
    text = pdf.pages[0].extract_text()
    assert "TEST BOLT" in text and "\n6.00\n" in text
    assert "DRAWING FIRST PAGE" in pdf.pages[1].extract_text()
    assert "DRAWING SECOND PAGE" in pdf.pages[2].extract_text()
    assert Path(result["merged_path"]).is_file()
    assert len(PdfReader(result["merged_path"]).pages) == 3
    assert db.list_jobs() == [], "Generation alone must not queue or record a print"


def test_warmed_owner_uses_new_source_and_config_without_overwriting_prior_packet(
    planning_handler,  # noqa: F811
    tmp_path,
    monkeypatch,
):
    handler = planning_handler
    request = {"delivery_mode": "pdf", "items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    first = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "idempotency_key": "before-rebind",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert first["status"] == "completed"
    original = Path(first["merged_path"]).read_bytes()
    assert "WELDED FRAME" in PdfReader(first["merged_path"]).pages[0].extract_text()

    source_path = tmp_path / "replacement-source"
    replacement = SanitizedPlanningReader(
        {
            "PARTMAST": [{"PARTNO": "ASSY-FRAME", "DESCRIPT": "REBOUND FRAME", "PART_ASSY": "A", "LOCATE": "WELD"}],
            "BOM": [],
            "SALES": [],
        },
        source_path,
    )
    # Replace only the external DBF adapter; public config/refresh and the real
    # committed snapshot exercise the cached Documents owner's source binding.
    monkeypatch.setattr("book_builder.pcmrp_snapshot_service.PcmrpReader", lambda _path: replacement)
    drawings = tmp_path / "new-drawings"
    drawings.mkdir()
    drawing = canvas.Canvas(str(drawings / "ASSY-FRAME.pdf"))
    drawing.drawString(72, 720, "REBOUND DRAWING")
    drawing.save()
    output = tmp_path / "new-output"
    for key, value in {"pcmrp_path": source_path, "drawings_path": drawings, "output_path": output}.items():
        handler.handle_request("set_config", {"key": key, "value": str(value)})
    assert handler.handle_request("refresh_data", {})["offline"] is False

    second = handler.handle_request("deliver_individual_work_orders", {**request, "idempotency_key": "after-rebind"})
    assert second["status"] == "completed"
    assert Path(second["merged_path"]).is_relative_to(output)
    pdf = PdfReader(second["merged_path"])
    assert len(pdf.pages) == 2
    assert "REBOUND FRAME" in pdf.pages[0].extract_text()
    assert "WELDED FRAME" not in pdf.pages[0].extract_text()
    assert "REBOUND DRAWING" in pdf.pages[1].extract_text()
    assert Path(first["merged_path"]).read_bytes() == original

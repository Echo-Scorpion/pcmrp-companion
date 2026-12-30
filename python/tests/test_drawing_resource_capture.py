"""One generated delivery must consume its retained drawing bytes."""

from pathlib import Path
from unittest.mock import MagicMock

import pytest
from pypdf import PdfReader

from book_builder import book_assembler, pdf_generator
from book_builder.drawing_capture import DrawingCapture
from book_builder.production_catalog import PrintPart, PrintResolver
from book_builder.production_operations import ProductionOperations
from tests.test_document_publication import publication_backends as publication_backends
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import planning_handler as planning_handler


@pytest.mark.parametrize("first_problem", [None, "unreadable_file"])
def test_repeated_part_uses_one_resolution_even_if_later_lookup_would_change(tmp_path, monkeypatch, first_problem):
    drawing(tmp_path / "PART.pdf", "ONE RESOLUTION")
    resolver = PrintResolver(str(tmp_path))
    inspect = MagicMock(side_effect=[first_problem, None if first_problem else "unreadable_file"])
    monkeypatch.setattr(resolver._drawings, "file_problem", inspect)
    part = PrintPart("PART", "FAB", False)
    capture = DrawingCapture([part, part], resolver.resolve_many, str(tmp_path / "output"))
    resolutions = capture.resolve_many([part, part])
    assert resolutions[0] == resolutions[1]
    assert bool(resolutions[0].files) is (first_problem is None)
    assert [problem.reason for problem in resolutions[0].problems] == ([first_problem] if first_problem else [])
    inspect.assert_called_once()


@pytest.mark.parametrize("workflow", ["individual", "book_pdf", "book_print"])
def test_source_replacement_during_render_keeps_selected_drawing(planning_handler, tmp_path, monkeypatch, workflow):
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "ASSY-FRAME.pdf", "CAPTURED FIRST PAGE", "CAPTURED SECOND PAGE")
    handler.db.set_config("drawings_path", str(root))
    owner = pdf_generator if workflow == "individual" else book_assembler
    method = "generate_standalone_work_order" if workflow == "individual" else "generate_work_order"
    original = getattr(owner, method)

    def change_source(*args, **kwargs):
        result = original(*args, **kwargs)
        drawing(selected, "LATER REPLACEMENT")
        return result

    monkeypatch.setattr(owner, method, change_source)
    documents = handler._get_production_documents()
    if workflow == "individual":
        result = documents.generate_individual_work_orders({"items": [{"part_number": "ASSY-FRAME", "qty": 3}]})
        outputs = [result["merged_path"]]
    else:
        result = documents.generate_production_book(
            {
                "aerials": ["UTLN1000"],
                "sections": {"checklist": False},
                "delivery_mode": "print" if workflow == "book_print" else "pdf",
            }
        )
        outputs = (
            [job["output_path"] for job in result["print_jobs"]]
            if workflow == "book_print"
            else [result["output_path"]]
        )
    pages = [page.extract_text() for output in outputs for page in PdfReader(output).pages]
    assert any("CAPTURED FIRST PAGE" in page for page in pages)
    assert any("CAPTURED SECOND PAGE" in page for page in pages)
    assert not any("LATER REPLACEMENT" in page for page in pages)
    assert "LATER REPLACEMENT" in PdfReader(selected).pages[0].extract_text()
    resources = result["drawing_resources"]
    assert resources["version"] == 1 and len(resources["files"]) == 1
    retained = resources["files"][0]
    assert Path(retained["path"]).is_file()
    assert retained["source"] == str(selected)
    assert retained["artifact"]["page_count"] == 2


def test_repeated_drawing_is_captured_once_and_survives_source_deletion(planning_handler, tmp_path, monkeypatch):
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "SHARED.pdf", "SAME CAPTURED DRAWING")
    handler.db.set_config("drawings_path", str(root))
    for part in ("ASSY-FRAME", "ASSY-SINGLE"):
        handler.db.set_override(part, print_file="SHARED.pdf")
    reads = []
    read_bytes = Path.read_bytes

    def record_read(path):
        if path == selected:
            reads.append(path)
        return read_bytes(path)

    monkeypatch.setattr(Path, "read_bytes", record_read)
    generate = pdf_generator.generate_standalone_work_order

    def remove_source(*args, **kwargs):
        result = generate(*args, **kwargs)
        selected.unlink(missing_ok=True)
        return result

    monkeypatch.setattr(pdf_generator, "generate_standalone_work_order", remove_source)
    result = handler._get_production_documents().generate_individual_work_orders(
        {"items": [{"part_number": "ASSY-FRAME", "qty": 1}, {"part_number": "ASSY-SINGLE", "qty": 2}]}
    )
    assert reads == [selected]
    assert len(result["drawing_resources"]["files"]) == 1
    assert len(result["packets"]) == 2
    for packet in result["packets"]:
        assert "SAME CAPTURED DRAWING" in PdfReader(packet["output_path"]).pages[-1].extract_text()


def test_all_book_drawings_are_captured_before_first_section(planning_handler, tmp_path, monkeypatch):
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "ASSY-FRAME.pdf", "BEFORE FIRST COVER")
    handler.db.set_config("drawings_path", str(root))
    cover = book_assembler.generate_cover_page
    covers = []

    def replace_at_cover(*args, **kwargs):
        covers.append(True)
        drawing(selected, "AFTER FIRST COVER")
        return cover(*args, **kwargs)

    monkeypatch.setattr(book_assembler, "generate_cover_page", replace_at_cover)
    result = handler._get_production_documents().generate_production_book(
        {"aerials": ["UTLN1000", "UTLN2000"], "sections": {"checklist": False}}
    )
    assert len(covers) == 2
    pages = [page.extract_text() for page in PdfReader(result["output_path"]).pages]
    assert any("BEFORE FIRST COVER" in page for page in pages)
    assert not any("AFTER FIRST COVER" in page for page in pages)
    assert len(result["drawing_resources"]["files"]) == 1


@pytest.mark.parametrize("workflow", ["individual", "book"])
@pytest.mark.parametrize("fault", ["capture_denied", "retained_replaced"])
def test_resource_failure_never_releases_print_jobs(planning_handler, tmp_path, monkeypatch, workflow, fault):
    handler = planning_handler
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "ASSY-FRAME.pdf", "ORIGINAL RESOURCE")
    original_bytes = selected.read_bytes()
    handler.db.set_config("drawings_path", str(root))
    starter = MagicMock()
    monkeypatch.setattr(handler, "_ensure_job_worker", starter)
    if fault == "capture_denied":
        monkeypatch.setattr(
            "book_builder.drawing_capture.capture_pdf",
            MagicMock(side_effect=PermissionError("Synthetic capture denied")),
        )
    else:
        owner = pdf_generator if workflow == "individual" else book_assembler
        method = "generate_standalone_work_order" if workflow == "individual" else "generate_work_order"
        original = getattr(owner, method)

        def replace_retained(*args, **kwargs):
            result = original(*args, **kwargs)
            retained = list((tmp_path / "output").glob("**/drawing_resources/*.pdf"))
            assert retained
            for path in retained:
                path.write_bytes(b"changed retained resource")
            return result

        monkeypatch.setattr(owner, method, replace_retained)
    request = {
        "idempotency_key": "resource-fault",
        "delivery_mode": "print",
        "printer_name": "Synthetic nonexistent printer",
    }
    if workflow == "individual":
        result = handler.handle_deliver_individual_work_orders(
            {**request, "items": [{"part_number": "ASSY-FRAME", "qty": 1}]}
        )
    else:
        result = handler.handle_deliver_production_book(
            {**request, "aerials": ["UTLN1000"], "sections": {"checklist": False}}
        )
    assert result["status"] == "failed"
    assert (
        "capture denied" in result["message"]
        if fault == "capture_denied"
        else "changed after generation" in result["message"]
    )
    assert handler.db.list_jobs(job_type="print_document") == []
    starter.assert_not_called()
    assert selected.read_bytes() == original_bytes


@pytest.mark.parametrize("workflow", ["individual", "book"])
def test_resource_manifest_survives_durable_replay_and_reopened_owner(
    planning_handler, publication_backends, tmp_path, workflow
):
    handler = planning_handler
    db, second_db = publication_backends
    root = tmp_path / "drawings"
    root.mkdir()
    selected = drawing(root / "ASSY-FRAME.pdf", "PERSISTED RESOURCE")
    original_bytes = selected.read_bytes()
    handler.db.set_config("drawings_path", str(root))
    documents = handler._get_production_documents()
    operations = ProductionOperations(
        db=db,
        packet_builder=documents.generate_individual_work_orders,
        book_builder=documents.generate_production_book,
        start_print_worker=MagicMock(),
    )
    request = {
        "idempotency_key": "captured-manifest",
        "delivery_mode": "print",
        "printer_name": "Synthetic nonexistent printer",
    }
    request.update(
        {"items": [{"part_number": "ASSY-FRAME", "qty": 1}]}
        if workflow == "individual"
        else {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    )
    method = "deliver_individual_work_orders" if workflow == "individual" else "deliver_production_book"
    result = getattr(operations, method)(request)
    assert result["status"] == "submitted", result
    manifest = result["drawing_resources"]
    assert manifest["version"] == 1 and len(manifest["files"]) == 1
    selected.unlink()
    fresh = ProductionOperations(
        db=second_db,
        packet_builder=MagicMock(side_effect=AssertionError("No regeneration")),
        book_builder=MagicMock(side_effect=AssertionError("No regeneration")),
        start_print_worker=MagicMock(),
    )
    replay = getattr(fresh, method)(request)
    assert replay["replayed"] and replay["delivery_id"] == result["delivery_id"]
    assert replay["drawing_resources"] == manifest
    assert fresh.get_delivery({"delivery_id": result["delivery_id"]})["drawing_resources"] == manifest
    assert Path(manifest["files"][0]["path"]).read_bytes() == original_bytes

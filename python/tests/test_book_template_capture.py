"""A Book consumes the template bytes selected before its first section."""

import builtins
import hashlib
import json
import os
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.production_operations import ProductionOperations
from tests.test_document_publication import publication_backends as publication_backends
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import FIXTURE_PATH, SanitizedPlanningReader
from tests.test_production_planning_baseline import planning_handler as base_planning_handler  # noqa: F401


@pytest.fixture
def planning_handler(base_planning_handler):  # noqa: F811
    # These template checks intentionally exclude drawings; warning binding is
    # exercised separately with selected/missing drawings.
    base_planning_handler.db.set_override("ASSY-FRAME", has_print=False)
    return base_planning_handler


def test_book_keeps_shortage_template_when_source_changes_at_first_cover(planning_handler, tmp_path, monkeypatch):
    templates = tmp_path / "templates"
    templates.mkdir()
    source = drawing(templates / "Shortage list.pdf", "ORIGINAL SHORTAGE TEMPLATE")
    replacement = drawing(tmp_path / "replacement.pdf", "LATER SHORTAGE TEMPLATE").read_bytes()
    planning_handler.db.set_config("templates_path", str(templates))
    real_open = builtins.open

    def open_file(file, mode="r", *args, **kwargs):
        if isinstance(file, (str, os.PathLike)) and Path(file).name == "COVER.pdf" and "w" in mode:
            source.write_bytes(replacement)
        return real_open(file, mode, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", open_file)
    result = planning_handler.handle_request(
        "deliver_production_book",
        {
            "idempotency_key": "captured-shortage",
            "delivery_mode": "pdf",
            "aerials": ["UTLN1000"],
            "sections": {"checklist": False},
        },
    )
    assert result["status"] == "completed"
    pages = [page.extract_text() for page in PdfReader(result["output_path"]).pages]
    assert any("ORIGINAL SHORTAGE TEMPLATE" in page for page in pages)
    assert not any("LATER SHORTAGE TEMPLATE" in page for page in pages)
    assert "LATER SHORTAGE TEMPLATE" in PdfReader(source).pages[0].extract_text()


@pytest.mark.parametrize("resource", ["production", "audit", "docx"])
def test_book_keeps_checklist_resource_when_source_changes_at_first_cover(
    planning_handler, tmp_path, monkeypatch, resource
):
    _checklist_capture(planning_handler, tmp_path, monkeypatch, resource)


@pytest.mark.skipif(os.environ.get("PCMRP_TEST_WORD_COM") != "1", reason="Installed Word verification is opt-in")
def test_captured_docx_through_installed_word(planning_handler, tmp_path, monkeypatch):
    _checklist_capture(planning_handler, tmp_path, monkeypatch, "docx", real_word=True)


def _checklist_capture(planning_handler, tmp_path, monkeypatch, resource, *, real_word=False):
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") in ("UTLN1000", "UTLN2000"):
                row["DESCRIPT"] = "UTLN35A SYNTHETIC CHECKLIST UNIT"
    planning_handler.reader = SanitizedPlanningReader(tables, tmp_path / "checklist-source")
    planning_handler.handle_request("refresh_data", {})
    templates = tmp_path / "templates"
    folder = templates / "Production Checklists"
    folder.mkdir(parents=True)
    if resource == "docx":
        import win32com.client
        from docx import Document

        source = folder / "UTLN35A & UVN35A Production Checklist.docx"
        doc = Document()
        doc.add_paragraph("ORIGINAL PRODUCTION CHECKLIST S/N: UTLN34088")
        doc.save(source)
        doc.paragraphs[0].text = "LATER CHECKLIST RESOURCE S/N: UTLN34088"
        changed = tmp_path / "replacement.docx"
        doc.save(changed)
        replacement = changed.read_bytes()

        class WordDocument:
            def __init__(self, filename):
                self.filename = filename

            def SaveAs(self, filename, FileFormat):
                assert FileFormat == 17
                text = " ".join(paragraph.text for paragraph in Document(self.filename).paragraphs)
                drawing(Path(filename), text)

            def Close(self, save):
                pass

        class Word:
            class Documents:
                Open = WordDocument

            def Quit(self):
                pass

        if not real_word:
            monkeypatch.setattr(win32com.client, "DispatchEx", lambda _: Word())
    else:
        source = drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "ORIGINAL PRODUCTION CHECKLIST")
        if resource == "audit":
            source = drawing(folder / "UTLN35A Audit Checklist.pdf", "ORIGINAL AUDIT FIRST", "ORIGINAL AUDIT SECOND")
        replacement = drawing(tmp_path / "replacement.pdf", "LATER CHECKLIST RESOURCE").read_bytes()
    originals = {str(path): path.read_bytes() for path in folder.iterdir()}
    planning_handler.db.set_config("templates_path", str(templates))
    real_open = builtins.open

    def open_file(file, mode="r", *args, **kwargs):
        if isinstance(file, (str, os.PathLike)) and Path(file).name == "COVER.pdf" and "w" in mode:
            source.write_bytes(replacement)
        return real_open(file, mode, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", open_file)
    result = planning_handler.handle_request(
        "deliver_production_book",
        {"idempotency_key": "captured-checklist", "delivery_mode": "pdf", "aerials": ["UTLN1000", "UTLN2000"]},
    )
    assert result["status"] == "completed"
    pages = [page.extract_text() for page in PdfReader(result["output_path"]).pages]
    for serial in ("UTLN1000", "UTLN2000"):
        assert any("ORIGINAL PRODUCTION CHECKLIST" in page and serial in page for page in pages)
    if resource == "audit":
        assert any("ORIGINAL AUDIT FIRST" in page for page in pages)
        assert any("ORIGINAL AUDIT SECOND" in page for page in pages)
    assert not any("LATER CHECKLIST RESOURCE" in page for page in pages)
    manifest = result["template_resources"]
    assert manifest["version"] == 1 and len(manifest["files"]) == len(originals)
    for retained in manifest["files"]:
        expected = originals[retained["source"]]
        assert Path(retained["path"]).read_bytes() == expected
        assert retained["artifact"]["sha256"] == hashlib.sha256(expected).hexdigest()
        assert retained["artifact"]["byte_length"] == len(expected)
        if retained["format"] == "docx":
            assert "page_count" not in retained["artifact"]
            assert retained["artifact"]["format"] == "docx"


@pytest.mark.parametrize("kind", ["shortage", "production", "audit", "docx"])
@pytest.mark.parametrize("fault", ["capture_denied", "retained_changed"])
def test_template_fault_releases_no_print_children(planning_handler, tmp_path, monkeypatch, kind, fault):
    from docx import Document

    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") == "UTLN1000":
                row["DESCRIPT"] = "UTLN35A SYNTHETIC CHECKLIST UNIT"
    planning_handler.reader = SanitizedPlanningReader(tables, tmp_path / "checklist-source")
    planning_handler.handle_request("refresh_data", {})
    templates = tmp_path / "templates"
    folder = templates / "Production Checklists"
    folder.mkdir(parents=True)
    if kind == "shortage":
        source = drawing(templates / "Shortage list.pdf", "SHORTAGE")
    elif kind == "docx":
        source = folder / "UTLN35A & UVN35A Production Checklist.docx"
        doc = Document()
        doc.add_paragraph("S/N: UTLN34088")
        doc.save(source)
    else:
        source = drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "PRODUCTION CHECKLIST")
        if kind == "audit":
            source = drawing(folder / "UTLN35A Audit Checklist.pdf", "AUDIT CHECKLIST")
    original = source.read_bytes()
    planning_handler.db.set_config("templates_path", str(templates))
    read_bytes = Path.read_bytes
    real_open = builtins.open

    def read_file(path):
        if path == source:
            raise PermissionError("Synthetic selected-template read denied")
        return read_bytes(path)

    def open_file(file, mode="r", *args, **kwargs):
        if isinstance(file, (str, os.PathLike)) and Path(file).name == "COVER.pdf" and "w" in mode:
            retained = list((tmp_path / "output").glob("**/template_resources/*"))
            assert retained
            for resource in retained:
                resource.write_bytes(b"Changed owned retained template")
        return real_open(file, mode, *args, **kwargs)

    if fault == "capture_denied":
        monkeypatch.setattr(Path, "read_bytes", read_file)
    else:
        monkeypatch.setattr(builtins, "open", open_file)
    result = planning_handler.handle_request(
        "deliver_production_book",
        {
            "idempotency_key": "template-fault",
            "delivery_mode": "print",
            "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-TEMPLATE-FAULT",
            "aerials": ["UTLN1000"],
            "sections": {"checklist": kind != "shortage"},
        },
    )
    assert result["status"] == "failed", result
    assert result["print_jobs"] == []
    assert result["regenerate_allowed"] is True
    assert "unreadable" in result["message"] if fault == "capture_denied" else "changed" in result["message"]
    assert read_bytes(source) == original


@pytest.mark.parametrize("mode", ["pdf", "print"])
def test_template_manifest_survives_backend_reopen_and_source_deletion(
    planning_handler, publication_backends, tmp_path, mode
):
    templates = tmp_path / "templates"
    templates.mkdir()
    source = drawing(templates / "Shortage list.pdf", "RETAINED SHORTAGE")
    original = source.read_bytes()
    planning_handler.db.set_config("templates_path", str(templates))
    documents = planning_handler._get_production_documents()
    writer, reopened = publication_backends

    def owner(db):
        return ProductionOperations(
            db=db,
            packet_builder=documents.generate_individual_work_orders,
            book_builder=documents.generate_production_book,
            start_print_worker=lambda: None,
        )

    request = {
        "idempotency_key": "retained-template-manifest",
        "delivery_mode": mode,
        "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-TEMPLATE-REPLAY",
        "aerials": ["UTLN1000"],
        "sections": {"checklist": False},
    }
    result = owner(writer).deliver_production_book(request)
    assert result["status"] == ("completed" if mode == "pdf" else "submitted")
    manifest = result["template_resources"]
    assert manifest["version"] == 1 and len(manifest["files"]) == 1
    source.unlink()
    fresh = owner(reopened)
    replay = fresh.deliver_production_book(request)
    assert replay["replayed"] is True and replay["delivery_id"] == result["delivery_id"]
    assert replay["template_resources"] == manifest
    assert fresh.get_delivery({"delivery_id": result["delivery_id"]})["template_resources"] == manifest
    assert Path(manifest["files"][0]["path"]).read_bytes() == original


@pytest.mark.parametrize("requested", [True, False])
def test_template_capture_preserves_format_audit_precedence_and_disabled_sections(
    planning_handler, tmp_path, requested
):
    from docx import Document

    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") == "UTLN1000":
                row["DESCRIPT"] = "UTLN35A SYNTHETIC CHECKLIST UNIT"
    planning_handler.reader = SanitizedPlanningReader(tables, tmp_path / "checklist-source")
    planning_handler.handle_request("refresh_data", {})
    root = tmp_path / "templates"
    folder = root / "Production Checklists"
    folder.mkdir(parents=True)
    production = drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "PREFERRED PDF")
    doc = Document()
    doc.add_paragraph("UNSELECTED DOCX")
    doc.save(folder / "UTLN35A & UVN35A Production Checklist.docx")
    audit = drawing(folder / "UTLN35A Audit Checklist.pdf", "PREFERRED AUDIT")
    for path in (folder / "Audit Checklist.pdf", root / "UTLN35A Audit Checklist.pdf", root / "Audit Checklist.pdf"):
        drawing(path, "UNSELECTED AUDIT")
    drawing(root / "Shortage list.pdf", "UNSELECTED SHORTAGE")
    if not requested:
        production.write_bytes(b"Disabled corrupt production template")
        audit.write_bytes(b"Disabled corrupt audit template")
    planning_handler.db.set_config("templates_path", str(root))
    result = planning_handler.handle_request(
        "deliver_production_book",
        {
            "idempotency_key": "template-precedence",
            "delivery_mode": "pdf",
            "aerials": ["UTLN1000"],
            "sections": {"checklist": requested, "shortage": False},
        },
    )
    assert result["status"] == "completed", result
    sources = {resource["source"] for resource in result["template_resources"]["files"]}
    assert sources == ({str(production), str(audit)} if requested else set())
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert ("PREFERRED PDF" in text) is requested
    assert ("PREFERRED AUDIT" in text) is requested
    assert "UNSELECTED" not in text

"""Generated packets must not overwrite or retire unrelated durable artifacts."""

import os
import time
from pathlib import Path
from types import SimpleNamespace

from book_builder.main import IPCHandler
from tests.book_preparation import render_reviewed_book
from tests.test_production_planning_baseline import planning_handler as planning_handler


def test_two_runs_in_the_same_second_have_distinct_directories(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "book_builder.main.datetime", SimpleNamespace(now=lambda: SimpleNamespace(strftime=lambda _: "20260910_120000"))
    )
    handler = IPCHandler.__new__(IPCHandler)
    first = Path(handler._make_run_dir(str(tmp_path), "UTLN0001"))
    artifact = first / "BOOK.pdf"
    artifact.write_bytes(b"synthetic previous packet")
    second = Path(handler._make_run_dir(str(tmp_path), "UTLN0001"))
    assert first != second
    assert artifact.read_bytes() == b"synthetic previous packet"


def test_generating_book_preserves_older_output_and_unrelated_folders(planning_handler, tmp_path):
    older = []
    for name in ("UTLN0001_20260101_120000", "unrelated"):
        folder = tmp_path / name
        folder.mkdir()
        artifact = folder / "retained.pdf"
        artifact.write_bytes(b"synthetic retained output")
        stale = time.time() - 172800
        os.utime(folder, (stale, stale))
        older.append(artifact)
    planning_handler.handle_request("set_config", {"key": "output_path", "value": str(tmp_path)})
    result = render_reviewed_book(
        planning_handler._get_production_documents(), {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    )
    assert Path(result["output_path"]).is_file()
    assert all(artifact.read_bytes() == b"synthetic retained output" for artifact in older)


def test_intermediate_cleanup_preserves_drawing_in_similarly_named_folder(planning_handler, tmp_path):
    from pypdf import PdfWriter

    run = tmp_path / "run"
    run.mkdir()
    library = tmp_path / "run-library"
    library.mkdir()
    drawing = library / "ASSY-FRAME.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(drawing)
    original = drawing.read_bytes()
    planning_handler.handle_request("set_config", {"key": "output_path", "value": str(run)})
    planning_handler.db.set_config("drawings_path", str(library))
    render_reviewed_book(
        planning_handler._get_production_documents(), {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    )
    assert drawing.read_bytes() == original

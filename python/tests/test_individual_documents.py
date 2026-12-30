"""Individual packet composition uses the established preparation/rendering interface."""

import json
import tempfile
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.document_preparation import read_preparation
from book_builder.production_catalog import ProductionCatalog
from book_builder.production_operations import ProductionOperations
from book_builder.production_planning_service import ProductionPlanning
from book_builder.production_work_orders import (
    IndividualDocuments,
    capture_individual_inputs,
    individual_planning_metadata,
)
from tests.test_document_generation_owner import document_sources  # noqa: F401


def test_individual_preparation_preserves_manual_quantity_and_renders_retained_drawing_order(
    document_sources,  # noqa: F811
    tmp_path,
):
    snapshot, db, drawings = document_sources
    planning = ProductionPlanning(snapshot_reader=snapshot.reader, db=db)
    catalog = ProductionCatalog(
        snapshot=snapshot,
        db=db,
        planning=planning,
        resolve_data_subdir=lambda _name: str(drawings),
    )
    documents = IndividualDocuments(
        capture_inputs=lambda items: capture_individual_inputs(snapshot.reader, planning, items),
        planning_metadata=lambda: individual_planning_metadata(planning.capture(), snapshot.reader, offline=False),
        resolve_prints=catalog.resolve_prints,
        resolve_output_dir=lambda _params: str(tmp_path),
        make_run_dir=lambda base, label: tempfile.mkdtemp(prefix=label, dir=base),
    )
    request = {"items": [{"part_number": "ASSY", "qty": 3}]}
    operations = ProductionOperations(db=db, packet_preparer=documents.prepare)
    with planning.operation():
        view = operations.prepare_individual_work_orders(request, preparation_id="1" * 32)
    reopened = ProductionOperations(db=db)
    assert reopened.prepare_individual_work_orders(request, preparation_id="1" * 32) == view
    with pytest.raises(ValueError) as changed:
        reopened.prepare_individual_work_orders({"items": [{"part_number": "ASSY", "qty": 4}]}, preparation_id="1" * 32)
    assert changed.value.code == "changed_command"
    job = db.get_job_by_idempotency_key("document-preparation:" + "1" * 32)
    prepared = json.loads(job["result"])
    captured = read_preparation(prepared["resource"])
    assert [(packet["part_number"], packet["qty"]) for packet in captured["packets"]] == [("ASSY", 3)]
    assert captured["packets"][0]["root"]["qty_required"] == 3
    assert captured["packets"][0]["root"]["on_hand"] == 100
    # Later drawing changes cannot replace the reviewed captured resource.
    (drawings / "ASSY.pdf").write_bytes(b"a newer unavailable drawing")
    result = documents.render(
        prepared["resource"],
        {**request, "preparation_id": "1" * 32, "accepted_warning_ids": prepared["view"]["warning_ids"]},
    )
    packet = result["packets"][0]
    assert (packet["part_number"], packet["qty"], packet["has_drawing"]) == ("ASSY", 3, True)
    pages = PdfReader(packet["output_path"]).pages
    assert len(pages) == 3
    assert "TEST BOLT" in pages[0].extract_text() and "\n6.00\n" in pages[0].extract_text()
    assert "DRAWING FIRST PAGE" in pages[1].extract_text()
    assert "DRAWING SECOND PAGE" in pages[2].extract_text()
    assert Path(result["merged_path"]).is_file()
    assert len(db.list_jobs()) == 1

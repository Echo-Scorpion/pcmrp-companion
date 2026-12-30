"""Executable preservation baseline for production documents and drawing lookup."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from pypdf import PdfReader
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

from book_builder.drawing_manager import DrawingManager
from book_builder.main import IPCHandler
from pcmrp.models import AerialInfo, BomNode, TicketType

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "production_documents_baseline.json"


def _load_baseline_fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def _bom_node_from_fixture(data: dict) -> BomNode:
    values = dict(data)
    values["children"] = [_bom_node_from_fixture(child) for child in data.get("children", [])]
    ticket_type = values.get("ticket_type", "ASSEMBLY")
    try:
        values["ticket_type"] = TicketType(ticket_type)
    except ValueError:
        # The production registry supports custom string types such as SHIPOUT.
        values["ticket_type"] = ticket_type
    return BomNode(**values)


def _write_marker_pdf(path: Path, marker: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pdf = canvas.Canvas(str(path), pagesize=letter)
    pdf.setFont("Helvetica-Bold", 14)
    pdf.drawString(72, 720, marker)
    pdf.save()


def _page_texts(path: str | Path) -> list[str]:
    return [page.extract_text() or "" for page in PdfReader(str(path)).pages]


def _assert_page_markers(path: str | Path, expected_markers: list[str]) -> None:
    page_texts = _page_texts(path)
    assert len(page_texts) == len(expected_markers)
    for page_number, (page_text, marker) in enumerate(
        zip(page_texts, expected_markers, strict=True),
        start=1,
    ):
        assert marker in page_text, f"page {page_number} did not contain {marker!r}"


@pytest.fixture
def document_case(tmp_path: Path) -> dict:
    fixture = _load_baseline_fixture()
    output_dir = tmp_path / "output"
    drawings_dir = tmp_path / "drawings"
    templates_dir = tmp_path / "templates"
    output_dir.mkdir()

    _write_marker_pdf(templates_dir / "Shortage list.pdf", "BASELINE SHORTAGE FORM")
    _write_marker_pdf(
        templates_dir / "Production Checklists" / "UTLN41 & UTLN46 Production Checklist.pdf",
        "BASELINE PRODUCTION CHECKLIST",
    )
    _write_marker_pdf(drawings_dir / "WELD-FRAME.pdf", "DRAWING WELD-FRAME")
    # Create page 2 first so the assertion proves ordering is filename-based,
    # not dependent on directory enumeration order.
    _write_marker_pdf(drawings_dir / "FAB-BRACKET-Page 2.pdf", "DRAWING FAB-BRACKET PAGE 2")
    _write_marker_pdf(drawings_dir / "FAB-BRACKET-Page 1.pdf", "DRAWING FAB-BRACKET PAGE 1")

    return {
        "fixture": fixture,
        "output_dir": output_dir,
        "drawings_dir": drawings_dir,
        "templates_dir": templates_dir,
        "aerial": AerialInfo(**fixture["aerial"]),
        "tree": [_bom_node_from_fixture(item) for item in fixture["tree"]],
    }


def _packet_handler(document_case: dict) -> IPCHandler:
    parts = {node.part_number: node for node in document_case["tree"]}
    handler = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(document_case["output_dir"] / "packet-overrides.db"),
        snapshot_db_path=str(document_case["output_dir"] / "packet-snapshot.db"),
    )
    handler.snap_reader.get_part = MagicMock(
        side_effect=lambda part_number: {
            "DESCRIPT": parts[part_number].description,
            "MODEL_NO": parts[part_number].model_no,
            "REV_LEVEL": parts[part_number].rev_level,
            "ONHAND": parts[part_number].on_hand,
            "PART_ASSY": parts[part_number].part_assy,
            "LOCATE": parts[part_number].locate,
            "UOM": parts[part_number].uom,
            "PARTTYPE": str(parts[part_number].ticket_type),
        }
    )
    handler._resolve_output_dir = MagicMock(return_value=str(document_case["output_dir"]))
    handler._make_run_dir = MagicMock(return_value=str(document_case["output_dir"]))
    handler.db.set_config("drawings_path", str(document_case["drawings_dir"]))
    return handler


def test_individual_work_order_packet_preserves_requested_content_and_order(document_case: dict):
    fixture = document_case["fixture"]
    nodes = {node.part_number: node for node in document_case["tree"]}
    handler = _packet_handler(document_case)

    try:
        with patch("book_builder.bom_exploder.BomExploder") as exploder_type:
            exploder_type.return_value.explode_descriptive.side_effect = lambda part_number, **_kwargs: (
                nodes[part_number].children
            )
            request = {"items": fixture["individual_packet_items"]}
            checked = handler.handle_request("preflight_check", request)
            result = handler.handle_request(
                "deliver_individual_work_orders",
                {
                    **request,
                    "delivery_mode": "pdf",
                    "idempotency_key": "composition-baseline",
                    "preparation_id": checked["preparation_id"],
                    "accepted_warning_ids": checked["warning_ids"],
                },
            )
            assert result["status"] == "completed", result
    finally:
        handler.close()

    assert [
        {
            "part_number": packet["part_number"],
            "qty": packet["qty"],
            "has_drawing": packet["has_drawing"],
        }
        for packet in result["packets"]
    ] == [
        {"part_number": "FAB-BRACKET", "qty": 3, "has_drawing": True},
        {"part_number": "WELD-FRAME", "qty": 2, "has_drawing": True},
    ]
    _assert_page_markers(result["merged_path"], fixture["expected_individual_packet_page_markers"])


def test_drawing_lookup_characterizes_found_missing_and_ambiguous_outcomes(document_case: dict):
    manager = DrawingManager(str(document_case["drawings_dir"]))

    found = manager.find_drawing("WELD-FRAME")
    missing = manager.find_drawing("ASSEMBLY-CONTROL")
    ambiguous = manager.find_drawing("FAB-BRACKET")

    assert isinstance(found, Path)
    assert found.name == "WELD-FRAME.pdf"
    assert missing is None
    assert isinstance(ambiguous, list)
    assert [path.name for path in ambiguous] == [
        "FAB-BRACKET-Page 1.pdf",
        "FAB-BRACKET-Page 2.pdf",
    ]


def test_drawing_lookup_does_not_silently_treat_access_denied_as_missing(tmp_path: Path):
    drawings_dir = tmp_path / "restricted-drawings"
    drawings_dir.mkdir()
    manager = DrawingManager(str(drawings_dir))

    with (
        patch.object(Path, "iterdir", side_effect=PermissionError("Access is denied")),
        pytest.raises(PermissionError, match="Access is denied"),
    ):
        manager.find_drawing("WELD-FRAME")


def test_physical_printer_evidence_is_explicitly_skipped_when_not_run():
    evidence_path = Path(__file__).parents[2] / "docs" / "plans" / "production-documents-and-drawings-baseline.json"
    evidence = json.loads(evidence_path.read_text(encoding="utf-8"))

    physical = evidence["physical_printer_verification"]
    assert physical["status"] == "skipped"
    assert physical["reason"]
    assert physical["status"] != "passed"

"""Create an isolated desktop acceptance dataset from the sanitized planning fixture.

Usage: python scripts/prepare_acceptance_fixture.py OUTPUT_DIRECTORY
Never reads operational PCMRP data and refuses to overwrite an existing dataset.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

import dbf
from book_builder.main import IPCHandler
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas


def prepare(destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=False)
    data_path = destination / "synthetic-dbf"
    data_path.mkdir()
    fixture = json.loads((ROOT / "python/tests/fixtures/production_planning_baseline.json").read_text())
    for name, rows in fixture["tables"].items():
        if not rows:
            continue
        fields = list(dict.fromkeys(key for row in rows for key in row))
        definitions = []
        for field in fields:
            values = [row.get(field) for row in rows if row.get(field) is not None]
            numeric = bool(values) and all(isinstance(value, (float, int)) for value in values)
            definitions.append(f"{field} {'N(18,6)' if numeric else 'C(254)'}")
        table = dbf.Table(str(data_path / f"{name}.dbf"), "; ".join(definitions), codepage="cp1252")
        table.open(mode=dbf.READ_WRITE)
        try:
            for row in rows:
                table.append(row)
        finally:
            table.close()

    drawings = destination / "drawings"
    drawings.mkdir()
    for page in (1, 2):
        pdf = canvas.Canvas(str(drawings / f"ASSY-FRAME-Page {page}.pdf"), pagesize=letter)
        pdf.setFont("Helvetica-Bold", 20)
        pdf.drawString(54, 720, "ACCEPTANCE TEST - NOT FOR PRODUCTION")
        pdf.setFont("Helvetica", 14)
        pdf.drawString(54, 670, f"ASSY-FRAME / synthetic drawing / page {page} of 2")
        pdf.drawString(54, 635, "Expected packet: Work Order, drawing page 1, drawing page 2.")
        pdf.rect(54, 72, 504, 500)
        pdf.drawString(64, 86, "Check this border for clipping and scaling.")
        pdf.save()

    state = destination / "app-state"
    state.mkdir()
    handler = IPCHandler(str(data_path), str(state / "overrides.db"), str(state / "snapshot.db"))
    try:
        handler.db.set_config("pcmrp_path", str(data_path))
        handler.db.set_config("output_path", str(destination / "documents"))
        handler.db.set_config("drawings_path", str(drawings))
        handler.handle_refresh_data({})
        plan = handler.handle_request("get_production_orders_data", {"aerials": ["UTLN1000"], "filter_status": "all"})
        (destination / "expected-production-orders.json").write_text(json.dumps(plan, indent=2), encoding="utf-8")
        packet = handler.handle_request("deliver_individual_work_orders", {
            "idempotency_key": "acceptance-pdf-frame-three",
            "delivery_mode": "pdf",
            "items": [{"part_number": "ASSY-FRAME", "qty": 3}],
        })
        (destination / "individual-work-order-result.json").write_text(json.dumps(packet, indent=2), encoding="utf-8")
        print(json.dumps({"dataset": str(data_path), "state": str(state), "packet": packet}, indent=2))
    finally:
        handler.close()


if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve())

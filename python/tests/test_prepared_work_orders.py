"""Individual Work Orders use the exact inputs reviewed at confirmation."""

import json
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.main import IPCHandler
from tests.test_document_publication import publication_backends as publication_backends
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import FIXTURE_PATH, SanitizedPlanningReader
from tests.test_production_planning_baseline import planning_handler as planning_handler


def test_confirmation_keeps_reviewed_source_and_drawing_selection(planning_handler, tmp_path):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    original = drawing(drawings / "ASSY-FRAME.pdf", "DRAWING AT CONFIRMATION")
    handler.db.set_config("drawings_path", str(drawings))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}, {"part_number": "ASSY-SINGLE", "qty": 2}]}
    checked = handler.handle_request("preflight_check", request)
    assert checked["missing_drawings"] == ["ASSY-SINGLE"]

    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for part in rows:
            if part.get("PARTNO") == "ASSY-FRAME":
                part["DESCRIPT"] = "SOURCE CHANGED AFTER WARNING"
    handler.reader = SanitizedPlanningReader(tables, tmp_path / "updated-source")
    handler.handle_request("refresh_data", {})
    drawing(original, "DRAWING REPLACED AFTER WARNING")
    drawing(drawings / "ASSY-SINGLE.pdf", "DRAWING ADDED AFTER WARNING")

    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "reviewed-packet",
            "preparation_id": checked.get("preparation_id"),
            "accepted_warning_ids": checked.get("warning_ids", []),
        },
    )
    assert result["status"] == "completed", result
    text = "\n".join(page.extract_text() for page in PdfReader(result["merged_path"]).pages)
    assert "DRAWING AT CONFIRMATION" in text
    assert "SOURCE CHANGED AFTER WARNING" not in text
    assert "DRAWING REPLACED AFTER WARNING" not in text
    assert "DRAWING ADDED AFTER WARNING" not in text
    assert [(packet["part_number"], packet["qty"], packet["has_drawing"]) for packet in result["packets"]] == [
        ("ASSY-FRAME", 3, True),
        ("ASSY-SINGLE", 2, False),
    ]


@pytest.mark.parametrize("acknowledgement", ["missing", "other_preparation"])
def test_warning_acknowledgement_cannot_authorize_another_preparation(planning_handler, tmp_path, acknowledgement):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    handler.db.set_config("drawings_path", str(drawings))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    other = handler.handle_request("preflight_check", request)
    accepted = [] if acknowledgement == "missing" else other["warning_ids"]
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "print",
            "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-REVIEW",
            "idempotency_key": f"wrong-acknowledgement-{acknowledgement}",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": accepted,
        },
    )
    assert result["status"] == "failed", result
    assert "Confirm the warnings for this preparation" in result["message"]
    assert result["print_jobs"] == []


def _advance_clock(monkeypatch):
    class Tomorrow(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.now(tz) + timedelta(hours=25)

    monkeypatch.setattr("pcmrp.snapshot.datetime", Tomorrow)


def test_stale_source_requires_its_own_confirmation(planning_handler, tmp_path, monkeypatch):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "REVIEWED DRAWING")
    handler.db.set_config("drawings_path", str(drawings))
    _advance_clock(monkeypatch)
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    assert checked.get("source", {}).get("is_stale") is True
    assert checked["missing_drawings"] == []
    assert checked["warning_ids"] == [f"{checked['preparation_id']}:source"]
    failed = handler.handle_request(
        "deliver_individual_work_orders",
        {**request, "delivery_mode": "pdf", "idempotency_key": "stale-direct"},
    )
    assert failed["status"] == "failed"
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "stale-confirmed",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "completed", result


def test_source_aging_after_preparation_needs_a_new_warning(planning_handler, tmp_path, monkeypatch):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "REVIEWED DRAWING")
    handler.db.set_config("drawings_path", str(drawings))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    _advance_clock(monkeypatch)
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "aged-before-confirmation",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "failed", result
    assert "now stale. Prepare again" in result["message"]
    assert not result.get("merged_path")


def test_direct_delivery_cannot_skip_required_confirmation(planning_handler, tmp_path):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    handler.db.set_config("drawings_path", str(drawings))
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": [{"part_number": "ASSY-FRAME", "qty": 3}],
            "idempotency_key": "no-preparation",
            "delivery_mode": "pdf",
            "accepted_warning_ids": ["unrelated-warning"],
            "allow_missing_drawings": True,
        },
    )
    assert result["status"] == "failed", result
    assert "Prepare and confirm" in result["message"]
    assert not result.get("merged_path")
    assert result["print_jobs"] == []
    with pytest.raises(ValueError, match="Prepare and confirm"):
        handler._get_production_documents().generate_individual_work_orders(
            {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
        )
    assert result["regenerate_allowed"] is True


@pytest.mark.parametrize("change", ["quantity", "drawing_root", "output_path"])
def test_changed_content_request_needs_new_preparation(planning_handler, tmp_path, change):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "REVIEWED DRAWING")
    handler.db.set_config("drawings_path", str(drawings))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    changed = dict(request)
    if change == "quantity":
        changed["items"] = [{"part_number": "ASSY-FRAME", "qty": 7}]
    else:
        changed["drawings_path" if change == "drawing_root" else "output_path"] = str(tmp_path / "changed")
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **changed,
            "idempotency_key": f"changed-{change}",
            "delivery_mode": "pdf",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "failed", result
    assert "selection changed. Prepare again" in result["message"]
    assert not result.get("merged_path")
    assert result["print_jobs"] == []


def test_preparation_and_confirmation_survive_backend_restart(publication_backends, tmp_path):
    writer, reopened = publication_backends
    handler = IPCHandler(
        pcmrp_data_path=None, db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db")
    )
    try:
        handler._replace_backend(writer)
        handler.reader = SanitizedPlanningReader(
            json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"], tmp_path / "source"
        )
        handler.handle_request("refresh_data", {})
        output = tmp_path / "documents"
        drawings = tmp_path / "drawings"
        drawings.mkdir()
        original = drawing(drawings / "ASSY-FRAME.pdf", "BEFORE RESTART")
        writer.set_config("drawings_path", str(drawings))
        handler.handle_request("set_config", {"key": "output_path", "value": str(output)})
        request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}, {"part_number": "ASSY-SINGLE", "qty": 2}]}
        checked = handler.handle_request("preflight_check", request)
        original.unlink()
        reopened.set_override("ASSY-FRAME", ticket_type="FAB", has_print=False)
        handler.handle_request("set_config", {"key": "output_path", "value": str(tmp_path / "changed-output")})
        handler.close()
        handler = IPCHandler(
            pcmrp_data_path=None, db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db")
        )
        handler._replace_backend(reopened)
        delivery_request = {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "restart-reviewed",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        }
        result = handler.handle_request("deliver_individual_work_orders", delivery_request)
        assert result["status"] == "completed", result
        text = "\n".join(page.extract_text() for page in PdfReader(result["merged_path"]).pages)
        assert "BEFORE RESTART" in text
        assert "WELD" in text
        assert str(output) in result["merged_path"]
        history = handler.handle_request("get_production_document_delivery", {"delivery_id": result["delivery_id"]})
        assert history["preparation_id"] == checked["preparation_id"]
        assert history.get("accepted_warning_ids") == checked["warning_ids"]
        assert history.get("source") == checked["source"]
        for payload in output.glob("prepared_work_orders*/*.json"):
            payload.unlink()
        replay = handler.handle_request("deliver_individual_work_orders", delivery_request)
        assert replay["replayed"] is True
        assert replay["delivery_id"] == result["delivery_id"]
    finally:
        handler.close()


def test_replay_cannot_change_an_explicit_drawing_location(planning_handler, tmp_path):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "REVIEWED DRAWING")
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}], "drawings_path": str(drawings)}
    checked = handler.handle_request("preflight_check", request)
    delivery = {
        **request,
        "delivery_mode": "pdf",
        "idempotency_key": "replay-explicit-location",
        "preparation_id": checked["preparation_id"],
        "accepted_warning_ids": checked["warning_ids"],
    }
    assert handler.handle_request("deliver_individual_work_orders", delivery)["status"] == "completed"
    changed = handler.handle_request(
        "deliver_individual_work_orders", {**delivery, "drawings_path": str(tmp_path / "another-folder")}
    )
    assert changed["status"] == "failed", changed
    assert changed["idempotency_conflict"] is True


def test_clear_direct_delivery_retains_its_rendering_inputs(planning_handler, tmp_path):
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "DIRECT DRAWING")
    planning_handler.db.set_config("drawings_path", str(drawings))
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": [{"part_number": "ASSY-FRAME", "qty": 3}],
            "delivery_mode": "pdf",
            "idempotency_key": "direct-retained-inputs",
        },
    )
    assert result["status"] == "completed", result
    assert result.get("preparation_id")
    assert result["accepted_warning_ids"] == []
    assert result["source"]["is_stale"] is False
    retained = json.loads(Path(result["preparation_resource"]["path"]).read_text(encoding="utf-8"))
    assert retained["packets"][0]["root"]["description"] == "WELDED FRAME"
    assert retained["packets"][0]["qty"] == 3


@pytest.mark.parametrize("fault", ["missing_payload", "changed_payload", "missing_drawing", "changed_drawing"])
def test_damaged_preparation_releases_no_print_work(planning_handler, tmp_path, fault):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "RETAINED DRAWING")
    handler.db.set_config("drawings_path", str(drawings))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    payload_path = next((tmp_path / "output").glob("prepared_work_orders*/*.json"))
    payload = json.loads(payload_path.read_text(encoding="utf-8"))
    target = payload_path if "payload" in fault else Path(payload["drawing_resources"]["files"][0]["path"])
    assert target.resolve().is_relative_to(tmp_path.resolve())
    if fault.startswith("missing"):
        target.unlink()
    else:
        target.write_bytes(b"OWNED ALTERED PREPARATION RESOURCE")
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "print",
            "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-DAMAGED-PREPARATION",
            "idempotency_key": fault,
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "failed", result
    assert not result.get("merged_path")
    assert result["print_jobs"] == []
    assert result["regenerate_allowed"] is True


def test_unknown_preparation_is_not_a_file_reference(planning_handler):
    result = planning_handler.handle_request(
        "deliver_individual_work_orders",
        {
            "items": [{"part_number": "ASSY-FRAME", "qty": 3}],
            "delivery_mode": "pdf",
            "idempotency_key": "unknown-preparation",
            "preparation_id": "../unowned.json",
            "accepted_warning_ids": [],
        },
    )
    assert result["status"] == "failed", result
    assert "preparation is unavailable. Prepare again" in result["message"]
    assert result["print_jobs"] == []


def test_reviewed_work_order_keeps_its_business_date(planning_handler, tmp_path, monkeypatch):
    handler = planning_handler
    drawing(tmp_path / "ASSY-FRAME.pdf")
    handler.db.set_config("drawings_path", str(tmp_path))
    request = {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
    checked = handler.handle_request("preflight_check", request)
    reviewed_date = date.today()

    class NextDate(date):
        @classmethod
        def today(cls):
            return reviewed_date + timedelta(days=1)

    monkeypatch.setattr("datetime.date", NextDate)
    result = handler.handle_request(
        "deliver_individual_work_orders",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "reviewed-business-date",
            "preparation_id": checked["preparation_id"],
            "accepted_warning_ids": checked["warning_ids"],
        },
    )
    assert result["status"] == "completed", result
    text = PdfReader(result["merged_path"]).pages[0].extract_text()
    assert reviewed_date.strftime("%m/%d/%Y") in text
    assert NextDate.today().strftime("%m/%d/%Y") not in text

"""Book confirmation and rendering consume the same retained content."""

import json
from datetime import date
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.main import IPCHandler
from tests.test_document_publication import publication_backends as publication_backends
from tests.test_print_resolution import drawing
from tests.test_production_planning_baseline import FIXTURE_PATH, SanitizedPlanningReader
from tests.test_production_planning_baseline import planning_handler as planning_handler


def test_book_confirmation_retains_reviewed_drawings_and_templates(planning_handler, tmp_path):
    handler = planning_handler
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    original = drawing(drawings / "ASSY-FRAME.pdf", "DRAWING AT BOOK REVIEW")
    templates = tmp_path / "templates"
    templates.mkdir()
    shortage = drawing(templates / "Shortage list.pdf", "SHORTAGE AT BOOK REVIEW")
    handler.db.set_config("drawings_path", str(drawings))
    handler.db.set_config("templates_path", str(templates))
    request = {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    reviewed = handler.handle_request("preflight_check", request)
    drawing(original, "DRAWING CHANGED AFTER REVIEW")
    drawing(shortage, "SHORTAGE CHANGED AFTER REVIEW")
    result = handler.handle_request(
        "deliver_production_book",
        {
            **request,
            "delivery_mode": "pdf",
            "idempotency_key": "reviewed-book",
            "preparation_id": reviewed.get("preparation_id"),
            "accepted_warning_ids": reviewed.get("warning_ids", []),
        },
    )
    assert result["status"] == "completed", result
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "DRAWING AT BOOK REVIEW" in text
    assert "SHORTAGE AT BOOK REVIEW" in text
    assert "CHANGED AFTER REVIEW" not in text


def _request():
    return {"aerials": ["UTLN1000"], "sections": {"checklist": False}}


@pytest.mark.parametrize("change", ["replace", "remove"])
def test_book_checklist_and_audit_survive_source_changes_after_review(planning_handler, tmp_path, change):
    handler = planning_handler
    for rows in handler.reader._tables.values():
        for row in rows:
            if row.get("PARTNO") == "UTLN1000":
                row["DESCRIPT"] = "UTLN35A SYNTHETIC UNIT"
    handler.handle_request("refresh_data", {})
    folder = tmp_path / "templates" / "Production Checklists"
    folder.mkdir(parents=True)
    production = drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "REVIEWED PRODUCTION CHECKLIST")
    audit = drawing(folder / "UTLN35A Audit Checklist.pdf", "REVIEWED AUDIT CHECKLIST")
    handler.db.set_config("templates_path", str(folder.parent))
    request = {"aerials": ["UTLN1000"], "sections": {"checklist": True}}
    reviewed = handler.handle_request("preflight_check", request)
    for path in (production, audit):
        if change == "remove":
            path.unlink()
        else:
            drawing(path, "REPLACED AFTER REVIEW")
    result = handler.handle_request("deliver_production_book", _confirmed(request, reviewed))
    assert result["status"] == "completed", result
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "REVIEWED PRODUCTION CHECKLIST" in text
    assert "REVIEWED AUDIT CHECKLIST" in text
    assert "REPLACED AFTER REVIEW" not in text


def _confirmed(request, reviewed, key="confirmed-book", **options):
    return {
        **request,
        "delivery_mode": "pdf",
        "idempotency_key": key,
        "preparation_id": reviewed["preparation_id"],
        "accepted_warning_ids": reviewed["warning_ids"],
        **options,
    }


def test_book_retains_source_policy_report_date_and_output_settings(planning_handler, tmp_path):
    handler = planning_handler
    request = {**_request(), "sections": {"checklist": False, "production_orders_report": True}}
    reviewed = handler.handle_request("preflight_check", request)
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") == "ASSY-FRAME":
                row["DESCRIPT"] = "NEW SOURCE MUST NOT APPEAR"
    handler.reader = SanitizedPlanningReader(tables, tmp_path / "new-source")
    handler.handle_request("refresh_data", {})
    handler.db.set_override("ASSY-FRAME", ticket_type="PURCHASED", has_print=False)
    handler.db.set_config("output_path", str(tmp_path / "new-output"))
    new_shared = tmp_path / "new-shared"
    new_shared.mkdir()
    handler.db.set_config("shared_output_path", str(new_shared))
    result = handler.handle_request("deliver_production_book", _confirmed(request, reviewed))
    assert result["status"] == "completed", result
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "NEW SOURCE MUST NOT APPEAR" not in text
    assert "WELDED FRAME" in text
    assert "production_orders_report" in [section["name"] for section in result["sections"]]
    assert result["planning"]["as_of_date"] == date.today().isoformat()
    assert Path(result["output_path"]).is_relative_to(tmp_path / "output")
    assert not list(new_shared.iterdir())
    assert result["source"] == reviewed["source"]


@pytest.mark.parametrize("prefix,unit_type", [("KIT", "kit"), ("PART", "part_order")])
def test_combined_book_retains_grouping_pegging_and_forced_roots(planning_handler, prefix, unit_type):
    handler = planning_handler
    roots = [f"{prefix}-ONE", f"{prefix}-TWO"]
    tables = handler.reader._tables
    tables["SALES"] = []
    for row in tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-FRAME":
            row.update(ONHAND=0, AREA2QTY=0, AVAIL=0)
    for part, qty in zip(roots, (2, 3), strict=True):
        tables["PARTMAST"].append(
            {"PARTNO": part, "DESCRIPT": "SYNTHETIC COMBINED ROOT", "PART_ASSY": "A", "PARTTYPE": "ASSEMBLY"}
        )
        tables["BOM"].append({"BOMNO": part, "PARTNO": "ASSY-FRAME", "QTYPER": qty, "ITEMNO": "1"})
        tables["SALES"].append({"SONO": "SYN-COMBINED", "PARTNO": part, "ORQTYREQ": 1, "QTYSHIP": 0})
    handler.handle_request("refresh_data", {})
    request = {
        "sales_order": ["SYN-COMBINED"],
        "unit_types": [unit_type],
        "forced_work_order_part_numbers": [roots[0]],
        "sections": {"checklist": False},
    }
    reviewed = handler.handle_request("preflight_check", request)
    for row in tables["BOM"]:
        if row["BOMNO"] in roots:
            row["QTYPER"] = 20
    handler.handle_request("refresh_data", {})
    result = handler.handle_request("deliver_production_book", _confirmed(request, reviewed))
    assert result["status"] == "completed", result
    covers = [section for section in result["sections"] if section["name"] == "cover"]
    assert len(covers) == 1
    assert covers[0]["unit_type"] == unit_type
    assert covers[0]["unit_part_numbers"] == roots
    work_order = next(section for section in result["sections"] if section["name"] == "wo_ASSY-FRAME")
    assert work_order["pegged_unit_qty_map"] == dict(zip(roots, (2, 3), strict=True))
    assert any(section["name"] == f"wo_{roots[0]}" for section in result["sections"])


@pytest.mark.parametrize(
    "change",
    [
        {"sections": {"checklist": False, "cover": False}},
        {"work_order_types": []},
        {"forced_work_order_part_numbers": ["ASSY-FRAME"]},
        {"unit_types": ["kit"]},
        {"scope_mode": "unit_only", "unit_selector": {"part_number": "UTLN2000"}},
        {"drawings_path": "different-drawings"},
        {"output_path": "different-output"},
    ],
)
def test_book_content_changes_require_new_preparation(planning_handler, change):
    request = _request()
    reviewed = planning_handler.handle_request("preflight_check", request)
    result = planning_handler.handle_request("deliver_production_book", _confirmed({**request, **change}, reviewed))
    assert result["status"] == "failed", result
    assert "selection changed. Prepare again" in result["message"]
    assert result["print_jobs"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"scope_mode": "unit_only", "unit_selector": {"part_number": "UTLN2000"}},
        {"unit_types": ["kit"]},
        {"drawings_path": "another-drawing-folder"},
    ],
)
def test_direct_book_replay_rejects_changed_content_scope(planning_handler, change):
    handler = planning_handler
    handler.db.set_override("ASSY-FRAME", has_print=False)
    request = {**_request(), "idempotency_key": "direct-book-scope", "delivery_mode": "pdf"}
    result = handler.handle_request("deliver_production_book", request)
    assert result["status"] == "completed", result
    replay = handler.handle_request("deliver_production_book", request)
    assert replay["replayed"] and replay["delivery_id"] == result["delivery_id"]
    changed = handler.handle_request("deliver_production_book", {**request, **change})
    assert changed["idempotency_conflict"] is True, changed


def test_historical_book_receipt_replays_without_preparation(planning_handler):
    handler = planning_handler
    request = {**_request(), "idempotency_key": "historical-book", "delivery_mode": "pdf"}
    historical_identity = {
        "document_type": "full_production_book",
        "delivery_mode": "pdf",
        "aerials": ["UTLN1000"],
        "sales_order": [],
        "sections": request["sections"],
        "work_order_types": None,
        "shipout_types": None,
        "forced_work_order_part_numbers": [],
        "output_path": "",
        "requested_by": "system",
    }
    job = handler.db.create_job(
        "production_document_delivery", historical_identity, idempotency_key=request["idempotency_key"]
    )
    handler.db.start_job(job)
    handler.db.complete_job(
        job,
        {
            "delivery_id": job,
            "delivery_mode": "pdf",
            "status": "completed",
            "output_path": "retained-historical.pdf",
            "print_job_ids": [],
        },
    )
    replay = handler.handle_request("deliver_production_book", request)
    assert replay["replayed"] and replay["delivery_id"] == job
    assert replay["output_path"] == "retained-historical.pdf"
    changed = handler.handle_request("deliver_production_book", {**request, "unit_types": ["kit"]})
    assert changed["idempotency_conflict"] is True


@pytest.mark.parametrize("acknowledgement", ["missing", "other_preparation", "individual_kind"])
def test_book_acknowledgement_cannot_authorize_other_content(planning_handler, acknowledgement):
    request = _request()
    reviewed = planning_handler.handle_request("preflight_check", request)
    assert reviewed["warning_ids"]
    accepted = []
    if acknowledgement != "missing":
        other_request = (
            request if acknowledgement == "other_preparation" else {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]}
        )
        other = planning_handler.handle_request("preflight_check", other_request)
        accepted = other["warning_ids"]
        if acknowledgement == "individual_kind":
            reviewed = other
    result = planning_handler.handle_request(
        "deliver_production_book",
        _confirmed(request, reviewed, accepted_warning_ids=accepted),
    )
    assert result["status"] == "failed", result
    assert result["print_jobs"] == []
    assert "Confirm the warnings" in result["message"] or "unsupported. Prepare again" in result["message"]


def test_direct_book_call_cannot_bypass_warning(planning_handler):
    result = planning_handler.handle_request(
        "deliver_production_book",
        {
            **_request(),
            "delivery_mode": "pdf",
            "idempotency_key": "unconfirmed",
            "accepted_warning_ids": ["invented"],
            "allow_missing_drawings": True,
        },
    )
    assert result["status"] == "failed", result
    assert "Prepare and confirm" in result["message"]
    assert result["print_jobs"] == []


def test_book_cover_keeps_reviewed_business_date(planning_handler, monkeypatch):
    request = _request()
    reviewed = planning_handler.handle_request("preflight_check", request)
    expected = date.today().strftime("%B %d, %Y")

    class LaterDate(date):
        @classmethod
        def today(cls):
            return cls(2040, 1, 1)

    monkeypatch.setattr("datetime.date", LaterDate)
    result = planning_handler.handle_request("deliver_production_book", _confirmed(request, reviewed))
    assert result["status"] == "completed", result
    cover = PdfReader(result["output_path"]).pages[0].extract_text()
    assert f"Generated: {expected}" in cover
    assert "January 01, 2040" not in cover


@pytest.mark.parametrize("age_before_review", [True, False])
def test_book_stale_source_requires_current_review(planning_handler, monkeypatch, age_before_review):
    from tests.test_prepared_work_orders import _advance_clock

    request = _request()
    if age_before_review:
        _advance_clock(monkeypatch)
    reviewed = planning_handler.handle_request("preflight_check", request)
    if age_before_review:
        assert f"{reviewed['preparation_id']}:source" in reviewed["warning_ids"]
    else:
        _advance_clock(monkeypatch)
    result = planning_handler.handle_request("deliver_production_book", _confirmed(request, reviewed))
    assert result["status"] == ("completed" if age_before_review else "failed"), result
    if not age_before_review:
        assert "now stale. Prepare again" in result["message"]
        assert result["print_jobs"] == []


@pytest.mark.parametrize("fault", ["missing_payload", "changed_payload", "missing_drawing", "changed_template"])
def test_book_retained_input_failure_releases_no_print_children(planning_handler, tmp_path, fault):
    templates = tmp_path / "templates"
    templates.mkdir()
    drawing(templates / "Shortage list.pdf", "RETAINED SHORTAGE")
    drawings = tmp_path / "drawings"
    drawings.mkdir()
    drawing(drawings / "ASSY-FRAME.pdf", "RETAINED DRAWING")
    planning_handler.db.set_config("templates_path", str(templates))
    planning_handler.db.set_config("drawings_path", str(drawings))
    request = _request()
    reviewed = planning_handler.handle_request("preflight_check", request)
    payload_path = next((tmp_path / "output").glob("prepared_book*/*.json"))
    payload = json.loads(payload_path.read_text(encoding="utf-8"))
    if "payload" in fault:
        target = payload_path
    else:
        kind = "drawings" if "drawing" in fault else "templates"
        target = Path(payload[kind]["manifest"]["files"][0]["path"])
    assert target.resolve().is_relative_to(tmp_path.resolve())
    if fault.startswith("missing"):
        target.unlink()
    else:
        target.write_bytes(b"SYNTHETIC ALTERED RETAINED RESOURCE")
    result = planning_handler.handle_request(
        "deliver_production_book",
        _confirmed(
            request,
            reviewed,
            delivery_mode="print",
            printer_name="PCMRP-SYNTHETIC-NONEXISTENT-BOOK-FAULT",
        ),
    )
    assert result["status"] == "failed", result
    assert result["print_jobs"] == []


def test_book_preparation_survives_backend_restart_and_accepted_replay(publication_backends, tmp_path):
    writer, reopened = publication_backends
    handler = IPCHandler(db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db"))
    try:
        handler._replace_backend(writer)
        handler.reader = SanitizedPlanningReader(
            json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"], tmp_path / "source"
        )
        handler.handle_request("refresh_data", {})
        handler.handle_request("set_config", {"key": "output_path", "value": str(tmp_path / "output")})
        request = _request()
        reviewed = handler.handle_request("preflight_check", request)
        handler.close()
        handler = IPCHandler(db_path=str(tmp_path / "device.db"), snapshot_db_path=str(tmp_path / "source.db"))
        handler._replace_backend(reopened)
        delivery = _confirmed(request, reviewed)
        result = handler.handle_request("deliver_production_book", delivery)
        assert result["status"] == "completed", result
        history = handler.handle_request("get_production_document_delivery", {"delivery_id": result["delivery_id"]})
        assert history["preparation_id"] == reviewed["preparation_id"]
        Path(result["preparation_resource"]["path"]).unlink()
        replay = handler.handle_request("deliver_production_book", delivery)
        assert replay["replayed"] and replay["delivery_id"] == result["delivery_id"]
    finally:
        handler.close()

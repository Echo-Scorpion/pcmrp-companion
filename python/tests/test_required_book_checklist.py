"""A requested production checklist cannot silently disappear from a Book."""

import json
from pathlib import Path

import pytest
from pypdf import PdfReader

from book_builder.production_operations import PRINT_JOB_TYPE, ProductionOperations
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


@pytest.fixture
def checklist_handler(planning_handler, tmp_path):
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") in ("UTLN1000", "UTLN2000"):
                row["DESCRIPT"] = "UTLN35A SYNTHETIC CHECKLIST UNIT"
    planning_handler.reader = SanitizedPlanningReader(tables, tmp_path / "synthetic-source")
    planning_handler.handle_request("refresh_data", {})
    templates = tmp_path / "templates"
    templates.mkdir()
    planning_handler.db.set_config("templates_path", str(templates))
    return planning_handler


@pytest.mark.parametrize("mode", ["pdf", "print"])
def test_missing_requested_checklist_fails_without_releasing_book(checklist_handler, publication_backends, mode):
    writer, observer = publication_backends
    documents = checklist_handler._get_production_documents()
    operations = ProductionOperations(
        db=writer,
        packet_builder=documents.generate_individual_work_orders,
        book_builder=documents.generate_production_book,
        start_print_worker=lambda: None,
    )
    result = operations.deliver_production_book(
        {
            "idempotency_key": "missing-checklist",
            "delivery_mode": mode,
            "printer_name": "PCMRP-SYNTHETIC-NONEXISTENT-REQUIRED-CHECKLIST",
            "aerials": ["UTLN1000"],
            "sections": {"checklist": True},
        }
    )
    assert result["status"] == "failed", result
    assert "UTLN35A" in result["message"]
    assert "Fix the template or deselect Production Checklist" in result["message"]
    assert result["print_jobs"] == []
    assert result["regenerate_allowed"] is True
    assert not result.get("output_path")
    assert observer.claim_next_job(PRINT_JOB_TYPE) is None
    assert operations.get_delivery({"delivery_id": result["delivery_id"]})["status"] == "failed"


def test_preflight_rejects_missing_requested_checklist(checklist_handler):
    with pytest.raises(ValueError, match="Missing Production Checklist template for: UTLN35A"):
        checklist_handler.handle_request("preflight_check", {"aerials": ["UTLN1000"]})


def _install_template(handler):
    folder = Path(handler.db.get_config("templates_path")) / "Production Checklists"
    folder.mkdir(exist_ok=True)
    return drawing(folder / "UTLN35A & UVN35A Production Checklist.pdf", "REQUIRED CHECKLIST")


def test_removing_template_after_preflight_stops_fresh_generation_and_repair_recovers(checklist_handler):
    template = _install_template(checklist_handler)
    original = template.read_bytes()
    request = {"aerials": ["UTLN1000"], "delivery_mode": "pdf"}
    checklist_handler.handle_request("preflight_check", request)
    template.unlink()
    failed = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "removed-after-check"}
    )
    assert failed["status"] == "failed"
    assert failed["regenerate_allowed"] is True
    template.write_bytes(original)
    checklist_handler.handle_request("preflight_check", request)
    fixed = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "fixed-template"}
    )
    assert fixed["status"] == "completed", fixed
    assert any("REQUIRED CHECKLIST" in page.extract_text() for page in PdfReader(fixed["output_path"]).pages)
    template.unlink()
    replay = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "fixed-template"}
    )
    assert replay["replayed"] is True and replay["delivery_id"] == fixed["delivery_id"]
    assert replay["template_resources"] == fixed["template_resources"]


def test_deselection_recovers_without_template(checklist_handler):
    request = {"aerials": ["UTLN1000"], "sections": {"checklist": False}}
    checklist_handler.handle_request("preflight_check", request)
    result = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "deselected", "delivery_mode": "pdf"}
    )
    assert result["status"] == "completed", result
    assert not any(section["name"].startswith("checklist_") for section in result["sections"])


@pytest.mark.parametrize("model", ["UNSUPPORTED", ""])
def test_unmapped_models_cannot_silently_omit_checklist(checklist_handler, tmp_path, model):
    _install_template(checklist_handler)
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") in ("UTLN1000", "UTLN2000"):
                row["DESCRIPT"] = model
                row["DESSION"] = model
                row["MODEL_NO"] = model
    checklist_handler.reader = SanitizedPlanningReader(tables, tmp_path / "unmapped-source")
    checklist_handler.handle_request("refresh_data", {})
    request = {"aerials": ["UTLN1000", "UTLN2000"]}
    expected = model or "unknown model"
    with pytest.raises(ValueError, match=expected):
        checklist_handler.handle_request("preflight_check", request)
    result = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "unmapped-model", "delivery_mode": "pdf"}
    )
    assert result["status"] == "failed" and expected in result["message"]


def test_all_requested_models_are_checked_before_any_book_is_published(checklist_handler, tmp_path):
    _install_template(checklist_handler)
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    for rows in tables.values():
        for row in rows:
            if row.get("PARTNO") == "UTLN1000":
                row["DESCRIPT"] = "UTLN35A SYNTHETIC UNIT"
            elif row.get("PARTNO") == "UTLN2000":
                row["DESCRIPT"] = "UTLN41 SYNTHETIC UNIT"
    checklist_handler.reader = SanitizedPlanningReader(tables, tmp_path / "mixed-model-source")
    checklist_handler.handle_request("refresh_data", {})
    request = {"aerials": ["UTLN1000", "UTLN2000"]}
    with pytest.raises(ValueError, match="UTLN41"):
        checklist_handler.handle_request("preflight_check", request)
    result = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "missing-second-model", "delivery_mode": "pdf"}
    )
    assert result["status"] == "failed" and "UTLN41" in result["message"]
    assert not result.get("output_path") and result["print_jobs"] == []


def test_no_template_configuration_stops_requested_checklist(checklist_handler, tmp_path, monkeypatch):
    Path(checklist_handler.db.get_config("templates_path")).rmdir()
    checklist_handler.db.set_config("templates_path", "")
    monkeypatch.chdir(tmp_path)
    with pytest.raises(ValueError, match="Fix the template or deselect"):
        checklist_handler.handle_request("preflight_check", {"aerials": ["UTLN1000"]})


def test_non_aerial_book_and_individual_preflight_do_not_require_checklists(checklist_handler, tmp_path):
    tables = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))["tables"]
    tables["SALES"].append({**tables["SALES"][0], "SONO": "S-PART", "PARTNO": "ASSY-FRAME"})
    checklist_handler.reader = SanitizedPlanningReader(tables, tmp_path / "non-aerial-source")
    checklist_handler.handle_request("refresh_data", {})
    request = {"sales_order": ["S-PART"], "sections": {"checklist": True}}
    checklist_handler.handle_request("preflight_check", request)
    result = checklist_handler.handle_request(
        "deliver_production_book", {**request, "idempotency_key": "non-aerial", "delivery_mode": "pdf"}
    )
    assert result["status"] == "completed", result
    assert not any(section["name"].startswith("checklist_") for section in result["sections"])
    checklist_handler.handle_request("preflight_check", {"items": [{"part_number": "ASSY-FRAME", "qty": 3}]})

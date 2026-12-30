"""Durable Report generation replays its original preparation and PDF receipt."""

from unittest.mock import MagicMock

import pytest
from pypdf import PdfReader

from book_builder.document_artifact import read_verified_pdf
from book_builder.production_operations import ProductionOperations
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_prepared_reports import _confirmed, _request
from tests.test_production_planning_baseline import planning_handler  # noqa: F401


@pytest.fixture
def report_delivery(planning_handler, publication_backends):  # noqa: F811
    writer, reader = publication_backends
    handler = planning_handler
    handler._replace_backend(writer)
    scope = _request(handler)
    reviewed = handler.handle_request("preflight_check", scope)
    params = _confirmed(scope, reviewed, idempotency_key="retained-report-1")
    owner = handler._get_production_operations()
    unexpected = MagicMock(side_effect=AssertionError("Replay tried to regenerate"))
    reopened = ProductionOperations(
        db=reader,
        packet_builder=unexpected,
        book_builder=unexpected,
        start_print_worker=unexpected,
        prepared_report_renderer=unexpected,
    )
    return handler, owner, reopened, params, unexpected


def test_report_replay_after_owner_reopen_preserves_verified_pdf(report_delivery):
    _, owner, reopened, params, unexpected = report_delivery
    first = owner.deliver_prepared_report(params)
    assert first["status"] == "completed" and first["replayed"] is False
    original = read_verified_pdf(first["output_path"], first["artifact"])
    replay = reopened.deliver_prepared_report(params)
    assert replay == {**first, "replayed": True}
    assert read_verified_pdf(replay["output_path"], replay["artifact"]) == original
    unexpected.assert_not_called()


def test_report_lost_completion_acknowledgement_replays_committed_pdf(report_delivery, monkeypatch):
    handler, owner, reopened, params, unexpected = report_delivery
    complete = handler.db.complete_job

    def lose_ack(*args, **kwargs):
        complete(*args, **kwargs)
        raise RuntimeError("Synthetic lost completion acknowledgement")

    monkeypatch.setattr(handler.db, "complete_job", lose_ack)
    result = owner.deliver_prepared_report(params)
    assert result["status"] == "completed"
    assert reopened.deliver_prepared_report(params)["delivery_id"] == result["delivery_id"]
    read_verified_pdf(result["output_path"], result["artifact"])
    unexpected.assert_not_called()


def test_competing_report_request_observes_running_without_rendering_twice(report_delivery, monkeypatch):
    _, owner, reopened, params, unexpected = report_delivery
    render = owner._prepared_report_renderer
    observed = []

    def during_render(*args, **kwargs):
        observed.append(reopened.deliver_prepared_report(params))
        return render(*args, **kwargs)

    monkeypatch.setattr(owner, "_prepared_report_renderer", during_render)
    result = owner.deliver_prepared_report(params)
    assert result["status"] == "completed"
    assert len(observed) == 1 and observed[0]["status"] == "running"
    assert observed[0]["delivery_id"] == result["delivery_id"]
    unexpected.assert_not_called()


@pytest.mark.parametrize(
    "change", [{"visible_parts": []}, {"preparation_id": "different"}, {"accepted_warning_ids": ["other"]}]
)
def test_report_command_cannot_change_reviewed_content(report_delivery, change):
    _, owner, reopened, params, unexpected = report_delivery
    assert owner.deliver_prepared_report(params)["status"] == "completed"
    changed = reopened.deliver_prepared_report({**params, **change})
    assert changed["status"] == "failed" and changed["idempotency_conflict"] is True
    unexpected.assert_not_called()


def test_failed_report_requires_explicit_new_command_and_keeps_retained_inputs(report_delivery, monkeypatch):
    handler, owner, reopened, params, unexpected = report_delivery
    render = owner._prepared_report_renderer
    failed_render = MagicMock(side_effect=RuntimeError("Synthetic render failure"))
    monkeypatch.setattr(owner, "_prepared_report_renderer", failed_render)
    first = owner.deliver_prepared_report(params)
    assert first["status"] == "failed"
    assert reopened.deliver_prepared_report(params)["status"] == "failed"
    failed_render.assert_called_once()
    unexpected.assert_not_called()
    for row in handler.reader._tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-FRAME":
            row["DESCRIPT"] = "CHANGED AFTER REVIEW"
    handler.handle_request("refresh_data", {})
    handler.db.set_override("ASSY-FRAME", ticket_type="PURCHASED")
    monkeypatch.setattr(owner, "_prepared_report_renderer", render)
    retried = owner.deliver_prepared_report({**params, "idempotency_key": "retained-report-explicit-retry"})
    assert retried["status"] == "completed" and retried["preparation_id"] == params["preparation_id"]
    text = "\n".join(page.extract_text() for page in PdfReader(retried["output_path"]).pages)
    assert "WELDED FRAME" in text and "CHANGED AFTER REVIEW" not in text


def test_report_generation_requires_command_identity(report_delivery):
    handler, owner, _, params, _ = report_delivery
    before = handler.db.list_jobs()
    result = owner.deliver_prepared_report({**params, "idempotency_key": ""})
    assert result["status"] == "failed"
    assert handler.db.list_jobs() == before

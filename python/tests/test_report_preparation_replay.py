"""Preparation identities prevent accidental recapture after a lost response."""

from unittest.mock import MagicMock

import pytest
from pypdf import PdfReader

from book_builder.production_operations import PREPARATION_JOB_TYPE, ProductionOperations
from tests.test_document_publication import publication_backends  # noqa: F401
from tests.test_prepared_reports import _confirmed, _request
from tests.test_production_planning_baseline import planning_handler  # noqa: F401

IDENTITY = "1234567812345678123456781234abcd"


@pytest.fixture
def preparation_case(publication_backends):  # noqa: F811
    writer, reader = publication_backends
    unused = MagicMock(side_effect=AssertionError("Unexpected document/print operation"))

    def prepare(_params, identity):
        return {"view": {"preparation_id": identity, "warning_ids": []}, "resource": {"retained": identity}}

    preparer = MagicMock(side_effect=prepare)

    def owner(database, callback):
        return ProductionOperations(
            db=database,
            packet_builder=unused,
            book_builder=unused,
            start_print_worker=unused,
            report_preparer=callback,
        )

    return writer, reader, owner(writer, preparer), owner(reader, unused), preparer, unused


def test_preparation_replays_stored_view_after_owner_reopen(preparation_case):
    writer, _, owner, reopened, preparer, unused = preparation_case
    params = {"aerials": ["UTLN1000"]}
    first = owner.prepare_make_report(params, preparation_id=IDENTITY)
    assert first["preparation_id"] == IDENTITY
    job = writer.get_job_by_idempotency_key(f"document-preparation:{IDENTITY}")
    assert job["type"] == PREPARATION_JOB_TYPE and job["status"] == "completed"
    reopened._report_preparer = None
    assert reopened.prepare_make_report(params, preparation_id=IDENTITY) == first
    preparer.assert_called_once_with(params, IDENTITY)
    unused.assert_not_called()


def test_preparation_lost_completion_ack_returns_committed_view(preparation_case, monkeypatch):
    writer, _, owner, reopened, preparer, unused = preparation_case
    complete = writer.complete_job

    def lose_ack(*args, **kwargs):
        complete(*args, **kwargs)
        raise RuntimeError("Synthetic lost preparation acknowledgement")

    monkeypatch.setattr(writer, "complete_job", lose_ack)
    first = owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    assert reopened.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY) == first
    preparer.assert_called_once()
    unused.assert_not_called()


def test_competing_preparation_cannot_start_a_second_capture(preparation_case):
    _, _, owner, reopened, preparer, unused = preparation_case
    original = preparer.side_effect
    observed = []

    def competing(params, identity):
        with pytest.raises(ValueError) as error:
            reopened.prepare_make_report(params, preparation_id=identity)
        observed.append(error.value.code)
        return original(params, identity)

    preparer.side_effect = competing
    assert owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)["preparation_id"] == IDENTITY
    assert observed == ["in_progress"]
    unused.assert_not_called()


def test_changed_preparation_command_conflicts_without_capture(preparation_case):
    _, _, owner, reopened, preparer, unused = preparation_case
    owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    with pytest.raises(ValueError) as error:
        reopened.prepare_make_report({"aerials": ["UTLN3000"]}, preparation_id=IDENTITY)
    assert error.value.code == "changed_command"
    preparer.assert_called_once()
    unused.assert_not_called()


def test_failed_preparation_never_automatically_recaptures(preparation_case):
    _, _, owner, reopened, preparer, unused = preparation_case
    preparer.side_effect = RuntimeError("Synthetic capture failure")
    with pytest.raises(RuntimeError, match="Synthetic capture"):
        owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    with pytest.raises(ValueError) as error:
        reopened.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    assert error.value.code == "failed"
    preparer.assert_called_once()
    unused.assert_not_called()


@pytest.mark.parametrize("identity", ["", "invalid", "0" * 32, IDENTITY.upper(), 123])
def test_invalid_preparation_identity_changes_no_jobs(preparation_case, identity):
    writer, _, owner, _, preparer, _ = preparation_case
    before = writer.list_jobs()
    with pytest.raises(ValueError):
        owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=identity)
    assert writer.list_jobs() == before
    preparer.assert_not_called()


def test_preparation_claim_loss_cannot_capture_without_a_claim(preparation_case, monkeypatch):
    writer, _, owner, reopened, preparer, unused = preparation_case
    start = writer.start_job

    def lose_claim(*args, **kwargs):
        start(*args, **kwargs)
        return None

    monkeypatch.setattr(writer, "start_job", lose_claim)
    for current in (owner, reopened):
        with pytest.raises(ValueError) as error:
            current.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
        assert error.value.code == "in_progress"
    preparer.assert_not_called()
    unused.assert_not_called()


def test_completed_preparation_identity_is_checked_before_replay(preparation_case):
    writer, _, owner, reopened, preparer, unused = preparation_case
    owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    job = writer.get_job_by_idempotency_key(f"document-preparation:{IDENTITY}")
    writer.complete_job(job["id"], {"view": {"preparation_id": "different"}, "resource": {}})
    with pytest.raises(ValueError) as replay:
        reopened.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    assert replay.value.code == "unavailable"
    preparer.assert_called_once()
    unused.assert_not_called()


def test_invalid_preparer_identity_is_never_published_completed(preparation_case):
    writer, _, owner, reopened, preparer, unused = preparation_case
    preparer.side_effect = lambda *_: {"view": {"preparation_id": "different"}, "resource": {}}
    with pytest.raises(ValueError) as error:
        owner.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    assert error.value.code == "unavailable"
    job = writer.get_job_by_idempotency_key(f"document-preparation:{IDENTITY}")
    assert job["status"] == "failed"
    with pytest.raises(ValueError) as replay:
        reopened.prepare_make_report({"aerials": ["UTLN1000"]}, preparation_id=IDENTITY)
    assert replay.value.code == "failed"
    preparer.assert_called_once()
    unused.assert_not_called()


def test_replayed_report_preparation_does_not_capture_changed_source(planning_handler, monkeypatch):  # noqa: F811
    handler = planning_handler
    params = _request(handler)
    operations = handler._get_production_operations()
    preparer = MagicMock(wraps=operations._report_preparer)
    monkeypatch.setattr(operations, "_report_preparer", preparer)
    view = operations.prepare_make_report(params, preparation_id=IDENTITY)
    for row in handler.reader._tables["PARTMAST"]:
        if row["PARTNO"] == "ASSY-FRAME":
            row["DESCRIPT"] = "CHANGED AFTER PREPARATION"
    handler.handle_request("refresh_data", {})
    handler.db.set_override("ASSY-FRAME", ticket_type="PURCHASED")
    assert operations.prepare_make_report(params, preparation_id=IDENTITY) == view
    preparer.assert_called_once()
    result = operations.deliver_prepared_report(_confirmed(params, view, idempotency_key="prepared-replay-pdf"))
    text = "\n".join(page.extract_text() for page in PdfReader(result["output_path"]).pages)
    assert "WELDED FRAME" in text and "CHANGED AFTER PREPARATION" not in text

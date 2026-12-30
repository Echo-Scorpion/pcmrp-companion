"""Queued printing must preserve the originally published PDF bytes."""

import hashlib
import json
import sys
from unittest.mock import MagicMock

import pytest
from pypdf import PdfWriter

from book_builder.document_artifact import ArtifactError, describe_pdf, read_verified_pdf
from book_builder.job_worker import PrintJobWorker
from book_builder.main import IPCHandler
from book_builder.production_operations import ProductionOperations
from tests.pdf_fixtures import write_pdf
from tests.test_document_publication import publication_backends as publication_backends


def write_packet(path, marker="original"):
    write_pdf(path, marker, ((360, 720), (792, 612)))


def decode(value):
    return json.loads(value) if isinstance(value, str) else value


@pytest.fixture(params=["individual", "book"])
def artifact_delivery(request, publication_backends, tmp_path, monkeypatch):
    db, worker_db = publication_backends
    pdf = tmp_path / "packet.pdf"
    write_packet(pdf)
    packet = {"part_number": "TEST-PART", "qty": 3, "output_path": str(pdf), "staple": True}
    builder = MagicMock(return_value={"packets": [packet], "print_jobs": [packet], "output_path": str(pdf)})
    starter = MagicMock()
    operations = ProductionOperations(db=db, packet_builder=builder, book_builder=builder, start_print_worker=starter)
    printer = MagicMock()
    printer.StartDocPrinter.return_value = 417
    printer.WritePrinter.side_effect = lambda _handle, payload: len(payload)
    monkeypatch.setitem(sys.modules, "win32print", printer)
    params = {
        "idempotency_key": "original-packet",
        "delivery_mode": "print",
        "printer_name": "Synthetic printer only",
        "items": [{"part_number": "TEST-PART", "qty": 3}],
        "aerials": ["TEST-UNIT"],
        "staple_position": "StapleTopLeft",
    }
    deliver = (
        operations.deliver_individual_work_orders
        if request.param == "individual"
        else operations.deliver_production_book
    )
    result = deliver(params)
    assert result["status"] == "submitted", result
    handler = IPCHandler.__new__(IPCHandler)
    worker = PrintJobWorker(worker_db, handler._execute_print_job)
    return db, worker_db, operations, pdf, printer, worker, result


def execute_next(worker_db, worker):
    job = worker_db.claim_next_job("print_document")
    assert job is not None
    worker._process(job)
    return worker_db.get_job(job["id"])


def test_changed_packet_never_opens_printer(artifact_delivery):
    _, worker_db, operations, pdf, printer, worker, delivery = artifact_delivery
    old_size = pdf.stat().st_size
    write_packet(pdf, "tampered")
    assert pdf.stat().st_size == old_size  # Size alone cannot detect this replacement.
    job = execute_next(worker_db, worker)
    assert job["status"] == "failed"
    result = decode(job["result"])
    assert result["submission_state"] == "not_submitted"
    assert result["spool_job_id"] is None
    assert operations.get_delivery({"delivery_id": delivery["delivery_id"]})["retry_allowed"] is False
    printer.OpenPrinter.assert_not_called()


def test_legacy_reprint_is_not_given_fabricated_provenance(artifact_delivery):
    db, _, operations, _, printer, _, delivery = artifact_delivery
    child = delivery["print_jobs"][0]
    db.cancel_job(child["id"])
    legacy_data = dict(child["data"])
    legacy_data.pop("artifact")
    old_id = db.create_job("print_document", legacy_data)
    db.start_job(old_id)
    db.complete_job(old_id, {"submission_state": "submitted", "spool_job_id": 100})
    count = len(db.list_jobs(job_type="print_document"))
    result = operations.reprint_job({"job_id": old_id, "idempotency_key": "legacy-reprint"})
    assert result["status"] == "failed"
    assert "no verified original PDF" in result["message"]
    assert len(db.list_jobs(job_type="print_document")) == count
    assert "artifact" not in decode(db.get_job(old_id)["data"])
    printer.OpenPrinter.assert_not_called()


def test_recorded_artifact_survives_replay_and_reprint(artifact_delivery):
    db, worker_db, _, pdf, printer, worker, delivery = artifact_delivery
    original = execute_next(worker_db, worker)
    artifact = decode(original["data"])["artifact"]
    assert artifact["version"] == 1
    assert artifact["sha256"] == hashlib.sha256(pdf.read_bytes()).hexdigest()
    assert artifact["byte_length"] == pdf.stat().st_size
    assert artifact["page_count"] == 2
    assert artifact["page_sizes"] == [[360, 720], [792, 612]]
    # A fresh owner using a separate backend connection must use persisted evidence.
    builder = MagicMock(side_effect=AssertionError("Must not regenerate an old packet"))
    reopened = ProductionOperations(
        db=worker_db, packet_builder=builder, book_builder=builder, start_print_worker=MagicMock()
    )
    request = {"job_id": original["id"], "idempotency_key": "retained-reprint"}
    reprint = reopened.reprint_job(request)
    assert reprint["data"]["artifact"] == artifact
    assert reopened.reprint_job(request)["id"] == reprint["id"]
    assert decode(db.get_job(original["id"])["data"])["artifact"] == artifact
    assert (
        reopened.get_delivery({"delivery_id": delivery["delivery_id"]})["print_jobs"][0]["data"]["artifact"] == artifact
    )
    result = execute_next(worker_db, worker)
    assert result["status"] == "completed"
    assert printer.StartDocPrinter.call_count == 2


def test_change_after_reprint_admission_is_rejected_by_worker(artifact_delivery):
    _, worker_db, operations, pdf, printer, worker, _ = artifact_delivery
    original = execute_next(worker_db, worker)
    reprint = operations.reprint_job({"job_id": original["id"], "idempotency_key": "later-change"})
    assert reprint["status"] == "pending"
    printer.reset_mock()
    write_packet(pdf, "changed after reprint admission")
    assert execute_next(worker_db, worker)["status"] == "failed"
    printer.OpenPrinter.assert_not_called()


def test_verified_bytes_are_used_even_if_path_changes_after_read(artifact_delivery):
    _, worker_db, _, pdf, printer, worker, _ = artifact_delivery
    original_bytes = pdf.read_bytes()

    def replace_after_verification(_name):
        write_packet(pdf, "changed when the printer opened")
        return object()

    printer.OpenPrinter.side_effect = replace_after_verification
    assert execute_next(worker_db, worker)["status"] == "completed"
    payload = printer.WritePrinter.call_args.args[1]
    assert (
        payload
        == b"\x1b%-12345X@PJL SET STAPLE=LEFTTOP\r\n@PJL ENTER LANGUAGE=PDF\r\n" + original_bytes + b"\x1b%-12345X"
    )
    assert pdf.read_bytes() != original_bytes


def test_retry_of_changed_packet_is_rejected_without_requeue(artifact_delivery):
    db, worker_db, operations, pdf, printer, worker, _ = artifact_delivery
    write_packet(pdf, "replacement")
    original = execute_next(worker_db, worker)
    result = operations.retry_job({"job_id": original["id"]})
    assert result["retry_allowed"] is False
    assert "generate" in result["message"].lower()
    assert db.get_job(original["id"])["status"] == "failed"
    assert worker_db.claim_next_job("print_document") is None
    printer.OpenPrinter.assert_not_called()


@pytest.mark.parametrize("problem", ["missing", "legacy", "malformed", "future"])
def test_unverifiable_packets_never_open_printer_or_auto_retry(artifact_delivery, problem):
    db, worker_db, _, pdf, printer, worker, delivery = artifact_delivery
    child = delivery["print_jobs"][0]
    db.cancel_job(child["id"])
    data = dict(child["data"], auto_retry=True)
    if problem == "missing":
        pdf.unlink()
    elif problem == "legacy":
        data.pop("artifact")
    elif problem == "malformed":
        data["artifact"] = {"sha256": "bad"}
    else:
        data["artifact"] = {**data["artifact"], "version": 2}
    db.create_job("print_document", data)
    job = execute_next(worker_db, worker)
    assert job["status"] == "failed"
    result = decode(job["result"])
    assert result["artifact_invalid"] is True
    assert result["retry_safe"] is True
    assert result["submission_state"] == "not_submitted"
    assert result["spool_job_id"] is None
    assert "Generate a new document" in result["error"]
    assert worker_db.claim_next_job("print_document") is None
    printer.OpenPrinter.assert_not_called()


@pytest.mark.parametrize("kind", ["corrupt", "empty", "encrypted"])
def test_unreadable_pdf_cannot_be_described(tmp_path, kind):
    path = tmp_path / "unreadable.pdf"
    writer = PdfWriter()
    if kind == "encrypted":
        writer.add_blank_page(width=612, height=792)
        writer.encrypt("synthetic-password")
    writer.write(path)
    if kind == "corrupt":
        path.write_bytes(b"not a PDF")
    with pytest.raises(ArtifactError, match="no readable pages"):
        describe_pdf(str(path))


@pytest.mark.parametrize(
    "field,value",
    [
        ("version", True),
        ("version", 2),
        ("sha256", "invalid"),
        ("byte_length", -1),
        ("page_count", 0),
        ("page_sizes", []),
        ("artifact_id", None),
    ],
)
def test_malformed_description_is_rejected(tmp_path, field, value):
    pdf = tmp_path / "packet.pdf"
    write_packet(pdf)
    artifact = describe_pdf(str(pdf))
    artifact[field] = value
    with pytest.raises(ArtifactError, match="invalid or unsupported"):
        read_verified_pdf(str(pdf), artifact)


def test_page_metadata_must_match_retained_pdf(tmp_path):
    pdf = tmp_path / "packet.pdf"
    write_packet(pdf)
    artifact = describe_pdf(str(pdf))
    artifact["page_sizes"].reverse()
    with pytest.raises(ArtifactError, match="page description does not match"):
        read_verified_pdf(str(pdf), artifact)


def test_reprint_rejects_replaced_original_without_creating_job(artifact_delivery):
    db, worker_db, operations, pdf, printer, worker, _ = artifact_delivery
    original = execute_next(worker_db, worker)
    assert original["status"] == "completed"
    printer.reset_mock()
    before = len(db.list_jobs(job_type="print_document"))
    write_packet(pdf, "replacement")
    result = operations.reprint_job({"job_id": original["id"], "idempotency_key": "reprint-original"})
    assert result["status"] == "failed"
    assert "generate" in result["message"].lower()
    assert len(db.list_jobs(job_type="print_document")) == before
    printer.OpenPrinter.assert_not_called()

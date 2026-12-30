"""A retained reference follows the generated packet through the existing PDF flow."""

import json
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pypdf import PdfReader

from book_builder.bridge_assertions import Actor
from book_builder.service.api_contract import DocumentNotFound, ServiceContext
from book_builder.service.individual_api import execute_individual
from book_builder.service.individual_documents import generate_individual
from book_builder.service.individual_generation import individual_generation_result
from book_builder.service.individual_review import individual_preparation_view
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import ReportJob
from pilot_tests.test_individual_document_inputs import retained  # noqa: F401
from pilot_tests.test_individual_generation import generation_work as generation_work


def test_reference_binds_each_work_order_without_stamping_drawings_or_changing_order(
    generation_work,  # noqa: F811
    tmp_path,
):
    attempt, payload, prepared, origin = generation_work
    directory = tmp_path / "generation"
    directory.mkdir()
    result = generate_individual(attempt, payload, origin=origin, directory=directory)
    original = directory / result["relative_path"]
    pages = [page.extract_text() for page in PdfReader(original).pages]
    token = attempt.job_id.hex.upper()
    prefix = "WO-" + "-".join(token[i : i + 8] for i in range(0, 32, 8))
    assert len(pages) == 5 and [packet["qty"] for packet in result["packets"]] == [3, 4]
    for number, start in ((1, 0), (2, 3)):
        reference = f"{prefix}-{number:03d}"
        assert reference in pages[start] and "Paper alone does not authorize production" in pages[start]
        packet = result["packets"][number - 1]
        copy = directory / packet["relative_path"]
        assert PdfReader(copy).pages[0].extract_text() == pages[start]
        assert sha256(copy.read_bytes()).hexdigest() == packet["artifact"]["sha256"]
    assert all(prefix not in pages[index] for index in (1, 2, 4))
    assert "EARLY DRAWING" in pages[1] and "LATE DRAWING" in pages[2]
    assert sha256(original.read_bytes()).hexdigest() == result["artifact"]["sha256"]
    assert result["preparation_id"] == prepared["view"]["preparation_id"]


def test_packet_query_projects_retained_receipts_without_dispatch_or_changing_the_pdf(
    generation_work,  # noqa: F811
    tmp_path,
):
    attempt, payload, prepared, origin = generation_work
    command = attempt.command
    directory = tmp_path / "reopened"
    directory.mkdir()
    result = generate_individual(attempt, payload, origin=origin, directory=directory)
    receipt = json.dumps(result).encode()
    actor = Actor("S-1-5-21-1-2-3-1010", uuid4())
    context = ServiceContext(instance_id=str(attempt.instance_id), actor_sid=actor.sid)

    class OwnedReceipts:
        instance_id = attempt.instance_id
        _work_order_store = None
        _dispatch = None
        _pick_lists = None
        inspect_packet = ReportService.inspect_packet

        def read(self, caller, job_id, *, document_kind):
            assert caller == actor and job_id == attempt.job_id and document_kind == "individual"
            return ReportJob(job_id, "generate", command.generation_id, 1, command.business_date, "completed", 3, None)

        def individual_original(self, caller, job_id):
            assert caller == actor and job_id == attempt.job_id
            return individual_generation_result(receipt, command, retained_preparation=payload), None

        def individual_reviewed(self, caller, preparation_id):
            assert caller == actor and preparation_id == command.preparation_id
            return individual_preparation_view(prepared)

    def read(**values):
        query = json.dumps({"job_id": attempt.job_id.hex} | values).encode()
        request = SimpleNamespace(path="/work-orders/job-status", body=query)
        status, response = execute_individual(OwnedReceipts(), actor, context, request)
        assert status == 200
        return response

    original = read()
    assert not {"packet_status", "separate_request", "overlap"} & original.keys()
    checked = read(packet_number=1)
    packet = checked.pop("packet_status")
    assert checked == original
    assert packet["state"] == "unconnected" and packet["packet"]["part_number"] == "UTLN-TEST"
    assert packet["components"][0]["packet_required"] == "30"
    assert packet["materials"] is packet["progress"] is packet["release"] is None
    assert packet["reference"] in PdfReader(directory / result["relative_path"]).pages[0].extract_text()
    second = read(packet_number=2)["packet_status"]
    assert second["packet"]["part_number"] == "COMP" and second["reference"].endswith("-002")
    assert "relative_path" not in json.dumps(second) and "resource" not in json.dumps(second)
    with pytest.raises(DocumentNotFound):
        read(packet_number=3)
    assert sha256((directory / result["relative_path"]).read_bytes()).hexdigest() == result["artifact"]["sha256"]

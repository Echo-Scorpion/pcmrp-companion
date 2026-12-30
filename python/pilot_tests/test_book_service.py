"""Exercise Book work through the durable coordinator and Windows document Job."""

import base64
import json
import sys
from datetime import date
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from pypdf import PdfReader

from book_builder.service.book_queries import BookSections
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.report_artifacts import ReportContentQuery, ReportOriginalUnavailable
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import GenerateBook, PrepareBook
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_individual_service import coordinator, library  # noqa: F401
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from tests.test_source_generation import INSTANCE


@pytest.mark.timeout(90, func_only=True)
def test_book_coordinator_retains_pdf_and_print_groups(reports, library, tmp_path, monkeypatch):  # noqa: F811
    publications, library_generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, execution), service.worker():
        query = PrepareBook.model_validate_json(
            json.dumps(
                {
                    "command_id": str(uuid4()),
                    "generation_id": reports[2].generation_id,
                    "policy_revision": 1,
                    "business_date": planning_as_of_date(),
                    "library": {
                        "resource_id": library_generation.resource.resource_id,
                        "generation_id": library_generation.generation_id,
                    },
                    "sales_order": ["SO1"],
                    "sections": BookSections(checklist=False, production_orders_report=True).model_dump(
                        exclude_none=True
                    ),
                    "forced_work_order_part_numbers": ["COMP"],
                }
            )
        )
        admitted = service.admit(OPERATOR, query)
        assert service.step()
        completed = service.read(OPERATOR, admitted.job_id, document_kind="book")
        assert completed.state == "completed", completed
        with pytest.raises(KeyError):
            service.read(OPERATOR, admitted.job_id, document_kind="individual")
        basis, digest = service.book_preparation_basis(OPERATOR, admitted.job_id)
        view = service.reviewed(OPERATOR, admitted.job_id)
        assert "resource" not in view

        def forbidden(*args, **kwargs):
            pytest.fail("Book generation attempted to reopen source, policy or library")

        monkeypatch.setattr(service._sources, "retained", forbidden)
        monkeypatch.setattr(service._policies, "retained_values", forbidden)
        monkeypatch.setattr(service._libraries, "retained", forbidden)
        all_originals = {}
        original_records = {}
        for mode in ("pdf", "print"):
            command = GenerateBook(
                command_id=uuid4(),
                generation_id=basis.generation_id,
                policy_revision=basis.policy_revision,
                business_date=date.fromisoformat(planning_as_of_date()),
                preparation_id=admitted.job_id,
                preparation_result_sha256=digest,
                accepted_warning_ids=tuple(view["warning_ids"]),
                delivery_mode=mode,
            )
            generated = service.admit(OPERATOR, command)
            assert service.step()
            completed = service.read(OPERATOR, generated.job_id, document_kind="book")
            assert completed.state == "completed", completed
            assert service.admit(OPERATOR, command) == completed
            result = service.result(OPERATOR, generated.job_id)
            pages = []
            for row in result["originals"]:
                query = ReportContentQuery(
                    job_id=generated.job_id.hex,
                    artifact_id=row["artifact"]["artifact_id"],
                    sha256=row["artifact"]["sha256"],
                    offset=0,
                )
                with pytest.raises(KeyError):
                    service.book_content(ADMIN, query)
                content = service.book_content(OPERATOR, query)
                assert content["next_offset"] is None
                data = base64.b64decode(content["data_base64"], validate=True)
                assert sha256(data).hexdigest() == row["artifact"]["sha256"]
                pages.extend(page.extract_text() for page in PdfReader(BytesIO(data)).pages)
            all_originals[mode] = (pages, result["originals"])
            original_records[mode] = (command, generated.job_id, result)

        pdf_pages, [merged] = all_originals["pdf"]
        print_pages, groups = all_originals["print"]
        assert pdf_pages == print_pages
        assert [name for group in groups for name in group["section_names"]] == merged["section_names"]
        assert groups[0]["section_names"][0] == "cover" and not groups[0]["staple"]
        assert groups[-1]["section_names"] == ["production_orders_report"] and groups[-1]["staple"]
        assert any(group["section_names"] == ["wo_COMP", "drawing_COMP"] and group["staple"] for group in groups)
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 3
        for receipt in execution.workspace.glob("*/*/process.json"):
            process = json.loads(receipt.read_bytes())
            assert process["job_empty"] and process["exit_code"] == 0 and not process["forced_stop"]

    # Reopen the durable coordinator with a new service boot. Exact command
    # replay returns the previous receipt and must never run the renderer again.
    reopened_execution = DocumentExecution(HOST, Path(sys.executable), execution.workspace, source_entry=ENTRY)
    reopened = ReportService(
        reports[5],
        source_instance=UUID(INSTANCE),
        generations=reports[3],
        execution=reopened_execution,
        boot_id=uuid4(),
        libraries=publications,
    )
    try:
        with reopened.worker():
            command, job_id, stored = original_records["print"]
            assert reopened.admit(OPERATOR, command).job_id == job_id
            assert not reopened.step()
            assert reopened.result(OPERATOR, job_id) == stored
            attempt, _ = reopened._jobs.generated(OPERATOR, job_id, document_kind="book")
            assert reopened_execution.cleanup_verified(attempt)
            record = stored["originals"][0]
            artifact = record["artifact"]
            query = ReportContentQuery(
                job_id=job_id.hex, artifact_id=artifact["artifact_id"], sha256=artifact["sha256"]
            )
            assert reopened.book_content(OPERATOR, query)["next_offset"] is None
            path = reopened_execution.directory(attempt) / record["relative_path"]
            path.write_bytes(b"damaged test original")
            with pytest.raises(ReportOriginalUnavailable):
                reopened.book_content(OPERATOR, query)
            assert reopened.result(OPERATOR, job_id) == stored
    finally:
        reopened.close()

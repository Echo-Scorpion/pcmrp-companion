"""Authenticated component browsing before and after the Book's original files are sealed."""

import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import date
from threading import Event
from time import perf_counter
from unittest.mock import Mock
from uuid import UUID, uuid4

import pytest

from book_builder.service import report_service
from book_builder.service.api_contract import DocumentNotFound, ServiceContext
from book_builder.service.book_api import execute_book
from book_builder.service.book_components import BookComponentPage, BookComponentQuery, component_page
from book_builder.service.book_documents import prepare_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.book_results import managed_book_preparation
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy import PolicyService
from book_builder.service.report_jobs import ReportCapacity, ReportConflict
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import PrepareBook
from book_builder.service.store import Forbidden
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_inventory_http import request
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR
from tests.test_source_generation import INSTANCE, prepare, source_files, write_table


def test_browse_running_claim_without_print_authority_then_match_saved_pages(
    reports,  # noqa: F811
    tmp_path,
    record_property,
    monkeypatch,
):
    _, sources, previous, generations, owner, database = reports
    files = tmp_path / "source"
    source_files(files)
    write_table(
        files,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(8,2); ONORDER N(8,2); AREA2QTY N(8,2); "
        "PORATIO N(10,4); UNIT C(6); POUNIT C(6)",
        [
            {"PARTNO": "UTLN-TEST", "PART_ASSY": "A"},
            {"PARTNO": "COMP", "PART_ASSY": "A", "UNIT": "EA", "POUNIT": "EA", "PORATIO": 1},
            *({"PARTNO": f"BOLT-{number}", "PART_ASSY": "P"} for number in range(125)),
        ],
    )
    write_table(
        files,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(8,2)",
        [
            {"BOMNO": "UTLN-TEST", "PARTNO": "COMP", "ITEMNO": "001", "QTY": 20},
            *({"BOMNO": "COMP", "PARTNO": f"BOLT-{number}", "ITEMNO": str(number), "QTY": 2} for number in range(125)),
        ],
    )
    source = prepare(generations / uuid4().hex, {p.name: p.read_bytes() for p in files.iterdir()}, capture=uuid4().hex)
    sources.publish(source, expected_generation=previous.generation_id)
    policy = PolicyService(database, source_instance=UUID(INSTANCE)).retained_values(1)
    entered, release = Event(), Event()
    execution = Mock(spec=DocumentExecution)
    execution.cleanup_verified.return_value = True
    query = BookPreparationQuery(
        generation_id=source.generation_id,
        policy_revision=1,
        business_date=date.fromisoformat(planning_as_of_date()),
        sales_order=("SO1",),
        library=None,
        sections=BookSections(checklist=False),
    )
    directory = tmp_path / "native-capture"
    directory.mkdir()

    def finish(attempt, generation, values, *, book_plan, **_):
        entered.set()
        assert release.wait(15)
        prepared = prepare_book(
            query,
            generation,
            values,
            None,
            preparation_id=attempt.job_id,
            policy_revision=1,
            directory=directory,
            templates=None,
            book_plan=book_plan,
        )
        return managed_book_preparation(prepared, query, directory)

    execution.execute.side_effect = finish

    def plan(admitted):
        with LocalInventoryViews().open(source, policy, admitted.business_date) as view:
            return view.read("book_plan", admitted.model_dump(mode="json"))["result"]

    planner = Mock(wraps=plan)
    with (
        database.pooled() as pooled,
        ReportService(
            pooled,
            source_instance=UUID(INSTANCE),
            generations=generations,
            execution=execution,
            boot_id=uuid4(),
            book_planner=planner,
        ).worker() as service,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        command = PrepareBook(command_id=uuid4(), **query.model_dump())
        stale = command.model_copy(update={"command_id": uuid4(), "generation_id": previous.generation_id})
        with pytest.raises(ReportConflict, match="stale_basis"):
            service.admit(OPERATOR, stale)
        planner.assert_not_called()
        started = perf_counter()
        job = service.admit(OPERATOR, command)
        assert service.admit(OPERATOR, command).job_id == job.job_id
        planner.assert_not_called()

        def status(actor=OPERATOR, **fields):
            ctx = ServiceContext(instance_id=str(database.instance_id), actor_sid=actor.sid)
            selected = json.dumps({"job_id": job.job_id.hex, "components": {}} | fields).encode()
            code, result = execute_book(service, actor, ctx, request("/books/job-status", selected))
            assert code == 200
            return result

        assert service.planned_book_components(OPERATOR, job.job_id, BookComponentQuery()) is None
        running = pool.submit(service.step)
        try:
            assert entered.wait(10)
            planner.assert_called_once_with(query)
            working = status(wait_for="components", wait_ms=750)
            root_page = BookComponentPage.model_validate_json(json.dumps(working["planned_components"]))
            record_property("admit_to_verified_root_ms", round((perf_counter() - started) * 1000, 1))
            assert working["state"] == "running" and working["reviewed"] is working["delivery"] is None
            assert "planned_components" not in status()
            assert "resource" not in working["planned_components"]
            with pytest.raises(DocumentNotFound):
                status(ADMIN, wait_for="components")
            attempt = service._jobs.outstanding()
            assert not service._jobs.owns_running_book(OPERATOR, replace(attempt, boot_id=uuid4()))
            with service._book_browsers, service._book_browsers, pytest.raises(ReportCapacity):
                service.planned_book_components(OPERATOR, job.job_id, BookComponentQuery())
            assert service.planned_book_components(ADMIN, job.job_id, BookComponentQuery()) is None
            assert service.planned_book_components(OPERATOR, uuid4(), BookComponentQuery()) is None
            with monkeypatch.context() as patch:

                def remove_grant(capture, selected):
                    page = component_page(capture, selected)
                    owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
                    return page

                patch.setattr(report_service, "component_page", remove_grant)
                with pytest.raises(Forbidden):
                    service.planned_book_components(OPERATOR, job.job_id, BookComponentQuery())
            owner.execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (OPERATOR.sid,))
            with pytest.raises(KeyError):
                service.book_preparation_basis(OPERATOR, job.job_id)
            with pytest.raises(KeyError):
                service.result(OPERATOR, job.job_id)
            queries = (BookComponentQuery(), BookComponentQuery(path=(0,)), BookComponentQuery(path=(0,), offset=100))
            previews = [root_page] + [
                service.planned_book_components(OPERATOR, job.job_id, selected) for selected in queries[1:]
            ]
            assert [len(page.rows) for page in previews] == [1, 100, 25]
            assert not any(directory.iterdir())
        finally:
            release.set()
        assert running.result(timeout=10)
        assert service.read(OPERATOR, job.job_id).state == "completed"
        replay = service.admit(OPERATOR, command)
        assert replay.job_id == job.job_id and replay.state == "completed"
        planner.assert_called_once_with(query)
        final = status(wait_for="completion")
        assert "planned_components" not in final and final["reviewed"]["components"] == working["planned_components"]
        assert service.planned_book_components(OPERATOR, job.job_id, BookComponentQuery()) is None
        for selected, preview in zip(queries, previews, strict=True):
            saved = status(components=selected.model_dump(mode="json"))
            assert preview == BookComponentPage.model_validate_json(json.dumps(saved["reviewed"]["components"]))

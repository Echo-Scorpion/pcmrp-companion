"""Authenticated review of the same retained preparation after a new source publication."""

import json
from datetime import date
from uuid import UUID, uuid4

from book_builder.service.api import InventoryOperations
from book_builder.service.bom_workspace_values import WorkspaceReadResponse
from book_builder.service.book_documents import prepare_book
from book_builder.service.book_queries import BookPreparationQuery, BookSections
from book_builder.service.book_results import managed_book_preparation
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.report_work import PrepareBook
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_engineering_bom import source
from pilot_tests.test_inventory_admission import signing_key as signing_key
from pilot_tests.test_inventory_api import call
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline
from tests.test_source_generation import INSTANCE


def test_production_book_remains_owned_immutable_and_compares_by_recorded_revision(reports, signing_key, tmp_path):
    jobs, publications, current, root, _, database = reports

    def publish(prior, revision, text):
        generation = source(
            root,
            quantity=1,
            revision=revision,
            assemblies=("UTLN-TEST",),
            stock_units={"SUB": "EA"},
            native_rows=[dict(BOMNO="UTLN-TEST", PARTNO="SUB", ITEMNO=10, QTY=1, REFDESMEMO=text)],
        )
        publications.publish(generation, expected_generation=prior.generation_id)
        return generation

    generation = publish(current, "B", "Check left edge")
    query = BookPreparationQuery(
        generation_id=generation.generation_id,
        policy_revision=1,
        business_date=date.fromisoformat(planning_as_of_date()),
        library=None,
        sales_order=("SO1",),
        sections=BookSections(checklist=False, production_orders_report=False),
    )
    job = jobs.admit(ADMIN, PrepareBook(command_id=uuid4(), **query.model_dump()))
    attempt = jobs.claim(boot_id=uuid4())
    folder = tmp_path / "owned-bom-book"
    folder.mkdir()
    prepared = prepare_book(
        query,
        generation,
        baseline(),
        None,
        preparation_id=job.job_id,
        policy_revision=1,
        directory=folder,
        templates=None,
    )
    payload = json.dumps(managed_book_preparation(prepared, query, folder)).encode()
    jobs.finish(attempt, result=payload, cleanup_verified=True)
    before = jobs.result(ADMIN, job.job_id)
    publish(generation, "C", "Verify left-hole spacing")
    service = InventoryOperations(
        signing_key.public_key(),
        database,
        generations=root,
        source_instance=UUID(INSTANCE),
        views=LocalInventoryViews(),
    )
    try:
        status, body = call(service, signing_key, "/engineering/bom/open", dict(parent_part_number="UTLN-TEST"))
        assert status == 200, body
        request = dict(
            query=dict(
                action="production_review",
                parent_part_number="UTLN-TEST",
                revision=0,
                source_revision="C",
                source_fingerprint=body["bom"]["source_fingerprint"],
                effective_date="2026-10-14",
                preparation_id=job.job_id.hex,
            )
        )

        def evidence(actor):
            status, value = call(service, signing_key, "/engineering/bom/workspace", request, sid=actor.sid)
            assert status == 200, value
            return WorkspaceReadResponse.model_validate_json(json.dumps(value)).result

        [match] = evidence(ADMIN).rows
        assert match.captured_revision == "B" and match.stage == "prepared"
        assert match.changes[0].before.reference == "Check left edge"
        assert match.changes[0].after.reference == "Verify left-hole spacing"
        assert not evidence(OPERATOR).rows
        assert jobs.result(ADMIN, job.job_id) == before
    finally:
        service.close()

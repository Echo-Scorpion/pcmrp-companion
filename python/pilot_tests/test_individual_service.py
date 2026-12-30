"""Shared durable document queue owns Individual preparation and library binding."""

import asyncio
import base64
import json
import os
import sys
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from book_builder.service import runtime
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.library_publication import LibraryPublications
from book_builder.service.policy import PolicyService
from book_builder.service.report_jobs import ReportCapacity, ReportConflict
from book_builder.service.report_service import ReportService
from book_builder.service.report_work import (
    QUEUE_CAPACITY,
    CalculateIndividualBom,
    GenerateIndividual,
    GenerateReport,
    PrepareIndividual,
)
from book_builder.service.store import Actor, Forbidden
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_frozen_document_worker import frozen_worker  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_report_preparations import reports  # noqa: F401
from pilot_tests.test_report_service import request as report_request
from pilot_tests.test_runtime_documents import command as runtime_report_command
from pilot_tests.test_runtime_documents import document_runtime  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, change
from pilot_tests.test_service_runtime import ready, runtime_config, stop  # noqa: F401
from pilot_tests.test_source_publication import generation as source_generation
from tests import test_service_library_worker as library_fixtures
from tests.test_service_library_publication import next_candidate
from tests.test_source_generation import INSTANCE


@pytest.fixture
def library(reports, tmp_path, monkeypatch):  # noqa: F811
    return published_library(reports[5], tmp_path, monkeypatch)


def published_library(database, tmp_path, monkeypatch):
    attempt = library_fixtures.attempt.__wrapped__(tmp_path, monkeypatch)
    directory, _digest, calls, reader = attempt
    value = json.loads((directory / "request.json").read_bytes())
    value["instance_id"] = str(database.instance_id)
    raw = json.dumps(value).encode()
    (directory / "request.json").write_bytes(raw)
    capture = reader.capture

    def named_drawings(self):
        content = json.loads(capture(self))
        content["pages"][0]["response"]["value"][-1]["name"] = "COMP.pdf"
        return json.dumps(content).encode()

    monkeypatch.setattr(reader, "capture", named_drawings)
    completed = library_fixtures.completed_attempt.__wrapped__((directory, sha256(raw).hexdigest(), calls, reader))
    root = tmp_path / "published-library"
    root.mkdir()
    (root / "generations").mkdir()
    (root / "publications").mkdir()
    publications = LibraryPublications(root, instance_id=database.instance_id, resource=completed[3])
    generation = publications.publish(directory, completed[1], publication_id=uuid4(), expected_generation=None)
    return publications, generation, completed


def command(context, generation, **changes):
    return PrepareIndividual.model_validate_json(
        json.dumps(
            {
                "document_kind": "individual",
                "command_id": str(uuid4()),
                "generation_id": context[2].generation_id,
                "policy_revision": 1,
                "business_date": planning_as_of_date(),
                "library": {"resource_id": generation.resource.resource_id, "generation_id": generation.generation_id},
                "items": [{"part_number": "COMP", "qty": 3}],
                **changes,
            }
        )
    )


@contextmanager
def coordinator(context, tmp_path, publications, *, executable=None):
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built Windows document host required")
    workspace = tmp_path / "work"
    workspace.mkdir()
    execution = DocumentExecution(
        HOST, executable or Path(sys.executable), workspace, source_entry=ENTRY if executable is None else None
    )
    service = ReportService(
        context[5],
        source_instance=UUID(INSTANCE),
        generations=context[3],
        execution=execution,
        boot_id=uuid4(),
        libraries=publications,
    )
    try:
        yield service, execution
    finally:
        service.close()


def test_individual_queue_retains_published_drawings_manual_quantity_and_response_replay(reports, library, tmp_path):  # noqa: F811
    publications, generation, _completed = library
    selected = command(reports, generation)
    with coordinator(reports, tmp_path, publications) as (service, execution):
        admitted = service.admit(OPERATOR, selected)
        assert service.admit(OPERATOR, selected) == admitted
        with service.worker():
            assert service.step() and not service.step()
            completed = service.read(OPERATOR, admitted.job_id)
            assert completed.state == "completed"
            result = service.result(OPERATOR, admitted.job_id)
            capture = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
            assert capture["packets"][0]["qty"] == capture["packets"][0]["root"]["qty_required"] == 3
            assert capture["packets"][0]["root"]["on_hand"] == -2
            drawing = capture["drawing_resources"]["files"][0]
            assert Path(drawing["path"]).read_bytes() == generation.read_pdf("one")
            assert service.reviewed(OPERATOR, admitted.job_id) == result["view"]
            assert service.admit(OPERATOR, selected) == completed
            assert len(list(execution.workspace.glob("*/*/process.json"))) == 1
            assert reports[4].execute("SELECT count(*) FROM companion_service.report_job_history").fetchone() == (3,)


def test_retained_individual_generation_shares_queue_and_replays_without_fresh_inputs(
    reports,  # noqa: F811
    library,
    tmp_path,
    monkeypatch,
):
    publications, generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, execution), service.worker():
        selected = command(reports, generation)
        prepared = service.admit(OPERATOR, selected)
        assert service.step()
        basis, digest, items = service.individual_preparation_basis(OPERATOR, prepared.job_id)
        generate = GenerateIndividual(
            command_id=uuid4(),
            generation_id=basis.generation_id,
            policy_revision=basis.policy_revision,
            business_date=basis.business_date,
            preparation_id=prepared.job_id,
            preparation_result_sha256=digest,
            items=items,
            accepted_warning_ids=tuple(service.reviewed(OPERATOR, prepared.job_id)["warning_ids"]),
        )

        def forbidden(*_args, **_kwargs):
            pytest.fail("Individual generation attempted to acquire fresh inputs")

        with monkeypatch.context() as guard:
            guard.setattr(service._sources, "retained", forbidden)
            guard.setattr(service._policies, "retained_values", forbidden)
            guard.setattr(service._libraries, "retained", forbidden)
            admitted = service.admit(OPERATOR, generate)
            assert service.step() and service.read(OPERATOR, admitted.job_id).state == "completed"
            assert service.admit(OPERATOR, generate).state == "completed"
        result = service.result(OPERATOR, admitted.job_id)
        assert [(row["part_number"], row["qty"]) for row in result["packets"]] == [("COMP", 3)]
        assert result["artifact"]["page_count"] == sum(row["artifact"]["page_count"] for row in result["packets"])
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 2
        attempt, original = service._jobs.generated(OPERATOR, admitted.job_id)
        assert (
            service._jobs.finish(
                attempt, result=json.dumps(original, separators=(",", ":")).encode(), cleanup_verified=True
            ).state
            == "completed"
        )
        altered = json.loads(json.dumps(original))
        altered["source"]["offline"] = not altered["source"]["offline"]
        with pytest.raises(ReportConflict, match="invalid_result"):
            service._jobs.finish(attempt, result=json.dumps(altered).encode(), cleanup_verified=True)
        assert service.result(OPERATOR, admitted.job_id) == original


@pytest.mark.parametrize("change", ["quantity", "kind", "person", "digest"])
def test_individual_generation_rejects_changed_retained_authority_before_admission(
    reports,  # noqa: F811
    library,
    tmp_path,
    change,
):
    publications, generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, execution), service.worker():
        selected = report_request(reports) if change == "kind" else command(reports, generation)
        prepared = service.admit(OPERATOR, selected)
        assert service.step()
        if change == "kind":
            with pytest.raises(KeyError):
                service.individual_preparation_basis(OPERATOR, prepared.job_id)
        result = service.result(OPERATOR, prepared.job_id)
        items = command(reports, generation).items
        if change == "quantity":
            items = (items[0].model_copy(update={"qty": 99}),)
        generate = GenerateIndividual(
            command_id=uuid4(),
            generation_id=selected.generation_id,
            policy_revision=1,
            business_date=selected.business_date,
            preparation_id=prepared.job_id,
            preparation_result_sha256="f" * 64
            if change == "digest"
            else sha256(json.dumps(result, separators=(",", ":"), allow_nan=False).encode()).hexdigest(),
            items=items,
            accepted_warning_ids=tuple(result["view"]["warning_ids"]),
        )
        actor = ADMIN if change == "person" else OPERATOR
        with pytest.raises(ReportConflict, match="preparation_unavailable"):
            service.admit(actor, generate)
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (1,)
        later = service.admit(OPERATOR, report_request(reports))
        assert service.step() and service.read(OPERATOR, later.job_id).state == "completed"
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 2


def test_report_and_individual_share_exactly_eight_slots_and_one_claim(reports, library, tmp_path):  # noqa: F811
    publications, generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, _execution):
        for index in range(QUEUE_CAPACITY):
            selection = command(reports, generation) if index % 3 else report_request(reports)
            if index % 3 == 2:
                selection = CalculateIndividualBom(
                    command_id=uuid4(),
                    generation_id=selection.generation_id,
                    policy_revision=1,
                    business_date=selection.business_date,
                    part_number="UTLN-TEST",
                )
            service.admit(OPERATOR, selection)
        with pytest.raises(ReportCapacity):
            service.admit(OPERATOR, command(reports, generation))
        first = reports[0].claim(boot_id=uuid4())
        assert first is not None and reports[0].claim(boot_id=uuid4()) is None


def test_manual_bom_uses_shared_native_queue_and_stays_isolated_from_report_status(reports, tmp_path):  # noqa: F811
    selected = report_request(reports)
    command = CalculateIndividualBom(
        command_id=uuid4(),
        generation_id=selected.generation_id,
        policy_revision=1,
        business_date=selected.business_date,
        part_number="UTLN-TEST",
    )
    with coordinator(reports, tmp_path, None) as (service, execution), service.worker():
        admitted = service.admit(OPERATOR, command)
        with pytest.raises(KeyError):
            service.read(OPERATOR, admitted.job_id, document_kind="report")
        assert service.step()
        completed = service.read(OPERATOR, admitted.job_id, document_kind="individual")
        assert completed.state == "completed" and completed.operation == "table"
        result = service.result(OPERATOR, admitted.job_id)
        assert result["bom_id"] == admitted.job_id.hex
        assert result["root"]["children"][0]["qty_required"] == 10
        assert service.admit(OPERATOR, command) == completed
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 1


def test_changed_individual_replay_and_unregistered_actor_create_no_extra_work(reports, library, tmp_path):  # noqa: F811
    publications, generation, _completed = library
    selected = command(reports, generation)
    with coordinator(reports, tmp_path, publications) as (service, _execution):
        admitted = service.admit(OPERATOR, selected)
        changed = selected.model_copy(update={"items": (selected.items[0].model_copy(update={"qty": 4}),)})
        with pytest.raises(ReportConflict, match="changed_command"):
            service.admit(OPERATOR, changed)
        with pytest.raises(Forbidden):
            service.admit(Actor("S-1-5-21-1-2-3-9999", uuid4()), selected)
        assert service.read(OPERATOR, admitted.job_id).state == "queued"
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (1,)


def test_other_library_resource_fails_without_native_launch(reports, library, tmp_path):  # noqa: F811
    publications, generation, _completed = library
    selected = command(
        reports, generation, library={"resource_id": str(uuid4()), "generation_id": generation.generation_id}
    )
    with coordinator(reports, tmp_path, publications) as (service, execution):
        admitted = service.admit(OPERATOR, selected)
        with service.worker():
            assert service.step()
        assert service.read(OPERATOR, admitted.job_id).state == "failed"
        assert not list(execution.workspace.iterdir())


def test_coordinator_cannot_borrow_another_service_library(reports, library, tmp_path):  # noqa: F811
    publications, _generation, _completed = library
    other = LibraryPublications(publications.root, instance_id=uuid4(), resource=publications.resource)
    workspace = tmp_path / "other-work"
    workspace.mkdir()
    execution = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=ENTRY)
    try:
        with pytest.raises(ValueError, match="Library.*instance"):
            ReportService(
                reports[5],
                source_instance=UUID(INSTANCE),
                generations=reports[3],
                execution=execution,
                boot_id=uuid4(),
                libraries=other,
            )
    finally:
        execution.close()


def test_queued_individual_keeps_all_three_admitted_generations_after_refresh(reports, library, tmp_path, monkeypatch):  # noqa: F811
    publications, generation, completed = library
    selected = command(reports, generation)
    with coordinator(reports, tmp_path, publications) as (service, _execution):
        queued = service.admit(OPERATOR, selected)
        replacement = source_generation(reports[3], stock=40)
        reports[1].publish(replacement, expected_generation=selected.generation_id)
        PolicyService(reports[5], source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
        next_candidate(completed)
        newer = publications.publish(
            completed[0], completed[1], publication_id=uuid4(), expected_generation=generation.generation_id
        )
        assert newer.generation_id != generation.generation_id

        def forbidden():
            pytest.fail("Queued preparation attempted to select the current library")

        monkeypatch.setattr(publications, "current", forbidden)
        with service.worker():
            assert service.step()
            result = service.result(OPERATOR, queued.job_id)
            assert result["basis"] == selected.model_dump(mode="json", exclude={"items", "command_id", "document_kind"})
            captured = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
            assert captured["packets"][0]["root"]["on_hand"] == -2
            assert service.admit(OPERATOR, selected).state == "completed"


def test_runtime_executes_individual_with_inventory_pool_occupied(document_runtime, tmp_path, monkeypatch):  # noqa: F811
    config, _views, owners, inventories = document_runtime
    publications, generation, _completed = published_library(config.database, tmp_path, monkeypatch)
    config = replace(config, library_publications=publications)
    baseline = runtime_report_command(config)
    selection = PrepareIndividual.model_validate_json(
        json.dumps(
            {
                "document_kind": "individual",
                "command_id": str(uuid4()),
                "generation_id": baseline.generation_id,
                "policy_revision": baseline.policy_revision,
                "business_date": baseline.business_date.isoformat(),
                "library": {"resource_id": generation.resource.resource_id, "generation_id": generation.generation_id},
                "items": [{"part_number": "COMP", "qty": 3}],
            }
        )
    )

    async def exercise():
        task = asyncio.create_task(runtime.serve(config))
        try:
            await ready(config, task)
            service = owners[0].service
            with ExitStack() as leases:
                for _index in range(4):
                    leases.enter_context(inventories[0].connect())
                admitted = service.admit(ADMIN, selection)
                async with asyncio.timeout(12):
                    while service.read(ADMIN, admitted.job_id).state != "completed":
                        await asyncio.sleep(0.02)
                result = service.result(ADMIN, admitted.job_id)
                captured = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
                drawing = captured["drawing_resources"]["files"][0]
                assert Path(drawing["path"]).read_bytes() == generation.read_pdf("one")
                assert captured["packets"][0]["qty"] == 3
        finally:
            await stop(config, task)

    asyncio.run(exercise())
    assert owners[0]._done.is_set()
    receipts = list(config.reports.workspace.glob("*/*/process.json"))
    assert len(receipts) == 1 and json.loads(receipts[0].read_bytes())["job_empty"] is True


def test_enrolled_individual_uses_verified_frozen_child(frozen_worker, reports, library, tmp_path):  # noqa: F811
    publications, generation, _completed = library
    with (
        coordinator(reports, tmp_path, publications, executable=frozen_worker) as (service, execution),
        service.worker(),
    ):
        selected = command(reports, generation)
        job = service.admit(OPERATOR, selected)
        assert service.step() and not service.step()
        result = service.result(OPERATOR, job.job_id)
        captured = json.loads(base64.b64decode(result["resource"]["data_base64"], validate=True))
        drawing = captured["drawing_resources"]["files"][0]
        assert Path(drawing["path"]).read_bytes() == generation.read_pdf("one")
        assert captured["packets"][0]["qty"] == 3
        receipt = json.loads(next(execution.workspace.glob("*/*/process.json")).read_bytes())
        assert receipt["job_empty"] and receipt["exit_code"] == 0 and not receipt["forced_stop"]


def test_enrolled_individual_generation_uses_verified_frozen_child(
    frozen_worker,  # noqa: F811
    reports,  # noqa: F811
    library,
    tmp_path,
):
    publications, generation, _completed = library
    with (
        coordinator(reports, tmp_path, publications, executable=frozen_worker) as (service, execution),
        service.worker(),
    ):
        prepared = service.admit(OPERATOR, command(reports, generation))
        assert service.step()
        basis, digest, items = service.individual_preparation_basis(OPERATOR, prepared.job_id)
        selected = GenerateIndividual(
            command_id=uuid4(),
            generation_id=basis.generation_id,
            policy_revision=basis.policy_revision,
            business_date=basis.business_date,
            preparation_id=basis.job_id,
            preparation_result_sha256=digest,
            items=items,
            accepted_warning_ids=tuple(service.reviewed(OPERATOR, basis.job_id)["warning_ids"]),
        )
        generated = service.admit(OPERATOR, selected)
        assert service.step() and service.read(OPERATOR, generated.job_id).state == "completed"
        result = service.result(OPERATOR, generated.job_id)
        assert [(row["part_number"], row["qty"]) for row in result["packets"]] == [("COMP", 3)]
        assert service.admit(OPERATOR, selected).state == "completed"
        receipts = list(execution.workspace.glob("*/*/process.json"))
        assert len(receipts) == 2
        for path in receipts:
            receipt = json.loads(path.read_bytes())
            assert receipt["job_empty"] and receipt["exit_code"] == 0 and not receipt["forced_stop"]


@pytest.mark.parametrize("route", ["basis", "admission"])
def test_individual_preparation_cannot_enter_report_generation_or_wedge_capacity(reports, library, tmp_path, route):  # noqa: F811
    publications, generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, execution), service.worker():
        selected = command(reports, generation)
        prepared = service.admit(OPERATOR, selected)
        assert service.step()
        result = service.result(OPERATOR, prepared.job_id)
        digest = (
            reports[4]
            .execute("SELECT result_sha256 FROM companion_service.report_jobs WHERE job_id=%s", (prepared.job_id,))
            .fetchone()[0]
        )
        if route == "basis":
            with pytest.raises(KeyError):
                service.preparation_basis(OPERATOR, prepared.job_id)
        else:
            wrong = GenerateReport(
                command_id=uuid4(),
                generation_id=selected.generation_id,
                policy_revision=1,
                business_date=selected.business_date,
                preparation_id=prepared.job_id,
                preparation_result_sha256=bytes(digest).hex(),
                accepted_warning_ids=tuple(result["view"]["warning_ids"]),
            )
            with pytest.raises(ReportConflict, match="preparation_unavailable"):
                service.admit(OPERATOR, wrong)
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_jobs").fetchone() == (1,)
        valid = service.admit(OPERATOR, report_request(reports))
        assert service.step() and service.read(OPERATOR, valid.job_id).state == "completed"
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 2


def test_historical_cross_kind_generation_is_failed_before_native_execution(reports, library, tmp_path):  # noqa: F811
    """Simulate a queued command admitted by the earlier kind-blind boundary."""
    publications, generation, _completed = library
    with coordinator(reports, tmp_path, publications) as (service, execution), service.worker():
        selected = command(reports, generation)
        prepared = service.admit(OPERATOR, selected)
        assert service.step()
        result = service.result(OPERATOR, prepared.job_id)
        digest = (
            reports[4]
            .execute("SELECT result_sha256 FROM companion_service.report_jobs WHERE job_id=%s", (prepared.job_id,))
            .fetchone()[0]
        )
        wrong = GenerateReport(
            command_id=uuid4(),
            generation_id=selected.generation_id,
            policy_revision=1,
            business_date=selected.business_date,
            preparation_id=prepared.job_id,
            preparation_result_sha256=bytes(digest).hex(),
            accepted_warning_ids=tuple(result["view"]["warning_ids"]),
        )
        payload = wrong.model_dump_json().encode()
        identity = uuid4()
        reports[4].execute(
            "INSERT INTO companion_service.report_jobs "
            "(job_id,operation,actor_sid,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
            "request,request_sha256,state,state_revision) VALUES (%s,'generate',%s,%s,%s,%s,%s,%s,%s,%s,'queued',1)",
            (
                identity,
                OPERATOR.sid,
                wrong.command_id,
                wrong.generation_id,
                wrong.policy_revision,
                wrong.business_date,
                wrong.preparation_id,
                payload,
                sha256(payload).digest(),
            ),
        )
        reports[4].execute(
            "INSERT INTO companion_service.report_job_history (job_id,state_revision,state) VALUES (%s,1,'queued')",
            (identity,),
        )
        assert service.step()
        rejected = service.read(OPERATOR, identity)
        assert rejected.state == "failed" and rejected.error == "generation_failed"
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 1
        valid = service.admit(OPERATOR, report_request(reports))
        assert service.step() and service.read(OPERATOR, valid.job_id).state == "completed"
        assert len(list(execution.workspace.glob("*/*/process.json"))) == 2

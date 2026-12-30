"""Enrolled SQL claims through actual native Report preparation and recovery."""

import base64
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from book_builder.service.document_execution import DocumentExecution
from book_builder.service.inventory_view import LocalInventoryViews
from book_builder.service.policy import PolicyService
from book_builder.service.report_service import ReportCoordinatorBusy, ReportService
from book_builder.service.report_work import PrepareReport
from book_builder.service.store import StoreConflict
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_document_worker_lifetime import ENTRY, HOST
from pilot_tests.test_report_preparations import reports as reports
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, baseline, change
from pilot_tests.test_source_publication import generation
from tests.test_source_generation import INSTANCE


@contextmanager
def coordinator(context, tmp_path, *, workspace=None, source_entry=ENTRY):
    if os.name != "nt" or not HOST.is_file():
        pytest.skip("Built native document host required")
    root = context[3]
    workspace = workspace or tmp_path / uuid4().hex
    workspace.mkdir(exist_ok=True)
    execution = DocumentExecution(HOST, Path(sys.executable), workspace, source_entry=source_entry)
    service = ReportService(
        context[5],
        source_instance=UUID(INSTANCE),
        generations=root,
        execution=execution,
        boot_id=uuid4(),
    )
    try:
        yield service, execution
    finally:
        service.close()


def request(context):
    day = date.fromisoformat(planning_as_of_date())
    with LocalInventoryViews().open(context[2], baseline(), day) as view:
        inputs = view.read(
            "report_inputs",
            {
                "aerials": [],
                "sales_order": ["SO1"],
                "unit_types": [],
                "include_sub_assemblies": False,
            },
        )["result"]
    return PrepareReport(
        command_id=uuid4(),
        generation_id=context[2].generation_id,
        policy_revision=1,
        business_date=day,
        table_id=inputs["table_id"],
        sales_order=("SO1",),
        visible_parts=("COMP",),
    )


def stored(owner):
    row = owner.execute("SELECT result FROM companion_service.report_jobs").fetchone()
    return json.loads(bytes(row[0]))


def test_enrolled_admission_claim_and_native_completion_publish_once(reports, tmp_path):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, execution):
        command = request(reports)
        job = service.admit(OPERATOR, command)
        with service.worker():
            assert service.step()
            assert not service.step()
        completed = service.read(OPERATOR, job.job_id)
        assert completed.state == "completed" and completed.state_revision == 3
        view = service.reviewed(OPERATOR, job.job_id)
        assert view["preparation_id"] == job.job_id.hex and "resource" not in view
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_job_history").fetchone() == (3,)
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1
        prepared = stored(reports[4])
        assert "path" not in prepared["resource"]
        captured = json.loads(base64.b64decode(prepared["resource"]["data_base64"], validate=True))
        assert captured["items"][0]["net_needed"] == 7


def test_queued_command_uses_retained_source_and_policy_after_publication(reports, tmp_path):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, _):
        command = request(reports)
        job = service.admit(OPERATOR, command)
        next_source = generation(reports[3], stock=4)
        reports[1].publish(next_source, expected_generation=reports[2].generation_id)
        PolicyService(reports[5], source_instance=UUID(INSTANCE)).change_type_default(ADMIN, change())
        with service.worker():
            assert service.step()
        assert service.read(OPERATOR, job.job_id).generation_id == reports[2].generation_id
        captured = json.loads(base64.b64decode(stored(reports[4])["resource"]["data_base64"], validate=True))
        assert captured["items"][0]["net_needed"] == 7
        assert reports[4].execute("SELECT policy_revision FROM companion_service.report_jobs").fetchone() == (1,)


def test_only_one_coordinator_session_may_recover_or_claim(reports, tmp_path):  # noqa: F811
    with coordinator(reports, tmp_path) as (first, _), coordinator(reports, tmp_path) as (second, _):
        with first.worker():
            with pytest.raises(ReportCoordinatorBusy), second.worker():
                pytest.fail("Second coordinator acquired the same enrolled instance")
            assert not first.step()
        with second.worker():
            assert not second.step()


def test_idle_and_disabled_report_queues_never_attempt_a_write(reports, tmp_path, monkeypatch):  # noqa: F811
    jobs, _, _, _, owner, _ = reports
    with coordinator(reports, tmp_path) as (service, execution), service.worker():
        with monkeypatch.context() as idle:
            idle.setattr(service._jobs, "claim", lambda **_: pytest.fail("Idle coordinator attempted a write"))
            assert not service.step()
            job = jobs.admit(OPERATOR, request(reports))
            owner.execute("UPDATE companion_service.principals SET enabled=false WHERE sid=%s", (OPERATOR.sid,))
            assert not service.step()
            assert not list(execution.workspace.glob("*/*/launch.json"))
        owner.execute("UPDATE companion_service.principals SET enabled=true WHERE sid=%s", (OPERATOR.sid,))
        # An external admission sent no in-process wake signal.
        assert service.step()
        assert service.read(OPERATOR, job.job_id).state == "completed"
        assert not service.step()
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1


def test_report_coordinator_yields_to_a_busy_admission_guard(reports, tmp_path):  # noqa: F811
    owner = reports[4]
    with coordinator(reports, tmp_path) as (service, execution), service.worker():
        job = service.admit(OPERATOR, request(reports))
        with owner.transaction():
            owner.execute("SELECT singleton FROM companion_service.report_execution_guard WHERE singleton FOR UPDATE")
            assert not service.step()
            assert service.read(OPERATOR, job.job_id).state == "queued"
            assert not list(execution.workspace.glob("*/*/launch.json"))
        assert service.step()
        assert service.read(OPERATOR, job.job_id).state == "completed"
        assert not service.step()
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1
        assert owner.execute("SELECT count(*) FROM companion_service.report_job_history").fetchone() == (3,)


def test_report_coordinator_still_detects_missing_guard_while_idle(reports, tmp_path):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, _), service.worker():
        reports[4].execute("DELETE FROM companion_service.report_execution_guard")
        with pytest.raises(StoreConflict, match="execution guard unavailable"):
            service.step()


def test_lost_commit_response_reconciles_without_another_native_launch(reports, tmp_path, monkeypatch):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, execution):
        job = service.admit(OPERATOR, request(reports))
        finish = service._jobs.finish
        calls = []

        def lose_once(*args, **kwargs):
            outcome = finish(*args, **kwargs)
            calls.append(True)
            if len(calls) == 1:
                raise OSError("Synthetic response loss after committed publication")
            return outcome

        monkeypatch.setattr(service._jobs, "finish", lose_once)
        with service.worker():
            assert service.step()
        assert len(calls) == 2 and service.read(OPERATOR, job.job_id).state == "completed"
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1
        assert reports[4].execute("SELECT count(*) FROM companion_service.report_job_history").fetchone() == (3,)


def test_lost_claim_acknowledgement_fails_without_launch_and_allows_queue_progress(reports, tmp_path, monkeypatch):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, execution):
        first = service.admit(OPERATOR, request(reports))
        second = service.admit(OPERATOR, request(reports))
        claim = service._jobs.claim
        lost = []

        def lose_once(**kwargs):
            attempt = claim(**kwargs)
            if not lost:
                lost.append(True)
                raise OSError("Synthetic lost committed claim acknowledgement")
            return attempt

        monkeypatch.setattr(service._jobs, "claim", lose_once)
        with service.worker():
            assert service.step()
            assert service.read(OPERATOR, first.job_id).state == "failed"
            assert not list(execution.workspace.glob("*/*/launch.json"))
            assert service.step()
        assert service.read(OPERATOR, second.job_id).state == "completed"
        assert len(list(execution.workspace.glob("*/*/launch.json"))) == 1


def test_lost_coordinator_ownership_cannot_publish_its_completed_child(reports, tmp_path, monkeypatch):  # noqa: F811
    with coordinator(reports, tmp_path) as (service, execution):
        job = service.admit(OPERATOR, request(reports))
        execute = execution.execute

        def release_after_native(*args, **kwargs):
            result = execute(*args, **kwargs)
            service._session.execute("SELECT pg_advisory_unlock(177,2)")
            return result

        with service.worker():
            with monkeypatch.context() as patch:
                patch.setattr(execution, "execute", release_after_native)
                try:
                    with pytest.raises(StoreConflict, match="original owned session"):
                        service.step()
                finally:
                    # Restore only this test's deliberately released session
                    # lock so ordinary worker teardown can verify its release.
                    service._session.execute("SELECT pg_advisory_lock(177,2)")
            assert service.read(OPERATOR, job.job_id).state == "running"
            with pytest.raises(KeyError):
                service.reviewed(OPERATOR, job.job_id)
            assert not service.step()
        assert service.read(OPERATOR, job.job_id).state == "failed"


def test_restart_reconciles_uncertain_cleanup_without_publishing_orphan_output(reports, tmp_path, monkeypatch):  # noqa: F811
    workspace = tmp_path / "retained-work"
    with coordinator(reports, tmp_path, workspace=workspace) as (first, execution):
        job = first.admit(OPERATOR, request(reports))
        with monkeypatch.context() as patch:
            patch.setattr(execution, "cleanup_verified", lambda *_: False)
            with first.worker():
                assert first.step()
                assert not first.step()
        assert first.read(OPERATOR, job.job_id).state == "uncertain"
        with pytest.raises(KeyError):
            first.reviewed(OPERATOR, job.job_id)
    with coordinator(reports, tmp_path, workspace=workspace) as (reopened, _):
        with reopened.worker():
            assert not reopened.step()
        assert reopened.read(OPERATOR, job.job_id).state == "failed"
        with pytest.raises(KeyError):
            reopened.reviewed(OPERATOR, job.job_id)
    assert len(list(workspace.glob("*/*/launch.json"))) == 1


def test_close_cancels_native_work_and_finishes_its_durable_outcome(reports, tmp_path):  # noqa: F811
    sleeper = tmp_path / "inert_document.py"
    sleeper.write_text(
        "from pathlib import Path\nimport time\nPath('inert-started').write_text('started')\ntime.sleep(60)\n",
        encoding="utf-8",
    )
    with coordinator(reports, tmp_path, source_entry=sleeper) as (service, execution):
        job = service.admit(OPERATOR, request(reports))
        with service.worker(), ThreadPoolExecutor(max_workers=1) as pool:
            running = pool.submit(service.step)
            deadline = time.monotonic() + 10
            while not list(execution.workspace.glob("*/*/inert-started")) and time.monotonic() < deadline:
                time.sleep(0.01)
            assert list(execution.workspace.glob("*/*/inert-started")), "Native child did not enter the inert work"
            service.close()
            assert running.result(timeout=5)
        outcome = service.read(OPERATOR, job.job_id)
        assert outcome.state == "failed" and outcome.error == "worker_lost"

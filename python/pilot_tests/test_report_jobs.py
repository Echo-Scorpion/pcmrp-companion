"""Durable Report intent and publication retain the original planning revision."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest

from book_builder.pilot.policy import Actor, ChangeDefault, Forbidden, PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportBusy, ReportConflict, ReportJobs


def test_report_capture_does_not_block_the_worker_or_policy_changes(policy_instance, monkeypatch):
    from book_builder.pilot.planning import PilotPlanning

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    entered, release = Event(), Event()
    original = PilotPlanning.capture

    def held_capture(self, *args, **kwargs):
        capture = original(self, *args, **kwargs)
        entered.set()
        assert release.wait(timeout=10), "Test did not release Report capture"
        return capture

    monkeypatch.setattr(PilotPlanning, "capture", held_capture)
    with jobs.worker() as worker, ThreadPoolExecutor(max_workers=1) as executor:
        preparing = executor.submit(jobs.prepare, actor, command_id=uuid4(), revision=1)
        try:
            assert entered.wait(timeout=5), "Report did not reach capture"
            assert worker.claim() is None
            PolicyService(policy_instance).change(actor, ChangeDefault(uuid4(), 1, 16))
        finally:
            release.set()
        report = preparing.result(timeout=5)
        attempt = worker.claim()
        assert attempt.report_id == report.report_id
        assert attempt.capture["policy_revision"] == 1
        assert attempt.capture["items"][0]["lead_days"] == 15
        worker.complete(attempt, render_report(attempt.capture))


@pytest.mark.parametrize("intervention", ["same-command", "other-command", "revoke"])
def test_report_capture_rechecks_admission_before_saving(policy_instance, instance_owner, monkeypatch, intervention):
    from book_builder.pilot.planning import PilotPlanning

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    command = uuid4()
    entered, release = Event(), Event()
    original = PilotPlanning.capture
    calls = 0

    def held_first_capture(self, *args, **kwargs):
        nonlocal calls
        calls += 1
        capture = original(self, *args, **kwargs)
        if calls == 1:
            entered.set()
            assert release.wait(timeout=10), "Test did not release Report capture"
        return capture

    monkeypatch.setattr(PilotPlanning, "capture", held_first_capture)
    with ThreadPoolExecutor(max_workers=1) as executor:
        preparing = executor.submit(jobs.prepare, actor, command_id=command, revision=1)
        try:
            assert entered.wait(timeout=5), "Report did not reach capture"
            if intervention == "revoke":
                instance_owner.execute("UPDATE pilot.principals SET enabled = false")
            else:
                winner = jobs.prepare(
                    actor, command_id=command if intervention == "same-command" else uuid4(), revision=1
                )
        finally:
            release.set()
        if intervention == "same-command":
            assert preparing.result(timeout=5) == winner
            assert [row["state"] for row in jobs.history(actor, winner.report_id)] == ["queued"]
        else:
            with pytest.raises(Forbidden if intervention == "revoke" else ReportBusy):
                preparing.result(timeout=5)
    assert instance_owner.execute("SELECT count(*) FROM pilot.reports").fetchone()[0] == (
        0 if intervention == "revoke" else 1
    )


def test_report_intent_survives_later_policy_changes_and_replayed_submission(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    command_id = uuid4()
    first = jobs.prepare(actor, command_id=command_id, revision=1)
    assert first.state == "queued" and first.policy_revision == 1
    PolicyService(policy_instance).change(actor, ChangeDefault(uuid4(), 1, 16))
    assert ReportJobs(policy_instance).prepare(actor, command_id=command_id, revision=1) == first
    with pytest.raises(ReportBusy):
        jobs.prepare(actor, command_id=uuid4(), revision=2)
    with jobs.worker() as worker:
        attempt = worker.claim()
        assert attempt.report_id == first.report_id
        assert attempt.capture["items"][0]["lead_days"] == 15
        artifact = render_report(attempt.capture)
        worker.complete(attempt, artifact)
        assert worker.claim() is None
    finished = ReportJobs(policy_instance).read(actor, first.report_id)
    assert finished.state == "completed" and finished.policy_revision == 1
    downloaded = jobs.download(actor, first.report_id)
    assert downloaded == artifact
    assert [entry["state"] for entry in jobs.history(actor, first.report_id)] == ["queued", "running", "completed"]


def test_lost_worker_keeps_capacity_blocked_without_process_cleanup_evidence(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        lost = worker.claim()
        with pytest.raises(ReportBusy):
            with ReportJobs(policy_instance).worker():
                pytest.fail("A second worker acquired the same instance")
    PolicyService(policy_instance).change(actor, ChangeDefault(uuid4(), 1, 16))
    with ReportJobs(policy_instance).worker() as worker:
        uncertain = jobs.read(actor, first.report_id)
        assert uncertain.state == "uncertain" and uncertain.error == "worker_lost"
        assert worker.claim() is None
        with pytest.raises(ReportBusy):
            jobs.prepare(actor, command_id=uuid4(), revision=2)
        with pytest.raises(ReportConflict, match="cleanup"):
            jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=uncertain.state_revision)
        with pytest.raises(ValueError):
            worker.complete(lost, render_report(lost.capture))
    assert [entry["state"] for entry in jobs.history(actor, first.report_id)] == ["queued", "running", "uncertain"]


def test_verified_failure_allows_idempotent_retry_of_retained_capture(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        lost = worker.claim()
        worker.fail(lost, "deadline_exceeded")
    PolicyService(policy_instance).change(actor, ChangeDefault(uuid4(), 1, 16))
    with jobs.worker() as worker:
        failed = jobs.read(actor, first.report_id)
        command = uuid4()
        retried = jobs.retry(actor, first.report_id, command_id=command, expected_revision=failed.state_revision)
        assert retried.state == "queued" and retried.policy_revision == 1
        attempt = worker.claim()
        assert attempt.attempt_id != lost.attempt_id
        assert attempt.capture == lost.capture
        artifact = render_report(attempt.capture)
        with pytest.raises(ValueError):
            worker.complete(lost, artifact)
        worker.complete(attempt, artifact)
        assert (
            jobs.retry(actor, first.report_id, command_id=command, expected_revision=failed.state_revision) == retried
        )
        with pytest.raises(ReportConflict):
            jobs.retry(actor, first.report_id, command_id=command, expected_revision=retried.state_revision)
    assert [entry["state"] for entry in jobs.history(actor, first.report_id)] == [
        "queued",
        "running",
        "failed",
        "queued",
        "running",
        "completed",
    ]
    assert [entry["error"] for entry in jobs.history(actor, first.report_id)] == [
        None,
        None,
        "deadline_exceeded",
        None,
        None,
        None,
    ]


def test_report_failure_is_retained_and_retry_rechecks_authorization(policy_instance, instance_owner):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        attempt = worker.claim()
        worker.fail(attempt, "deadline_exceeded")
        failed = jobs.read(actor, first.report_id)
        assert failed.state == "failed" and failed.error == "deadline_exceeded"
        with pytest.raises(ReportConflict):
            worker.complete(attempt, render_report(attempt.capture))
    instance_owner.execute("UPDATE pilot.principals SET enabled = false")
    for operation in (
        lambda: jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=failed.state_revision),
        lambda: jobs.read(actor, first.report_id),
        lambda: jobs.download(actor, first.report_id),
        lambda: jobs.history(actor, first.report_id),
    ):
        with pytest.raises(Forbidden):
            operation()
    instance_owner.execute("UPDATE pilot.principals SET enabled = true")
    with pytest.raises(ReportConflict):
        jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=1)
    assert (
        jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=failed.state_revision).state
        == "queued"
    )


def test_publication_is_atomic_with_artifact_and_history(policy_instance, instance_owner):
    import psycopg

    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    instance_owner.execute(
        "ALTER TABLE pilot.report_history ADD CONSTRAINT inject_publish_failure CHECK (state <> 'completed')"
    )
    with jobs.worker() as worker:
        attempt = worker.claim()
        artifact = render_report(attempt.capture)
        with pytest.raises(psycopg.errors.CheckViolation):
            worker.complete(attempt, artifact)
        assert jobs.read(actor, first.report_id).state == "running"
        with pytest.raises(KeyError):
            jobs.download(actor, first.report_id)
        assert instance_owner.execute("SELECT count(*) FROM pilot.report_artifacts").fetchone()[0] == 0
        instance_owner.execute("ALTER TABLE pilot.report_history DROP CONSTRAINT inject_publish_failure")
        worker.complete(attempt, artifact)
    assert jobs.download(actor, first.report_id) == artifact


def test_changed_capture_and_unverified_cleanup_cannot_publish_or_retry(policy_instance):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    jobs = ReportJobs(policy_instance)
    first = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        attempt = worker.claim()
        artifact = render_report(attempt.capture)
        attempt.capture["classification_default_days"] = 999
        with pytest.raises(ReportConflict):
            worker.complete(attempt, artifact)
        worker.fail(attempt, "cleanup_unverified")
    current = jobs.read(actor, first.report_id)
    assert current.state == "uncertain"
    with pytest.raises(ReportConflict, match="cleanup"):
        jobs.retry(actor, first.report_id, command_id=uuid4(), expected_revision=current.state_revision)

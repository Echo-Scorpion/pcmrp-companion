"""A transferred synthetic archive must be verified before a fresh restore."""

import json
import os
import secrets
import shutil
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest
from psycopg.conninfo import make_conninfo

from book_builder.pilot.backup_archive import (
    BackupToolError,
    BackupTools,
    export_archive,
    restore_archive,
    verify_archive,
)
from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from book_builder.pilot.schema import create_synthetic_instance


@pytest.fixture(scope="session")
def backup_tools(local_postgres):
    directory = Path(local_postgres.executable).parent
    suffix = ".exe" if os.name == "nt" else ""
    digests = {
        name: sha256((directory / (name + suffix)).read_bytes()).hexdigest() for name in ("pg_dump", "pg_restore")
    }
    return BackupTools(directory, digests)


@pytest.fixture(scope="module")
def exported_archive(local_postgres, backup_tools, tmp_path_factory):
    database = create_synthetic_instance(
        local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        instance_id=uuid4(),
        administrator_sid="S-1-5-21-1-2-3-1001",
        runtime_password=secrets.token_urlsafe(32),
    )
    jobs = ReportJobs(database)
    jobs.prepare(Actor("S-1-5-21-1-2-3-1001", uuid4()), command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        attempt = worker.claim()
        worker.complete(attempt, render_report(attempt.capture))
    directory = tmp_path_factory.mktemp("shared-backup-source") / "export"
    return database, directory, export_archive(database, backup_tools, directory)


def test_export_restore_preserves_history_artifacts_and_uncertain_work(
    local_postgres, policy_instance, backup_tools, tmp_path
):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    policy, jobs = PolicyService(policy_instance), ReportJobs(policy_instance)
    completed = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        attempt = worker.claim()
        worker.complete(attempt, render_report(attempt.capture))
    command = ChangeDefault(uuid4(), 1, 18)
    outcome = policy.change(actor, command)
    failed = jobs.prepare(actor, command_id=uuid4(), revision=2)
    with jobs.worker() as worker:
        worker.fail(worker.claim(), "deadline_exceeded")
    uncertain = jobs.prepare(actor, command_id=uuid4(), revision=2)
    with jobs.worker() as worker:
        worker.claim()
    with jobs.worker():
        assert jobs.read(actor, uncertain.report_id).state == "uncertain"

    directory = tmp_path / "export"
    receipt = export_archive(policy_instance, backup_tools, directory)
    assert receipt["sourceInstance"] == str(policy_instance.instance_id)
    verified = verify_archive(directory, receipt["manifestSha256"], policy_instance.instance_id, backup_tools)
    restored = restore_archive(
        verified,
        backup_tools,
        owner_conninfo=local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        administrator_sid=actor.sid,
    )
    assert restored.instance_id != policy_instance.instance_id
    new_policy, new_jobs = PolicyService(restored), ReportJobs(restored)
    assert new_policy.read(actor) == policy.read(actor)
    assert new_policy.audit(actor) == policy.audit(actor)
    assert new_policy.events(actor, after=0) == policy.events(actor, after=0)
    assert new_policy.change(Actor(actor.sid, uuid4()), command) == outcome
    assert new_policy.change(actor, ChangeDefault(command.command_id, 1, 19)).status == "changed_command"
    assert new_jobs.download(actor, completed.report_id) == jobs.download(actor, completed.report_id)
    for job in (completed, failed, uncertain):
        assert new_jobs.read(actor, job.report_id) == jobs.read(actor, job.report_id)
        assert new_jobs.history(actor, job.report_id) == jobs.history(actor, job.report_id)
    with restored.connect() as connection:
        assert connection.execute("SELECT count(*) AS n FROM pilot.assertions").fetchone()["n"] == 0
    assert jobs.read(actor, uncertain.report_id).state == "uncertain"


@pytest.mark.parametrize("fault", ["archive", "manifest", "source", "extra_table", "linked", "tool"])
def test_changed_export_is_rejected_before_restore(exported_archive, backup_tools, tmp_path, fault):
    database, original, receipt = exported_archive
    directory = tmp_path / "export"
    shutil.copytree(original, directory)
    source = database.instance_id
    digest = receipt["manifestSha256"]
    if fault == "archive":
        with (directory / "data.dump").open("ab") as output:
            output.write(b"modified")
    elif fault == "manifest":
        with (directory / "manifest.json").open("ab") as output:
            output.write(b" ")
    elif fault == "source":
        source = uuid4()
    elif fault == "extra_table":
        path = directory / "manifest.json"
        value = json.loads(path.read_text())
        value["tables"].append("assertions")
        path.write_text(json.dumps(value))
        digest = sha256(path.read_bytes()).hexdigest()
    elif fault == "linked":
        (directory / "another-name").hardlink_to(directory / "data.dump")
    elif fault == "tool":
        backup_tools = BackupTools(backup_tools.directory, {"pg_dump": "0" * 64, "pg_restore": "0" * 64})
    with pytest.raises(ValueError):
        verify_archive(directory, digest, source, backup_tools)


def test_export_does_not_reuse_an_existing_directory(exported_archive, backup_tools, tmp_path):
    retained = tmp_path / "retained"
    retained.mkdir()
    marker = retained / "important.txt"
    marker.write_text("unchanged")
    with pytest.raises(FileExistsError):
        export_archive(exported_archive[0], backup_tools, retained)
    assert marker.read_text() == "unchanged"


def test_dump_uses_the_inventory_snapshot_despite_a_concurrent_commit(
    local_postgres, policy_instance, backup_tools, tmp_path, monkeypatch
):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    real_run = BackupTools.run

    def change_before_dump(self, name, arguments, **kwargs):
        if name == "pg_dump" and "--data-only" in arguments:
            assert PolicyService(policy_instance).change(actor, ChangeDefault(uuid4(), 1, 18)).status == "applied"
        return real_run(self, name, arguments, **kwargs)

    monkeypatch.setattr(BackupTools, "run", change_before_dump)
    directory = tmp_path / "concurrent-export"
    receipt = export_archive(policy_instance, backup_tools, directory)
    assert PolicyService(policy_instance).read(actor).days == 18
    verified = verify_archive(directory, receipt["manifestSha256"], policy_instance.instance_id, backup_tools)
    restored = restore_archive(
        verified,
        backup_tools,
        owner_conninfo=local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        administrator_sid=actor.sid,
    )
    assert PolicyService(restored).read(actor).days == 15


@pytest.mark.parametrize("fault", ["extra", "missing", "owner", "duplicate"])
def test_unexpected_archive_objects_are_rejected(exported_archive, backup_tools, monkeypatch, fault):
    database, directory, receipt = exported_archive
    real_run = BackupTools.run

    def changed_toc(self, name, arguments, **kwargs):
        result = real_run(self, name, arguments, **kwargs)
        if name != "pg_restore" or arguments != ["--list"]:
            return result
        rows = result.decode().splitlines()
        data = [row for row in rows if row and not row.startswith(";")]
        if fault == "extra":
            rows.append("9999; 0 9999 TABLE DATA pilot assertions pilot_owner_" + database.instance_id.hex)
        elif fault == "missing":
            rows.remove(data[0])
        elif fault == "owner":
            rows = [row.replace(database.instance_id.hex, uuid4().hex) for row in rows]
        else:
            rows.append(data[0])
        return "\n".join(rows).encode()

    monkeypatch.setattr(BackupTools, "run", changed_toc)
    with pytest.raises(ValueError, match="archive"):
        verify_archive(directory, receipt["manifestSha256"], database.instance_id, backup_tools)


@pytest.mark.parametrize("change", [{"connect_timeout": "7"}, {"password": "short"}, {"port": "65536"}])
def test_invalid_restore_target_never_creates_resources(
    local_postgres, exported_archive, backup_tools, monkeypatch, change
):
    from book_builder.pilot import backup_archive

    database, directory, receipt = exported_archive
    verified = verify_archive(directory, receipt["manifestSha256"], database.instance_id, backup_tools)

    def forbidden(*args, **kwargs):
        __tracebackhide__ = True
        pytest.fail("Invalid destination reached database creation")

    monkeypatch.setattr(backup_archive, "create_synthetic_instance", forbidden)
    with pytest.raises(ValueError, match="connection"):
        restore_archive(
            verified,
            backup_tools,
            owner_conninfo=make_conninfo(local_postgres.conninfo, **change),
            bootstrap_token=local_postgres.bootstrap_token,
            administrator_sid="S-1-5-21-1-2-3-1001",
        )


@pytest.mark.parametrize("mode", ["nonzero-exit", "output-limit"])
def test_tool_failure_has_bounded_credential_safe_evidence(backup_tools, mode):
    arguments = ["--unknown-pilot-option"] if mode == "nonzero-exit" else ["--help"]
    with pytest.raises(BackupToolError) as caught:
        backup_tools.run("pg_restore", arguments, limit=1 if mode == "output-limit" else 65536)
    evidence = caught.value.diagnostic
    assert evidence["category"] == mode
    assert evidence["tool"] == "pg_restore" and evidence["childExited"] is True
    assert len(evidence["stderrPrefixSha256"]) == 64
    assert "password" not in str(caught.value)
    if mode == "nonzero-exit":
        assert evidence["exitCode"] != 0 and evidence["stderrBytes"] > 0


@pytest.mark.parametrize("bound", ["rows", "bytes", "artifacts"])
def test_inventory_bound_fails_without_sealing_archive(exported_archive, backup_tools, tmp_path, monkeypatch, bound):
    from book_builder.pilot import backup_archive

    monkeypatch.setattr(
        backup_archive, {"rows": "ROW_LIMIT", "bytes": "INVENTORY_LIMIT", "artifacts": "ARTIFACT_LIMIT"}[bound], 0
    )
    directory = tmp_path / "oversized"
    with pytest.raises(ValueError, match="bound"):
        export_archive(exported_archive[0], backup_tools, directory)
    assert not (directory / "manifest.json").exists()


@pytest.mark.parametrize("cleanup_failure", [False, True])
def test_tool_deadline_attempts_kill_and_wait_and_reports_cleanup(backup_tools, monkeypatch, cleanup_failure):
    from book_builder.pilot import backup_archive

    calls = []

    class Child:
        returncode = None

        def poll(self):
            return self.returncode

        def kill(self):
            calls.append("kill")
            if cleanup_failure:
                raise OSError("injected termination failure")
            self.returncode = 73

        def wait(self, timeout):
            calls.append("wait")
            assert timeout == 5
            self.returncode = 73

    ticks = iter([0, 36])
    with monkeypatch.context() as patch:
        patch.setattr(backup_archive.subprocess, "Popen", lambda *args, **kwargs: Child())
        patch.setattr(backup_archive.time, "monotonic", lambda: next(ticks))
        with pytest.raises(ExceptionGroup if cleanup_failure else BackupToolError) as caught:
            backup_tools.run("pg_restore", ["--version"])
    assert calls == ["kill", "wait"]
    failure = caught.value.exceptions[0] if cleanup_failure else caught.value
    assert failure.diagnostic["category"] == "deadline"
    assert failure.diagnostic["childExited"] is True
    assert failure.diagnostic["forcedStop"] is not cleanup_failure


def test_wrong_destination_version_is_rejected_before_bootstrap(
    local_postgres, exported_archive, backup_tools, monkeypatch
):
    from types import SimpleNamespace

    from book_builder.pilot import backup_archive

    database, directory, receipt = exported_archive
    verified = verify_archive(directory, receipt["manifestSha256"], database.instance_id, backup_tools)

    class WrongServer:
        info = SimpleNamespace(server_version=170010)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

    def forbidden(*args, **kwargs):
        __tracebackhide__ = True
        pytest.fail("Wrong destination version reached bootstrap")

    with monkeypatch.context() as patch:
        patch.setattr(backup_archive.psycopg, "connect", lambda *args, **kwargs: WrongServer())
        patch.setattr(backup_archive, "create_synthetic_instance", forbidden)
        with pytest.raises(ValueError, match="version"):
            restore_archive(
                verified,
                backup_tools,
                owner_conninfo=local_postgres.conninfo,
                bootstrap_token=local_postgres.bootstrap_token,
                administrator_sid="S-1-5-21-1-2-3-1001",
            )

"""Real dump/restore rehearsal confined to this suite's owned synthetic cluster."""

import os
import secrets
import subprocess
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.pilot.policy import Actor, ChangeDefault, PolicyService
from book_builder.pilot.report import render_report
from book_builder.pilot.report_jobs import ReportJobs
from book_builder.pilot.schema import create_synthetic_instance


def _database_tool(cluster, database, name, arguments):
    # Credential only in this exact child environment, never argv or output.
    target = conninfo_to_dict(database.conninfo)
    environment = {key: value for key, value in cluster.environment.items() if not key.startswith("PG")}
    environment["PGPASSWORD"] = target.pop("password")
    target["hostaddr"] = "127.0.0.1"
    executable = Path(cluster.executable).with_name(name + (".exe" if os.name == "nt" else ""))
    result = subprocess.run(
        [str(executable), "--no-password", "--dbname", make_conninfo(**target), *arguments],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        env=environment,
        timeout=20,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")


def test_restore_keeps_policy_audit_events_captures_and_exact_pdf_bytes(local_postgres, policy_instance, tmp_path):
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    policy = PolicyService(policy_instance)
    jobs = ReportJobs(policy_instance)
    before = jobs.prepare(actor, command_id=uuid4(), revision=1)
    with jobs.worker() as worker:
        attempt = worker.claim()
        worker.complete(attempt, render_report(attempt.capture))
    change = ChangeDefault(uuid4(), 1, 16)
    changed = policy.change(actor, change)
    after = jobs.prepare(actor, command_id=uuid4(), revision=2)
    with jobs.worker() as worker:
        attempt = worker.claim()
        worker.complete(attempt, render_report(attempt.capture))
    archive = tmp_path / "synthetic.dump"
    tables = [
        "principals",
        "principal_audit",
        "state",
        "commands",
        "versions",
        "events",
        "audit",
        "reports",
        "report_history",
        "report_retries",
        "report_artifacts",
    ]
    arguments = ["--format=custom", "--data-only", "--no-owner", "--no-acl", "--file", str(archive)]
    for table in tables:
        arguments.extend(["--table", f"pilot.{table}"])
    _database_tool(local_postgres, policy_instance, "pg_dump", arguments)
    archive_hash = sha256(archive.read_bytes()).hexdigest()

    restored = create_synthetic_instance(
        local_postgres.conninfo,
        bootstrap_token=local_postgres.bootstrap_token,
        instance_id=uuid4(),
        administrator_sid=actor.sid,
        runtime_password=secrets.token_urlsafe(32),
    )
    # Only the just-created, separately named fixture database is cleared. All
    # schema/privilege setup comes from the same known-good source migration.
    destination = conninfo_to_dict(restored.conninfo)["dbname"]
    owner_dsn = make_conninfo(local_postgres.conninfo, dbname=destination)
    with psycopg.connect(owner_dsn, hostaddr="127.0.0.1") as owner:
        assert owner.execute("SELECT instance_id FROM pilot.instance").fetchone()[0] == restored.instance_id
        assert owner.execute("SELECT count(*) FROM pilot.reports").fetchone()[0] == 0
        owner.execute(
            sql.SQL("TRUNCATE {}").format(sql.SQL(", ").join(sql.Identifier("pilot", name) for name in tables))
        )
    assert sha256(archive.read_bytes()).hexdigest() == archive_hash
    # Use the exact fixture owner only for COPY into immutable rows. No roles,
    # database names, startup configuration or assertion audiences are restored.
    from dataclasses import replace

    owner_target = replace(restored, conninfo=owner_dsn)
    _database_tool(
        local_postgres, owner_target, "pg_restore", ["--single-transaction", "--no-owner", "--no-acl", str(archive)]
    )

    restored_policy = PolicyService(restored)
    restored_jobs = ReportJobs(restored)
    assert restored_policy.read(actor) == policy.read(actor)
    assert restored_policy.read(actor, revision=1).days == 15
    assert restored_policy.audit(actor) == policy.audit(actor)
    assert restored_policy.events(actor, after=0) == policy.events(actor, after=0)
    assert restored_policy.change(Actor(actor.sid, uuid4()), change) == changed
    for job in (before, after):
        assert restored_jobs.read(actor, job.report_id) == jobs.read(actor, job.report_id)
        assert restored_jobs.download(actor, job.report_id) == jobs.download(actor, job.report_id)
        assert restored_jobs.history(actor, job.report_id) == jobs.history(actor, job.report_id)
    with restored.connect() as connection:
        assert connection.execute("SELECT count(*) AS count FROM pilot.assertions").fetchone()["count"] == 0
    (tmp_path / "restore-receipt.txt").write_text(
        f"archive_sha256={archive_hash}\nsource={policy_instance.instance_id}\ntarget={restored.instance_id}\n"
        "policy_audit_events_commands_reports_and_artifact_bytes_equal=true\n",
        encoding="ascii",
    )

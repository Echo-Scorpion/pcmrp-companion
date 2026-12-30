"""Exercise physical recovery on a disposable PostgreSQL cluster."""

import json
import shlex
import socket
import subprocess
import time
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
from migration_rehearsal import prepare_rehearsal
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_service_policy import ADMIN
from psycopg import sql
from psycopg.conninfo import make_conninfo
from test_migration_rehearsal import enroll, owner_dsn, run_pg, synthetic_capture
from tests.test_source_generation import INSTANCE

from book_builder.service.policy import ChangeTypeDefault, PolicyService


def test_point_in_time_restore_preserves_the_selected_policy_revision(tmp_path_factory, tmp_path):
    with _owned_postgres(tmp_path_factory, kind="service") as cluster:
        archive = tmp_path / "wal"
        archive.mkdir()
        # Windows uses cmd.exe to run archive_command. Use only the freshly
        # created fixture directory and make an existing segment a failure.
        quoted = str(archive)
        if "%" in quoted:
            raise ValueError("Unsafe disposable WAL archive path")
        if Path(cluster.executable).suffix.lower() == ".exe":
            if any(char in quoted for char in '"!&|<>()^\r\n'):
                raise ValueError("Unsafe disposable Windows WAL archive path")
            archive_command = f'if not exist "{quoted}\\%f" (copy /b "%p" "{quoted}\\%f") else (exit /b 1)'
            restore_command = f'if exist "{quoted}\\%f" (copy /b "{quoted}\\%f" "%p") else (exit /b 1)'
        else:
            segment_path = shlex.quote(str(archive / "%f"))
            archive_command = f'test ! -f {segment_path} && cp "%p" {segment_path}'
            restore_command = f'cp {segment_path} "%p"'
        with psycopg.connect(cluster.conninfo, autocommit=True) as connection:
            connection.execute("ALTER SYSTEM SET archive_mode='on'")
            connection.execute(sql.SQL("ALTER SYSTEM SET archive_command={}").format(sql.Literal(archive_command)))
        cluster.restart()
        instance = uuid4()
        runtime = enroll(cluster, prepare_rehearsal(*synthetic_capture()), instance)
        policy = PolicyService(runtime, source_instance=UUID(INSTANCE))
        backup = tmp_path / "base"
        run_pg(cluster, cluster.conninfo, "pg_basebackup", ["--checkpoint=fast", "-X", "stream", "-D", str(backup)])
        policy.change_type_default(
            ADMIN, ChangeTypeDefault(command_id=uuid4(), expected_revision=1, name="CNC Plasma", days=17)
        )
        with psycopg.connect(owner_dsn(cluster, instance), autocommit=True) as connection:
            connection.execute("SELECT pg_create_restore_point('companion_fixture_selected')")
        policy.change_type_default(
            ADMIN, ChangeTypeDefault(command_id=uuid4(), expected_revision=2, name="CNC Plasma", days=29)
        )
        with psycopg.connect(owner_dsn(cluster, instance), autocommit=True) as connection:
            segment = connection.execute("SELECT pg_walfile_name(pg_switch_wal())").fetchone()[0]
            limit = time.monotonic() + 40
            while connection.execute("SELECT last_archived_wal FROM pg_stat_archiver").fetchone()[0] != segment:
                if time.monotonic() >= limit:
                    raise AssertionError("The disposable server did not archive its WAL segment")
                time.sleep(0.25)
        assert (archive / segment).is_file()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        (backup / "recovery.signal").touch(exist_ok=False)
        with (backup / "postgresql.auto.conf").open("a", encoding="ascii") as config:
            restore_setting = restore_command.replace("\\", "\\\\").replace("'", "''")
            config.write(
                f"\narchive_mode = 'off'\nrestore_command = '{restore_setting}'\n"
                "recovery_target_name = 'companion_fixture_selected'\nrecovery_target_action = 'promote'\n"
            )
        control = [cluster.executable, "start", "-D", str(backup), "-l", str(tmp_path / "recovery.log")]
        started = time.monotonic()
        try:
            with (tmp_path / "recovery-control.log").open("ab") as log:
                subprocess.run(
                    [*control, "-w", "-t", "60", "-o", f"-h 127.0.0.1 -p {port}"],
                    env=cluster.environment,
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    check=True,
                    timeout=65,
                )
            dsn = make_conninfo(owner_dsn(cluster, instance), port=port)
            with psycopg.connect(dsn, autocommit=True) as connection:
                ready = time.monotonic() + 15
                while connection.execute("SELECT pg_is_in_recovery()").fetchone() == (True,):
                    if time.monotonic() >= ready:
                        raise AssertionError("Recovery did not reach the selected restore point")
                    time.sleep(0.25)
                revision, days = connection.execute(
                    "SELECT s.policy_revision, (SELECT item->>'default_lead_time_days' "
                    "FROM jsonb_array_elements(p.payload->'part_types') AS item WHERE item->>'name'='CNC Plasma') "
                    "FROM companion_service.state s JOIN companion_service.policy_versions p "
                    "ON p.revision=s.policy_revision"
                ).fetchone()
                assert (revision, days) == (2, "17")
                assert connection.execute("SELECT max(revision) FROM companion_service.policy_versions").fetchone() == (
                    2,
                )
            assert policy.read(ADMIN).revision == 3
            (tmp_path / "point-in-time-restore.json").write_text(
                json.dumps(
                    {
                        "restoredRevision": 2,
                        "sourceRevision": 3,
                        "elapsedSeconds": round(time.monotonic() - started, 2),
                    }
                ),
                encoding="ascii",
            )
        finally:
            with (tmp_path / "recovery-control.log").open("ab") as log:
                status = subprocess.run(
                    [cluster.executable, "status", "-D", str(backup)],
                    env=cluster.environment,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    timeout=15,
                )
                if status.returncode == 0:
                    subprocess.run(
                        [cluster.executable, "stop", "-D", str(backup), "-m", "fast", "-w", "-t", "45"],
                        env=cluster.environment,
                        stdin=subprocess.DEVNULL,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        check=True,
                        timeout=50,
                    )
                stopped = subprocess.run(
                    [cluster.executable, "status", "-D", str(backup)],
                    env=cluster.environment,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    timeout=15,
                )
                assert stopped.returncode == 3

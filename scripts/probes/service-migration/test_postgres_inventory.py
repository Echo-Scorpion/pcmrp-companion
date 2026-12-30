"""Actual owned PostgreSQL tests; no external or operational DSN is accepted."""

import json
import os
import select
import socket
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest
from pilot_tests.conftest import local_postgres as local_postgres
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.pq import TransactionStatus

# The standalone probe imports no application package or database constructor.
sys.path.insert(0, str(Path(__file__).parent))
import postgres_inventory as inventory  # noqa: E402


@dataclass
class SyntheticSource:
    connection: object
    conninfo: str = field(repr=False)

    def __iter__(self):
        return iter((self.connection, self.conninfo))


@pytest.fixture
def source(local_postgres):
    database = "inventory_" + uuid4().hex
    with psycopg.connect(local_postgres.conninfo, autocommit=True) as owner:
        owner.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    conninfo = make_conninfo(local_postgres.conninfo, dbname=database)
    with psycopg.connect(conninfo, autocommit=True) as connection:
        connection.execute("CREATE TABLE overrides(part_number text PRIMARY KEY, notes text)")
        connection.execute("CREATE TABLE part_types(name text PRIMARY KEY)")
        connection.execute("CREATE TABLE retained_history(private_evidence text)")
        connection.execute("CREATE TABLE shared_config(key text, value text)")
        connection.execute("INSERT INTO overrides VALUES ('SYNTHETIC','PRIVATE_BUSINESS')")
        connection.execute("INSERT INTO part_types VALUES ('SYNTHETIC')")
        connection.execute("INSERT INTO shared_config VALUES ('db_password','PRIVATE_SECRET')")
        yield SyntheticSource(connection, conninfo)


def test_counts_exclude_values_and_leave_source_unchanged(source):
    connection, _ = source
    result = inventory.inspect_postgres(connection)
    assert result["tables"]["overrides"]["rows"] == 1
    assert result["tables"]["jobs"] == {"present": False}
    assert result["tables"]["overrides"]["columns"][0]["name"] == "part_number"
    assert result["readView"]["readOnly"] is True
    assert result["readView"]["isolation"] == "repeatable read"
    assert "PRIVATE_" not in json.dumps(result)
    assert {obj["name"] for obj in result["otherObjects"]} == {"retained_history", "shared_config"}
    assert connection.info.transaction_status == TransactionStatus.IDLE
    assert connection.execute("SELECT notes FROM overrides").fetchone() == ("PRIVATE_BUSINESS",)


def test_transaction_rejects_writes_and_rolls_back_on_failure(source, monkeypatch):
    connection, _ = source

    def attempted_write(conn, deadline, table):
        conn.execute("INSERT INTO public.overrides VALUES ('UNEXPECTED','never inserted')")

    monkeypatch.setattr(inventory, "_count_rows", attempted_write)
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        inventory.inspect_postgres(connection)
    assert connection.info.transaction_status == TransactionStatus.IDLE
    assert connection.execute("SELECT count(*) FROM overrides").fetchone()[0] == 1


def test_counts_share_one_snapshot_during_concurrent_changes(source, monkeypatch):
    connection, conninfo = source
    original = inventory._count_rows

    def concurrent_change(conn, deadline, table):
        result = original(conn, deadline, table)
        if table == "overrides":
            with psycopg.connect(conninfo, autocommit=True) as other:
                other.execute("INSERT INTO part_types VALUES ('LATER')")
        return result

    monkeypatch.setattr(inventory, "_count_rows", concurrent_change)
    result = inventory.inspect_postgres(connection)
    assert result["tables"]["part_types"]["rows"] == 1
    assert connection.execute("SELECT count(*) FROM part_types").fetchone()[0] == 2


def test_does_not_rollback_a_callers_existing_transaction(source):
    connection, _ = source
    connection.execute("BEGIN")
    connection.execute("INSERT INTO overrides VALUES ('PENDING','caller owned')")
    try:
        with pytest.raises(inventory.InventoryError, match="dedicated idle"):
            inventory.inspect_postgres(connection)
        assert connection.info.transaction_status == TransactionStatus.INTRANS
        assert connection.execute("SELECT count(*) FROM overrides").fetchone()[0] == 2
    finally:
        connection.execute("ROLLBACK")


def test_implicit_transaction_connections_are_rejected_before_begin(source):
    connection, _ = source
    connection.autocommit = False
    with pytest.raises(inventory.InventoryError, match="autocommit"):
        inventory.inspect_postgres(connection)
    assert connection.info.transaction_status == TransactionStatus.IDLE


@pytest.mark.parametrize(
    "change",
    [
        "DROP TABLE part_types",
        "DROP TABLE part_types; CREATE VIEW part_types AS SELECT 'SYNTHETIC'::text AS name",
        "ALTER TABLE part_types ENABLE ROW LEVEL SECURITY",
        "CREATE TABLE child_types(extra text) INHERITS (part_types)",
        "DROP TABLE part_types; CREATE TABLE part_types(name text) PARTITION BY LIST(name)",
    ],
)
def test_incomplete_or_nonordinary_sources_are_not_silently_counted(source, change):
    connection, _ = source
    connection.execute(change)
    with pytest.raises(inventory.InventoryError):
        inventory.inspect_postgres(connection)
    assert connection.info.transaction_status == TransactionStatus.IDLE


def test_generated_columns_are_present_and_column_bound_is_enforced(source):
    connection, _ = source
    connection.execute("ALTER TABLE overrides ADD COLUMN computed text GENERATED ALWAYS AS (upper(part_number)) STORED")
    columns = inventory.inspect_postgres(connection)["tables"]["overrides"]["columns"]
    assert columns[-1]["name"] == "computed" and columns[-1]["generated"] == "s"
    connection.execute("ALTER TABLE overrides " + ", ".join(f"ADD COLUMN c{i} text" for i in range(126)))
    with pytest.raises(inventory.InventoryError, match="too many columns"):
        inventory.inspect_postgres(connection)


def test_schema_bound_includes_unselected_objects(source):
    connection, _ = source
    for number in range(253):
        connection.execute(sql.SQL("CREATE VIEW {} AS SELECT 1").format(sql.Identifier(f"unused_{number}")))
    with pytest.raises(inventory.InventoryError, match="schema exceeds"):
        inventory.inspect_postgres(connection)


def test_statement_deadline_cancels_work_and_rolls_back(source, monkeypatch):
    connection, _ = source

    def slow_count(conn, deadline, table):
        return inventory._query(conn, deadline, "SELECT pg_catalog.pg_sleep(3)").fetchone()[0]

    monkeypatch.setattr(inventory, "_count_rows", slow_count)
    started = time.monotonic()
    with pytest.raises(psycopg.errors.QueryCanceled):
        inventory.inspect_postgres(connection)
    assert time.monotonic() - started < 3
    assert connection.info.transaction_status == TransactionStatus.IDLE


def test_final_count_cannot_pass_after_budget(source, monkeypatch):
    connection, _ = source
    clock = time.monotonic()
    monkeypatch.setattr(inventory.time, "monotonic", lambda: clock)
    original = inventory._count_rows

    def expire_after_last_count(conn, deadline, table):
        nonlocal clock
        result = original(conn, deadline, table)
        if table == "part_types":
            clock += inventory.MAX_SECONDS + 1
        return result

    monkeypatch.setattr(inventory, "_count_rows", expire_after_last_count)
    with pytest.raises(inventory.InventoryError, match="deadline"):
        inventory.inspect_postgres(connection)


def test_busy_schema_fails_with_bounded_lock_wait(source):
    connection, conninfo = source
    with psycopg.connect(conninfo) as other:
        other.execute("LOCK TABLE overrides IN ACCESS EXCLUSIVE MODE")
        started = time.monotonic()
        with pytest.raises(psycopg.errors.LockNotAvailable):
            inventory.inspect_postgres(connection)
        assert time.monotonic() - started < 2
    assert connection.info.transaction_status == TransactionStatus.IDLE


def test_cli_retained_output_stops_before_connecting(tmp_path):
    output = tmp_path / "retained.json"
    output.write_text("retained", encoding="utf-8")
    run = subprocess.run(
        [
            sys.executable,
            inventory.__file__,
            "--host",
            "127.0.0.1",
            "--port",
            "1",
            "--database",
            "synthetic",
            "--user",
            "synthetic",
            "--output",
            str(output),
        ],
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert run.returncode != 0 and "fresh absolute JSON" in run.stderr
    assert output.read_text(encoding="utf-8") == "retained"


def _frozen_probe():
    executable = (
        Path(__file__).resolve().parents[3]
        / "tmp/service-migration-reader/dist/PCMRP-ReadOnlyInventory/PCMRP-ReadOnlyInventory.exe"
    )
    if not executable.is_file():
        pytest.skip("The standalone frozen inventory probe has not been built")
    return executable


@pytest.mark.parametrize("entry", ["source", "frozen"])
@pytest.mark.parametrize("mode", ["metadata", "policy", "work", "work-records"])
def test_cli_reads_only_explicit_owned_target(source, tmp_path, entry, mode):
    connection, conninfo = source
    include_policy = mode == "policy"
    if include_policy:
        from test_policy_capture import install_policy

        install_policy(connection, postgres=True)
        connection.execute(
            "ALTER TABLE overrides ADD COLUMN updated_by uuid DEFAULT '57cb18ee-beba-4963-81a2-184c254bdc46'"
        )
    if mode == "work":
        connection.execute("CREATE TABLE print_log(status text, document_name text)")
        connection.execute("INSERT INTO print_log VALUES ('printing','PRIVATE_DOCUMENT'), (NULL,'PRIVATE_OTHER')")
    if mode == "work-records":
        from test_legacy_work_capture import install

        install(connection, postgres=True)
        connection.execute(
            "ALTER TABLE work_order_print_jobs ALTER COLUMN work_order_ids TYPE jsonb USING work_order_ids::jsonb"
        )
        connection.execute(
            "INSERT INTO work_order_print_jobs(job_id,status,work_order_ids) "
            "VALUES ('job-2','submitted',NULL), ('job-3','submitted','null'::jsonb)"
        )
    parameters = conninfo_to_dict(conninfo)
    environment = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
    environment.update(PGPASSWORD=parameters["password"], PGHOST="unrelated.invalid", PGDATABASE="wrong_target")
    output = tmp_path / "inventory.json"
    command = [sys.executable, inventory.__file__] if entry == "source" else [str(_frozen_probe())]
    run = subprocess.run(
        command
        + [
            "--host",
            "127.0.0.1",
            "--port",
            parameters["port"],
            "--database",
            parameters["dbname"],
            "--user",
            parameters["user"],
            "--output",
            str(output),
        ]
        + (["--include-" + mode] if mode != "metadata" else [])
        + (["--work-source-id", "selected-store"] if mode == "work-records" else []),
        env=environment,
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert run.returncode == 0, run.stderr
    assert json.loads(run.stdout)["completed"] is True
    result = json.loads(output.read_text(encoding="utf-8"))
    assert result["source"]["database"] == parameters["dbname"]
    assert result["tables"]["overrides"]["rows"] == 1
    if include_policy:
        assert result["policyCapture"]["tables"]["part_lead_overrides"][0]["lead_days"] == 1.5
        assert result["policyCapture"]["tables"]["overrides"][0]["updated_by"] == "57cb18ee-beba-4963-81a2-184c254bdc46"
        assert "CNC Plasma" not in run.stdout
        assert "PRIVATE_SECRET" not in output.read_text(encoding="utf-8")
    else:
        assert "policyCapture" not in result
    if mode == "work":
        assert result["workState"]["states"]["print_log"]["counts"]["printing"] == 1
        assert result["workState"]["states"]["print_log"]["nullCount"] == 1
        assert "PRIVATE_DOCUMENT" not in output.read_text(encoding="utf-8")
        assert result["workState"]["automaticReplayAllowed"] is False
    elif mode == "work-records":
        capture = result["legacyWorkCapture"]
        assert capture["sourceId"] == "selected-store"
        assert capture["readViewId"].startswith("postgres:")
        assert capture["automaticReplayAllowed"] is False
        assert capture["tables"]["work_order_print_jobs"]["records"][0]["values"]["status"] == "submitted"
        jobs = capture["tables"]["work_order_print_jobs"]["records"]
        assert jobs[1]["referenceIssues"] == jobs[2]["referenceIssues"] == ["print-membership-absent"]
        assert jobs[1]["sqlNullJsonFields"] == ["work_order_ids"]
        assert jobs[2]["sqlNullJsonFields"] == []
    else:
        assert "workState" not in result
    assert parameters["password"] not in run.stdout + run.stderr + output.read_text(encoding="utf-8")


def test_work_states_use_same_read_view_and_retain_unknown_counts(source, monkeypatch):
    connection, conninfo = source
    connection.execute("CREATE TABLE print_log(status text, private_note text)")
    connection.execute("INSERT INTO print_log VALUES ('queued','PRIVATE_NOTE'), ('PRIVATE_STATE',''), (NULL,'')")
    connection.execute("CREATE TABLE work_order_items(legacy_state text)")
    original = inventory._count_rows

    def change_after_count(conn, deadline, table):
        count = original(conn, deadline, table)
        if table == "print_log":
            with psycopg.connect(conninfo, autocommit=True) as other:
                other.execute("UPDATE print_log SET status='completed'")
        return count

    monkeypatch.setattr(inventory, "_count_rows", change_after_count)
    result = inventory.inspect_postgres(connection, include_work=True)
    assert result["tables"]["print_log"]["rows"] == 3
    state = result["workState"]["states"]["print_log"]
    assert state["counts"]["queued"] == 1 and state["counts"]["completed"] == 0
    assert state["nullCount"] == 1 and state["otherCount"] == 1
    assert "PRIVATE_" not in json.dumps(result)
    assert result["workState"]["states"]["work_order_items"]["reason"] == "state-column-absent"
    assert result["workState"]["states"]["rename_queue"]["reason"] == "table-absent"
    assert connection.info.transaction_status == TransactionStatus.IDLE


@pytest.mark.parametrize("definition", ["status integer", "raw text, status text GENERATED ALWAYS AS (raw) STORED"])
def test_work_inventory_rejects_unrecognized_state_columns(source, definition):
    connection, _ = source
    connection.execute(f"CREATE TABLE print_log({definition})")
    with pytest.raises(inventory.InventoryError, match="type reconciliation"):
        inventory.inspect_postgres(connection, include_work=True)
    assert connection.info.transaction_status == TransactionStatus.IDLE


def test_work_inventory_rejects_view_instead_of_executing_it(source):
    connection, _ = source
    connection.execute("CREATE VIEW print_log AS SELECT 'queued'::text AS status")
    with pytest.raises(inventory.InventoryError, match="ordinary"):
        inventory.inspect_postgres(connection, include_work=True)


def test_policy_values_share_metadata_snapshot_and_convert_timestamps(source, monkeypatch):
    from test_policy_capture import install_policy

    connection, conninfo = source
    install_policy(connection, postgres=True)
    connection.execute("ALTER TABLE overrides ADD COLUMN updated_at timestamptz DEFAULT now()")
    original = inventory._count_rows

    def change_after_count(conn, deadline, table):
        count = original(conn, deadline, table)
        if table == "overrides":
            with psycopg.connect(conninfo, autocommit=True) as other:
                other.execute("UPDATE overrides SET notes='LATER'")
        return count

    monkeypatch.setattr(inventory, "_count_rows", change_after_count)
    result = inventory.inspect_postgres(connection, include_policy=True)
    row = result["policyCapture"]["tables"]["overrides"][0]
    assert row["notes"] is None and isinstance(row["updated_at"], str)
    assert connection.execute("SELECT notes FROM overrides").fetchone()[0] == "LATER"
    assert connection.info.transaction_status == TransactionStatus.IDLE


@pytest.mark.parametrize("actor", [None, "57cb18ee-beba-4963-81a2-184c254bdc46"])
def test_policy_capture_preserves_uuid_actor_metadata(source, actor):
    from test_policy_capture import install_policy

    connection, _ = source
    install_policy(connection, postgres=True)
    connection.execute("ALTER TABLE overrides ADD COLUMN updated_by uuid")
    connection.execute("UPDATE overrides SET updated_by=%s", (actor,))
    result = inventory.inspect_postgres(connection, include_policy=True)
    assert result["policyCapture"]["tables"]["overrides"][0]["updated_by"] == actor


def test_policy_bytes_are_bounded_before_row_transfer(source, monkeypatch):
    import policy_capture
    from test_policy_capture import install_policy

    connection, _ = source
    install_policy(connection, postgres=True)
    connection.execute("UPDATE overrides SET notes=repeat('x',200)")
    monkeypatch.setattr(policy_capture, "MAX_BYTES", 30)
    original, queries = inventory._query, []

    def record_query(conn, deadline, statement, parameters=None):
        queries.append(str(statement))
        return original(conn, deadline, statement, parameters)

    monkeypatch.setattr(inventory, "_query", record_query)
    with pytest.raises(inventory.InventoryError, match="byte bound"):
        inventory.inspect_postgres(connection, include_policy=True)
    assert not any(query.startswith('SELECT "part_number"') for query in queries)
    assert connection.info.transaction_status == TransactionStatus.IDLE


def test_cli_error_never_returns_connection_exception(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "probe",
            "--worker",
            "--host",
            "127.0.0.1",
            "--port",
            "1",
            "--database",
            "synthetic",
            "--user",
            "synthetic",
            "--output",
            str(tmp_path / "result.json"),
        ],
    )

    def failed_connect(**kwargs):
        assert "default_transaction_read_only=on" in kwargs["options"]
        assert kwargs["host"] == kwargs["hostaddr"] == "127.0.0.1"
        raise psycopg.OperationalError("PRIVATE_CONNECTION_DETAILS")

    monkeypatch.setattr(inventory.psycopg, "connect", failed_connect)
    with pytest.raises(SystemExit) as error:
        inventory.main()
    assert error.value.code == 1
    captured = capsys.readouterr()
    assert "PRIVATE_" not in captured.err + captured.out
    assert not (tmp_path / "result.json").exists()


@pytest.mark.parametrize("entry", ["source", "frozen"])
def test_unresponsive_authenticated_peer_cannot_keep_inventory_client_running(source, tmp_path, monkeypatch, entry):
    """Relay authentication, then withhold the BEGIN response indefinitely."""
    _, conninfo = source
    parameters = conninfo_to_dict(conninfo)
    frozen = _frozen_probe() if entry == "frozen" else None
    stalled = threading.Event()
    stop = threading.Event()
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(5)
        proxy_port = listener.getsockname()[1]

        def relay():
            with (
                listener.accept()[0] as client,
                socket.create_connection(("127.0.0.1", int(parameters["port"]))) as server,
            ):
                seen = bytearray()
                while not stop.is_set():
                    if stalled.is_set():
                        stop.wait(0.05)
                        continue
                    ready, _, _ = select.select([client, server], [], [], 0.05)
                    for incoming in ready:
                        data = incoming.recv(65536)
                        if not data:
                            return
                        if incoming is client:
                            seen.extend(data)
                            if b"BEGIN ISOLATION LEVEL" in seen:
                                stalled.set()
                                continue
                            assert len(seen) < 1024 * 1024
                        (server if incoming is client else client).sendall(data)

        thread = threading.Thread(target=relay, daemon=True)
        thread.start()
        monkeypatch.setenv("PGPASSWORD", parameters["password"])
        monkeypatch.setattr(inventory, "WORKER_SECONDS", 3)
        children = []
        original = inventory.subprocess.Popen

        def record_child(*args, **kwargs):
            child = original(*args, **kwargs)
            children.append(child)
            return child

        monkeypatch.setattr(inventory.subprocess, "Popen", record_child)
        args = SimpleNamespace(
            include_policy=False,
            host="127.0.0.1",
            port=proxy_port,
            database=parameters["dbname"],
            user=parameters["user"],
            output=tmp_path / "must-not-publish.json",
        )
        started = time.monotonic()
        try:
            if frozen:
                run = subprocess.run(
                    [
                        str(frozen),
                        "--host",
                        args.host,
                        "--port",
                        str(args.port),
                        "--database",
                        args.database,
                        "--user",
                        args.user,
                        "--output",
                        str(args.output),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=28,
                )
                assert run.returncode == 1 and "client deadline exceeded" in run.stderr
                assert not run.stdout.strip()
            else:
                with pytest.raises(inventory.InventoryError, match="client deadline"):
                    inventory._run_worker(args)
            assert stalled.is_set(), "Failure must occur after authentication, not during connection setup"
            assert time.monotonic() - started < (28 if frozen else 8)
            assert len(children) == 1 and children[0].poll() is not None
            assert not args.output.exists()
        finally:
            stop.set()
            thread.join(timeout=6)
        assert not thread.is_alive()


@pytest.mark.parametrize("eventually_exits", [False, True])
def test_kill_failure_still_verifies_exit_and_reports_unverified_cleanup(monkeypatch, tmp_path, eventually_exits):
    actions = []

    class Worker:
        returncode = None
        stdout = SimpleNamespace(close=lambda: actions.append("stdout_closed"))
        stderr = SimpleNamespace(close=lambda: actions.append("stderr_closed"))

        def communicate(self, timeout):
            raise subprocess.TimeoutExpired("owned-client", timeout)

        def poll(self):
            return self.returncode

        def kill(self):
            actions.append("kill")
            raise OSError("controlled termination failure")

        def wait(self, timeout):
            assert timeout == 5
            actions.append("wait")
            if eventually_exits:
                self.returncode = 1
            else:
                raise subprocess.TimeoutExpired("owned-client", timeout)

    monkeypatch.setattr(inventory.subprocess, "Popen", lambda *args, **kwargs: Worker())
    args = SimpleNamespace(
        host="127.0.0.1",
        port=1,
        database="synthetic",
        user="synthetic",
        output=tmp_path / "unused.json",
        include_policy=False,
    )
    reason = "client deadline" if eventually_exits else "cleanup could not be verified"
    with pytest.raises(inventory.InventoryError, match=reason):
        inventory._run_worker(args)
    assert actions[:2] == ["kill", "wait"]
    assert (actions[2:] == ["stdout_closed", "stderr_closed"]) is eventually_exits
    assert not args.output.exists()

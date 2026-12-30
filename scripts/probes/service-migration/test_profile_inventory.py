import importlib.util
import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from hashlib import sha256
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("profile_inventory", Path(__file__).with_name("profile_inventory.py"))
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)


def profile(tmp_path, *, config="CREATE TABLE config(key TEXT PRIMARY KEY, value TEXT)"):
    path = tmp_path / "profile.db"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(config)
        db.execute("CREATE TABLE overrides(part_number TEXT PRIMARY KEY, notes TEXT)")
        db.execute("INSERT INTO overrides VALUES ('SYNTHETIC', 'retained business note')")
        db.execute("CREATE TABLE retired_history(id INTEGER PRIMARY KEY, evidence TEXT)")
        db.execute("INSERT INTO retired_history VALUES (1, 'keep this history')")
    return path


def test_metadata_counts_preserve_all_source_bytes_and_do_not_export_business_rows(tmp_path):
    path = profile(tmp_path)
    before = sha256(path.read_bytes()).hexdigest()
    result = inventory.inspect_profile(path)
    assert result["tables"]["overrides"]["rows"] == 1
    assert result["tables"]["jobs"] == {"present": False}
    assert result["otherTables"] == ["retired_history"]
    assert result["configuredBackend"] == {"kind": "sqlite", "liveAuthorityVerified": False}
    assert "retained business note" not in json.dumps(result)
    assert "keep this history" not in json.dumps(result)
    assert sha256(path.read_bytes()).hexdigest() == before


def test_configured_postgres_is_not_live_authority_or_a_connection(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.executemany(
            "INSERT INTO config VALUES (?, ?)",
            [
                ("db_host", "unreachable.invalid"),
                ("db_port", "5432"),
                ("db_name", "synthetic"),
                ("db_user", "PRIVATE_USER"),
                ("db_password", "PRIVATE_PASSWORD"),
                ("db_migration_handoff", "PRIVATE_HANDOFF"),
                ("inventory_observation_origin", "PRIVATE_ORIGIN"),
                ("drawings_path", "//unreachable.invalid/drawings"),
                ("templates_path", "//unreachable.invalid/templates"),
            ],
        )
    result = inventory.inspect_profile(path)
    assert result["configuredBackend"] == {
        "kind": "postgresql",
        "host": "unreachable.invalid",
        "port": 5432,
        "database": "synthetic",
        "liveAuthorityVerified": False,
    }
    assert all(result["retainedMarkersPresent"].values())
    assert "PRIVATE_" not in json.dumps(result)
    assert result["configuredResources"]["drawings_path"] == "//unreachable.invalid/drawings"
    assert result["configuredResources"]["templates_path"] == "//unreachable.invalid/templates"


def test_missing_file_never_creates_a_database(tmp_path):
    path = tmp_path / "absent.db"
    with pytest.raises(FileNotFoundError):
        inventory.inspect_profile(path)
    assert not path.exists()


def test_work_inventory_preserves_source_and_summarizes_without_raw_values(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE print_log(status TEXT COLLATE NOCASE, document_name TEXT)")
        db.executemany(
            "INSERT INTO print_log VALUES (?, 'PRIVATE_DOCUMENT')",
            [(state,) for state in ("queued", "queued", "submitted", "QUEUED", None, "PRIVATE_UNKNOWN")],
        )
        db.execute("CREATE TABLE work_order_items(legacy_state TEXT)")
        db.execute("CREATE TABLE sync_retry(private_evidence TEXT)")
        db.execute("INSERT INTO sync_retry VALUES ('PRIVATE_RETRY')")
    before = path.read_bytes()
    assert "workState" not in inventory.inspect_profile(path)
    result = inventory.inspect_profile(path, include_work=True)
    assert path.read_bytes() == before
    assert "PRIVATE_" not in json.dumps(result)
    assert result["tables"]["sync_retry"]["rows"] == 1
    work = result["workState"]
    state = work["states"]["print_log"]
    assert state["counts"]["queued"] == 2 and state["counts"]["submitted"] == 1
    assert state["nullCount"] == 1 and state["otherCount"] == 2
    assert work["states"]["work_order_items"]["reason"] == "state-column-absent"
    assert work["states"]["rename_queue"]["reason"] == "table-absent"
    assert work["transferReady"] is False and work["automaticReplayAllowed"] is False


@pytest.mark.parametrize("definition", ["status INTEGER", "raw TEXT, status TEXT GENERATED ALWAYS AS (raw) VIRTUAL"])
def test_work_inventory_rejects_unrecognized_state_columns(tmp_path, definition):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(f"CREATE TABLE print_log({definition})")
    with pytest.raises(inventory.InventoryError, match="type reconciliation"):
        inventory.inspect_profile(path, include_work=True)


def test_work_inventory_enforces_deadline_after_aggregates(tmp_path, monkeypatch):
    path = profile(tmp_path)
    clock = 1.0
    monkeypatch.setattr(inventory.time, "monotonic", lambda: clock)
    original = inventory.summarize_work_state

    def expire_after_states(*args, **kwargs):
        nonlocal clock
        result = original(*args, **kwargs)
        clock += inventory.MAX_SECONDS + 1
        return result

    monkeypatch.setattr(inventory, "summarize_work_state", expire_after_states)
    with pytest.raises(inventory.InventoryError, match="deadline"):
        inventory.inspect_profile(path, include_work=True)


@pytest.mark.parametrize(
    ("kind", "state_table", "column", "state"),
    [
        ("work-order-queue", "work_order_items", "handoff_status", "handed_off"),
        ("report-scheduling", "report_run_records", "outcome", "running"),
    ],
)
def test_auxiliary_profiles_use_explicit_schema_without_reading_configuration(
    tmp_path, kind, state_table, column, state
):
    path = tmp_path / "auxiliary.db"
    with closing(sqlite3.connect(path)) as db, db:
        for table in inventory.PROFILE_KINDS[kind]:
            definition = f"{column} TEXT, private_note TEXT" if table == state_table else "private_note TEXT"
            db.execute(f'CREATE TABLE "{table}" ({definition})')
        db.execute(f'INSERT INTO "{state_table}" VALUES (?, ?)', (state, "PRIVATE_RECORD"))
        # The unrelated config schema is deliberately invalid for a main profile.
        db.execute("CREATE TABLE config(password TEXT)")
        db.execute("INSERT INTO config VALUES ('PRIVATE_CREDENTIAL')")
    before = path.read_bytes()
    output = tmp_path / "auxiliary.json"
    run = subprocess.run(
        [
            sys.executable,
            inventory.__file__,
            "--profile",
            str(path),
            "--profile-kind",
            kind,
            "--include-work",
            "--output",
            str(output),
        ],
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert run.returncode == 0, run.stderr
    result = json.loads(output.read_text())
    assert result["profileKind"] == kind
    assert result["configuredBackend"]["kind"] == "not-applicable"
    assert result["configuredResources"] == {} and result["retainedMarkersPresent"] == {}
    assert result["workState"]["states"][state_table]["counts"][state] == 1
    assert "PRIVATE_" not in output.read_text() + run.stdout + run.stderr
    assert path.read_bytes() == before


def test_auxiliary_kind_does_not_accept_incomplete_tables_or_policy_capture(tmp_path):
    path = profile(tmp_path)
    before = path.read_bytes()
    with pytest.raises(inventory.InventoryError, match="auxiliary profile tables"):
        inventory.inspect_profile(path, profile_kind="work-order-queue", include_work=True)
    with pytest.raises(inventory.InventoryError, match="policy capture combination"):
        inventory.inspect_profile(path, profile_kind="report-scheduling", include_policy=True)
    assert path.read_bytes() == before


def test_relative_source_is_rejected(tmp_path):
    with pytest.raises(inventory.InventoryError, match="absolute"):
        inventory.inspect_profile(Path("profile.db"))


@pytest.mark.parametrize("config", ["CREATE TABLE unrelated(x)", "CREATE TABLE config(wrong TEXT)"])
def test_unknown_profile_schema_is_not_initialized(tmp_path, config):
    path = profile(tmp_path, config=config)
    before = path.read_bytes()
    with pytest.raises(inventory.InventoryError, match="missing"):
        inventory.inspect_profile(path)
    assert path.read_bytes() == before


def test_duplicate_configuration_is_not_silently_selected(tmp_path):
    path = profile(tmp_path, config="CREATE TABLE config(key TEXT, value TEXT)")
    with closing(sqlite3.connect(path)) as db, db:
        db.executemany("INSERT INTO config VALUES ('db_host', ?)", [("first.invalid",), ("second.invalid",)])
    with pytest.raises(inventory.InventoryError, match="Duplicate"):
        inventory.inspect_profile(path)


def test_selected_view_is_rejected_instead_of_executed(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE VIEW jobs AS SELECT * FROM retired_history")
    with pytest.raises(inventory.InventoryError, match="ordinary tables"):
        inventory.inspect_profile(path)


@pytest.mark.parametrize(
    "host,port",
    [
        ("host=user password=secret", "5432"),
        ("host.invalid", "0"),
        ("host.invalid", "65536"),
        ("host.invalid", "5432;SELECT"),
    ],
)
def test_unexpected_connection_values_are_not_echoed(tmp_path, host, port):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.executemany("INSERT INTO config VALUES (?, ?)", [("db_host", host), ("db_port", port)])
    with pytest.raises(inventory.InventoryError, match="separate inspection") as error:
        inventory.inspect_profile(path)
    assert host not in str(error.value)


def test_open_mode_is_read_only_even_if_a_future_reader_attempts_a_write(tmp_path, monkeypatch):
    path = profile(tmp_path)
    original = inventory._columns

    def malicious_read(connection, table):
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            connection.execute("INSERT INTO overrides VALUES ('UNWANTED', 'must fail')")
        return original(connection, table)

    monkeypatch.setattr(inventory, "_columns", malicious_read)
    assert inventory.inspect_profile(path)["tables"]["overrides"]["rows"] == 1


def test_bound_expiry_leaves_profile_unchanged(tmp_path, monkeypatch):
    path = profile(tmp_path)
    before = path.read_bytes()
    ticks = iter([0, 11])
    monkeypatch.setattr(inventory.time, "monotonic", lambda: next(ticks, 11))
    with pytest.raises(inventory.InventoryError, match="deadline"):
        inventory.inspect_profile(path)
    assert path.read_bytes() == before


def run_cli(path, output):
    return subprocess.run(
        [sys.executable, inventory.__file__, "--profile", str(path), "--output", str(output)],
        capture_output=True,
        text=True,
        timeout=15,
    )


def test_cli_keeps_private_paths_in_local_result_only(tmp_path):
    path = profile(tmp_path)
    output = tmp_path / "inventory.json"
    result = run_cli(path, output)
    assert result.returncode == 0
    assert json.loads(result.stdout)["serverContacted"] is False
    assert str(tmp_path) not in result.stdout + result.stderr
    assert json.loads(output.read_text())["sourceProfile"] == str(path)


def test_cli_does_not_replace_existing_evidence(tmp_path):
    output = tmp_path / "inventory.json"
    output.write_text("retained previous evidence")
    result = run_cli(tmp_path / "missing.db", output)
    assert result.returncode != 0
    assert output.read_text() == "retained previous evidence"
    assert not (tmp_path / "missing.db").exists()


def test_cli_corrupt_source_has_no_result_or_raw_path_diagnostic(tmp_path):
    path = tmp_path / "private-profile.db"
    path.write_bytes(b"not a SQLite database")
    output = tmp_path / "inventory.json"
    result = run_cli(path, output)
    assert result.returncode != 0
    assert not output.exists()
    assert str(path) not in result.stdout + result.stderr
    assert path.read_bytes() == b"not a SQLite database"


def directory_bytes(directory):
    return {p.name: p.read_bytes() for p in directory.iterdir() if p.is_file()}


def test_closed_wal_profile_preserves_main_and_creates_no_sidecars(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        db.execute("INSERT INTO overrides VALUES ('WAL-ROW', 'retained')")
    before = directory_bytes(tmp_path)
    assert path.read_bytes()[18:20] == b"\x02\x02"
    result = inventory.inspect_profile(path)
    assert result["tables"]["overrides"]["rows"] == 2
    assert result["sourceSha256"] == sha256(path.read_bytes()).hexdigest()
    assert directory_bytes(tmp_path) == before


def test_active_wal_writer_is_rejected_before_sqlite_inspection(tmp_path, monkeypatch):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("INSERT INTO overrides VALUES ('ACTIVE', 'uncommitted')")
        # Windows locks prevent reading SHM bytes while this writer is active.
        # Check names/metadata and main bytes; the reader must never reach SQLite.
        before = {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in tmp_path.iterdir()}
        main_before = path.read_bytes()
        monkeypatch.setattr(
            inventory.sqlite3, "connect", lambda *args, **kwargs: pytest.fail("SQLite source inspection")
        )
        with pytest.raises(inventory.InventoryError, match="open for writing"):
            inventory.inspect_profile(path)
        assert {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in tmp_path.iterdir()} == before
        assert path.read_bytes() == main_before
        db.rollback()


@pytest.mark.parametrize("suffix", ["-wal", "-shm", "-journal"])
def test_retained_journal_is_not_ignored_or_recovered(tmp_path, suffix):
    path = profile(tmp_path)
    Path(str(path) + suffix).write_bytes(b"retained evidence")
    before = directory_bytes(tmp_path)
    with pytest.raises(inventory.InventoryError, match="reconciliation"):
        inventory.inspect_profile(path)
    assert directory_bytes(tmp_path) == before


def test_generated_columns_are_included_in_inventory_and_bound(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE jobs(id INTEGER, derived INTEGER AS (id+1) STORED)")
    columns = inventory.inspect_profile(path)["tables"]["jobs"]["columns"]
    assert columns[1]["name"] == "derived"
    assert columns[1]["hiddenOrGenerated"] == 3
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("DROP TABLE jobs")
        generated = ",".join(f"g{i} INTEGER AS (id+1)" for i in range(128))
        db.execute(f"CREATE TABLE jobs(id INTEGER,{generated})")
    with pytest.raises(inventory.InventoryError, match="too many columns"):
        inventory.inspect_profile(path)


def test_expiry_during_last_count_does_not_return_success(tmp_path, monkeypatch):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE purchase_orders(id INTEGER)")
    clock = [0]
    original = inventory._count_rows

    def final_count(connection, table):
        result = original(connection, table)
        if table == "purchase_orders":
            clock[0] = 11
        return result

    monkeypatch.setattr(inventory.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(inventory, "_count_rows", final_count)
    with pytest.raises(inventory.InventoryError, match="deadline"):
        inventory.inspect_profile(path)


def test_count_uses_interruptible_vm_steps():
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE jobs(id INTEGER)")
        db.executemany("INSERT INTO jobs VALUES (?)", ((i,) for i in range(10000)))
        opcodes = {row[1] for row in db.execute('EXPLAIN SELECT count(1) FROM "jobs"')}
        assert "Count" not in opcodes
        db.set_progress_handler(lambda: 1, 1000)
        with pytest.raises(sqlite3.OperationalError, match="interrupted"):
            inventory._count_rows(db, "jobs")


def test_acquisition_denies_new_writers_and_rename_until_bytes_are_read(tmp_path, monkeypatch):
    path = profile(tmp_path)
    original = inventory.os.fdopen

    def during_acquisition(descriptor, mode):
        with pytest.raises(PermissionError):
            path.open("r+b")
        with pytest.raises(PermissionError):
            path.rename(path.with_suffix(".moved"))
        return original(descriptor, mode)

    monkeypatch.setattr(inventory.os, "fdopen", during_acquisition)
    assert inventory.inspect_profile(path)["tables"]["overrides"]["rows"] == 1


def test_cli_reports_fixed_journal_reason_without_source_paths(tmp_path):
    path = profile(tmp_path)
    Path(str(path) + "-wal").write_bytes(b"retained")
    result = run_cli(path, tmp_path / "inventory.json")
    assert result.returncode == 1
    assert "Retained SQLite journals require separate reconciliation" in result.stderr
    assert str(path) not in result.stderr
    assert not (tmp_path / "inventory.json").exists()

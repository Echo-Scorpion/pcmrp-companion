"""Explicit bounded captures exclude configuration and preserve source bytes."""

import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from hashlib import sha256
from pathlib import Path

import pytest
from policy_capture import capture_policy
from policy_reconciliation import FIELDS
from profile_inventory import InventoryError, inspect_profile
from test_policy_reconciliation import capture


def install_policy(connection, *, postgres=False):
    value = capture("fixture")
    value["tables"]["part_lead_overrides"] = [{"part_number": "TEST-1", "lead_days": 1.5}]
    text_fields = {"part_number", "ticket_type", "print_file", "locate", "notes", "name", "color", "description"}
    for table, fields in FIELDS.items():
        connection.execute(f'DROP TABLE IF EXISTS "{table}"')
        definitions = ",".join(
            f'"{field}" {"text" if field in text_fields else "real" if field == "lead_days" else "integer"}'
            for field in fields
        )
        connection.execute(f'CREATE TABLE "{table}" ({definitions})')
        placeholders = ",".join("%s" if postgres else "?" for _ in fields)
        for row in value["tables"][table]:
            values = tuple(int(row[field]) if isinstance(row[field], bool) else row[field] for field in fields)
            connection.execute(f'INSERT INTO "{table}" VALUES ({placeholders})', values)
    return value


def make_profile(tmp_path):
    path = tmp_path / "policy.db"
    with closing(sqlite3.connect(path)) as connection, connection:
        install_policy(connection)
        connection.execute("CREATE TABLE config(key text,value text)")
        connection.execute("INSERT INTO config VALUES ('db_password','PRIVATE_SECRET')")
    return path


def test_capture_is_opt_in_and_source_bytes_are_unchanged(tmp_path):
    path = make_profile(tmp_path)
    before = sha256(path.read_bytes()).hexdigest()
    assert "policyCapture" not in inspect_profile(path)
    result = inspect_profile(path, include_policy=True)
    assert result["policyCapture"]["tables"]["part_lead_overrides"][0]["lead_days"] == 1.5
    assert result["policyCapture"]["sourceId"] == "sqlite:" + before
    assert "PRIVATE_SECRET" not in json.dumps(result)
    assert sha256(path.read_bytes()).hexdigest() == before
    assert {file.name for file in tmp_path.iterdir()} == {"policy.db"}


@pytest.mark.parametrize(
    "change",
    [
        "ALTER TABLE overrides ADD COLUMN unclassified text",
        "DROP TABLE part_lead_overrides",
        "INSERT INTO part_lead_overrides VALUES (' test-1 ',2.5)",
    ],
)
def test_incomplete_unknown_or_duplicate_policy_is_not_exported(tmp_path, change):
    path = make_profile(tmp_path)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute(change)
    with pytest.raises(InventoryError):
        inspect_profile(path, include_policy=True)


def test_capture_byte_bound(tmp_path, monkeypatch):
    import policy_capture

    path = make_profile(tmp_path)
    monkeypatch.setattr(policy_capture, "MAX_BYTES", 30)
    with pytest.raises(InventoryError, match="byte bound"):
        inspect_profile(path, include_policy=True)


def test_standalone_capture_reports_fixed_failure_without_traceback(tmp_path):
    path = make_profile(tmp_path)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("ALTER TABLE overrides ADD COLUMN private_unknown text")
    output = tmp_path / "result.json"
    run = subprocess.run(
        [
            sys.executable,
            str(Path(__file__).with_name("profile_inventory.py")),
            "--profile",
            str(path),
            "--output",
            str(output),
            "--include-policy",
        ],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert run.returncode == 1 and "explicit reconciliation" in run.stderr
    assert "Traceback" not in run.stderr and str(path) not in run.stderr
    assert not output.exists()


def test_count_mismatch_cannot_be_presented_as_complete_capture():
    with closing(sqlite3.connect(":memory:")) as connection:
        install_policy(connection)
        tables = {
            table: {"present": True, "rows": 2, "columns": [{"name": name} for name in names]}
            for table, names in FIELDS.items()
        }
        with pytest.raises(InventoryError, match="count differs"):
            capture_policy(connection.execute, tables, source_id="fixture")

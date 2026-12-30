"""Legacy archive reads preserve identities and never infer print completion."""

import copy
import json
import sqlite3
from contextlib import closing
from hashlib import sha256

import pytest
from inventory_errors import InventoryError
from legacy_work_capture import TABLE_FIELDS, capture_legacy_work
from pilot_tests.conftest import local_postgres as local_postgres  # noqa: F401
from profile_inventory import inspect_profile
from test_postgres_inventory import source as source  # noqa: F401


def install(connection, *, postgres=False):
    integers = {
        "id",
        "qty_requested",
        "qty_queued",
        "qty_printed",
        "sort_order",
        "staple_enabled",
    }
    for table, fields in TABLE_FIELDS.items():
        columns = ",".join(f'"{field}" {"integer" if field in integers else "text"}' for field in fields)
        connection.execute(f'CREATE TABLE "{table}" ({columns})')
    connection.execute("CREATE TABLE config(key text,value text)")
    connection.execute("INSERT INTO config VALUES ('db_password','PRIVATE_SECRET')")
    placeholder = "%s" if postgres else "?"
    connection.execute(
        f"INSERT INTO work_order_items(work_order_id,handoff_status,description) VALUES ({placeholder},'queued','original')",
        ("original-1",),
    )
    connection.execute(
        "INSERT INTO work_order_print_jobs(job_id,status,work_order_ids) VALUES ('job-1','submitted','[\"original-1\"]')"
    )
    connection.execute(
        "INSERT INTO work_order_audit(id,work_order_id,operation,before_state,after_state) "
        "VALUES (1,'original-1','print','{\"qty\":0}','{\"qty\":1}')"
    )


def profile(tmp_path):
    path = tmp_path / "history.sqlite"
    with closing(sqlite3.connect(path)) as connection, connection:
        install(connection)
    return path


def test_opt_in_capture_preserves_exact_history_and_source_qualified_references(
    tmp_path,
):
    path = profile(tmp_path)
    before = path.read_bytes()
    assert "legacyWorkCapture" not in inspect_profile(path, include_work=True)
    result = inspect_profile(path, include_work_records=True, work_source_id="selected-store")
    capture = result["legacyWorkCapture"]
    source = "selected-store"
    assert capture["readViewId"] == "sqlite:" + sha256(before).hexdigest()
    assert capture["sourceId"] == source
    assert capture["disposition"] == "archive-inactive"
    assert capture["automaticReplayAllowed"] is False
    assert capture["transferReady"] is False
    record = capture["tables"]["work_order_print_jobs"]["records"][0]
    assert record["values"]["status"] == "submitted"
    assert record["references"] == [[source, "work_order_items", "original-1"]]
    raw = {key: value for key, value in record.items() if key != "sha256"}
    assert record["sha256"] == sha256(json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    assert "PRIVATE_SECRET" not in json.dumps(result)
    assert path.read_bytes() == before
    assert {p.name for p in tmp_path.iterdir()} == {"history.sqlite"}


@pytest.mark.parametrize(
    "change",
    [
        "ALTER TABLE work_order_items ADD COLUMN unknown text",
        "INSERT INTO work_order_items(work_order_id) VALUES ('original-1')",
        "UPDATE work_order_print_jobs SET work_order_ids='{}'",
        "UPDATE work_order_print_jobs SET work_order_ids='[true]'",
        "UPDATE work_order_print_jobs SET work_order_ids='[[1]]'",
        "UPDATE work_order_print_jobs SET work_order_ids='invalid'",
        "UPDATE work_order_items SET work_order_id=''",
    ],
)
def test_ambiguous_rows_or_references_fail_instead_of_becoming_empty(tmp_path, change):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute(change)
    with pytest.raises(InventoryError):
        inspect_profile(path, include_work_records=True, work_source_id="selected-store")


@pytest.mark.parametrize("bound,value", [("MAX_ROWS", 2), ("MAX_BYTES", 16), ("MAX_TEXT", 3)])
def test_capture_limits_remain_effective(tmp_path, monkeypatch, bound, value):
    import legacy_work_capture

    path = profile(tmp_path)
    monkeypatch.setattr(legacy_work_capture, bound, value)
    with pytest.raises(InventoryError):
        inspect_profile(path, include_work_records=True, work_source_id="selected-store")


def test_missing_table_is_explicit_and_not_a_claim_of_empty_history(tmp_path):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("DROP TABLE work_order_bundles")
    capture = inspect_profile(path, include_work_records=True, work_source_id="selected-store")["legacyWorkCapture"]
    assert capture["tables"]["work_order_bundles"] == {"present": False}


def test_duplicate_keys_in_separate_sources_do_not_deduplicate(tmp_path):
    path = profile(tmp_path)
    result = inspect_profile(path, include_work_records=True, work_source_id="selected-store")
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.deserialize(path.read_bytes())
        first = capture_legacy_work(
            connection.execute, result["tables"], source_id="source-one", read_view_id="view-one"
        )
        second = capture_legacy_work(
            connection.execute, result["tables"], source_id="source-two", read_view_id="view-one"
        )
    a = first["tables"]["work_order_items"]["records"][0]
    b = second["tables"]["work_order_items"]["records"][0]
    assert a["values"] == b["values"]
    assert a["identity"] != b["identity"] and a["sha256"] != b["sha256"]


def test_identical_sqlite_stores_remain_distinct_and_recapture_identity_is_stable(tmp_path):
    path = profile(tmp_path)
    other = tmp_path / "other.sqlite"
    other.write_bytes(path.read_bytes())
    first = inspect_profile(path, include_work_records=True, work_source_id="store-one")["legacyWorkCapture"]
    second = inspect_profile(other, include_work_records=True, work_source_id="store-two")["legacyWorkCapture"]
    repeated = inspect_profile(path, include_work_records=True, work_source_id="store-one")["legacyWorkCapture"]
    assert first == repeated
    assert first["readViewId"] == second["readViewId"]
    assert first["tables"] != second["tables"]


@pytest.mark.parametrize("membership", [None, "null"])
def test_absent_print_membership_retains_original_row_and_explicit_issue(tmp_path, membership):
    path = profile(tmp_path)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("UPDATE work_order_print_jobs SET work_order_ids=?", (membership,))
    before = path.read_bytes()
    result = inspect_profile(path, include_work_records=True, work_source_id="selected-store")["legacyWorkCapture"]
    job = result["tables"]["work_order_print_jobs"]["records"][0]
    assert job["values"]["work_order_ids"] == membership
    assert job["values"]["status"] == "submitted"
    assert job["referenceIssues"] == ["print-membership-absent"]
    assert job["references"] == []
    assert result["transferReady"] is False
    assert result["automaticReplayAllowed"] is False
    assert path.read_bytes() == before


@pytest.mark.parametrize("source_id", [None, "", " ", "a" * 129])
def test_work_capture_requires_stable_identity_before_reading(tmp_path, source_id):
    from postgres_inventory import inspect_postgres

    with pytest.raises(InventoryError, match="stable source"):
        inspect_profile(tmp_path / "absent", include_work_records=True, work_source_id=source_id)
    with pytest.raises(InventoryError, match="stable source"):
        inspect_postgres(None, include_work_records=True, work_source_id=source_id)


@pytest.mark.parametrize("fault", ["count", "generated", "type", "presence"])
def test_metadata_drift_cannot_be_adopted_as_a_valid_capture(tmp_path, fault):
    path = profile(tmp_path)
    metadata = copy.deepcopy(inspect_profile(path, include_work=True)["tables"])
    table = metadata["work_order_items"]
    if fault == "count":
        table["rows"] += 1
    elif fault == "presence":
        table["present"] = "true"
    elif fault == "generated":
        table["columns"][0]["hiddenOrGenerated"] = 1
    else:
        table["columns"][0]["type"] = "BLOB"
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.deserialize(path.read_bytes())
        with pytest.raises(InventoryError):
            capture_legacy_work(connection.execute, metadata, source_id="source", read_view_id="view-one")


def test_postgres_oversize_is_rejected_before_transferring_rows(tmp_path):
    import legacy_work_capture

    metadata = inspect_profile(profile(tmp_path), include_work=True)["tables"]
    for table in TABLE_FIELDS:
        for column in metadata[table]["columns"]:
            column["type"] = column["type"].lower()
    statements = []

    def query(statement):
        statements.append(statement)
        return [(legacy_work_capture.MAX_BYTES + 1,)]

    with pytest.raises(InventoryError, match="byte bound"):
        capture_legacy_work(query, metadata, source_id="source", read_view_id="view-one", postgres=True)
    assert len(statements) == 1 and "pg_catalog.sum" in statements[0]


@pytest.mark.parametrize("json_column", [False, True])
def test_postgres_rows_and_json_references_use_the_same_read_view(source, json_column):  # noqa: F811
    from postgres_inventory import inspect_postgres
    from psycopg.pq import TransactionStatus

    connection, _ = source
    install(connection, postgres=True)
    if json_column:
        connection.execute(
            "ALTER TABLE work_order_print_jobs ALTER COLUMN work_order_ids TYPE jsonb USING work_order_ids::jsonb"
        )
    assert "legacyWorkCapture" not in inspect_postgres(connection, include_work=True)
    result = inspect_postgres(connection, include_work_records=True, work_source_id="selected-store")
    capture = result["legacyWorkCapture"]
    assert result["readView"]["readOnly"] is True
    assert connection.info.transaction_status == TransactionStatus.IDLE
    job = capture["tables"]["work_order_print_jobs"]["records"][0]
    assert job["references"] == [[capture["sourceId"], "work_order_items", "original-1"]]
    assert job["values"]["status"] == "submitted"
    assert "PRIVATE_SECRET" not in json.dumps(result)
    assert connection.execute("SELECT count(*) FROM work_order_items").fetchone()[0] == 1


def test_postgres_json_types_and_record_identity_survive_new_read_views(source):  # noqa: F811
    from postgres_inventory import inspect_postgres

    connection, _ = source
    install(connection, postgres=True)
    connection.execute(
        "ALTER TABLE work_order_print_jobs ALTER COLUMN work_order_ids TYPE jsonb USING work_order_ids::jsonb"
    )
    connection.execute("UPDATE work_order_print_jobs SET work_order_ids='[1]'::jsonb")

    def capture():
        return inspect_postgres(connection, include_work_records=True, work_source_id="selected-store")[
            "legacyWorkCapture"
        ]

    first = capture()
    connection.execute("UPDATE config SET value='CHANGED_UNRELATED_VALUE'")
    repeated = capture()
    assert first["readViewId"] != repeated["readViewId"]
    assert first["tables"] == repeated["tables"]
    numeric = first["tables"]["work_order_print_jobs"]["records"][0]
    assert numeric["values"]["work_order_ids"] == [1]
    connection.execute("UPDATE work_order_print_jobs SET work_order_ids='[\"1\"]'::jsonb")
    text = capture()["tables"]["work_order_print_jobs"]["records"][0]
    assert text["values"]["work_order_ids"] == ["1"]
    assert numeric["references"] == text["references"]
    assert numeric["identity"] == text["identity"]
    assert numeric["sha256"] != text["sha256"]
    connection.execute("UPDATE work_order_print_jobs SET work_order_ids='[1,\"1\"]'::jsonb")
    with pytest.raises(InventoryError, match="ambiguous duplicate"):
        capture()

    connection.execute("UPDATE work_order_print_jobs SET work_order_ids=NULL")
    absent = capture()["tables"]["work_order_print_jobs"]["records"][0]
    assert absent["values"]["work_order_ids"] is None
    assert absent["referenceIssues"] == ["print-membership-absent"]
    assert absent["sqlNullJsonFields"] == ["work_order_ids"]
    connection.execute("UPDATE work_order_print_jobs SET work_order_ids='null'::jsonb")
    json_null = capture()["tables"]["work_order_print_jobs"]["records"][0]
    assert json_null["values"] == absent["values"]
    assert json_null["referenceIssues"] == absent["referenceIssues"]
    assert json_null["sqlNullJsonFields"] == []
    assert json_null["sha256"] != absent["sha256"]

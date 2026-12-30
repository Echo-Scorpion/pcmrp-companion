"""Compare the application database adapters on isolated, newly created records."""

import sqlite3
from contextlib import closing
from uuid import uuid4

from psycopg.conninfo import make_conninfo

from pcmrp.db import LocalDB
from pcmrp.postgres import PostgresBackend


def exercise(backend, observer):
    # Use a table private to this invocation. No application tables or source files.
    table = "exercise_" + uuid4().hex
    assert backend.execute(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY, amount INTEGER)") == []
    try:
        assert backend.execute(f"INSERT INTO {table} VALUES (?, ?)", (1, 12)) == []
        assert backend.execute(f"INSERT INTO {table} VALUES (?, ?) RETURNING id, amount", (2, 7)) == [
            {"id": 2, "amount": 7}
        ]
        assert observer.execute(f"SELECT count(*) FROM {table}").fetchone() == (2,)
        assert backend.execute(f"UPDATE {table} SET amount = ? WHERE id = ? RETURNING id", (1, 3)) == []
        updated = backend.execute(f"  update {table} SET amount = amount + ? RETURNING id, amount", (4,))
        assert sorted(updated, key=lambda row: row["id"]) == [{"id": 1, "amount": 16}, {"id": 2, "amount": 11}]
        assert backend.execute(f"DELETE FROM {table} WHERE id = ? RETURNING amount", (1,)) == [{"amount": 16}]
        assert backend.execute(f"SELECT id, amount FROM {table} ORDER BY id") == [{"id": 2, "amount": 11}]
        assert backend.execute(f"/* maintenance */ DELETE FROM {table} WHERE id = ?", (2,)) == []
        assert backend.execute(f"SELECT id, amount FROM {table}") == []
        assert observer.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
    finally:
        backend.execute(f"DROP TABLE {table}")


def test_sqlite_preserves_all_returning_rows_and_plain_writes_return_nothing(tmp_path):
    path = str(tmp_path / "detached.sqlite")
    with closing(LocalDB(path)) as db, closing(sqlite3.connect(path)) as observer:
        assert db.path == path
        exercise(db, observer)
        assert not db.conn.in_transaction


def test_sqlite_caller_can_roll_back_a_plain_or_returning_write(tmp_path):
    path = str(tmp_path / "rolled-back.sqlite")
    with closing(LocalDB(path)) as db, closing(sqlite3.connect(path)) as observer:
        db.execute("CREATE TABLE custom_work (amount INTEGER)")
        for statement, expected in (
            ("INSERT INTO custom_work VALUES (1)", []),
            ("INSERT INTO custom_work VALUES (1) RETURNING amount", [{"amount": 1}]),
            ("/* comment */ INSERT INTO custom_work VALUES (1)", []),
        ):
            db.execute("BEGIN")
            assert db.execute(statement) == expected
            assert db.execute("SELECT amount FROM custom_work") == [{"amount": 1}]
            assert observer.execute("SELECT count(*) FROM custom_work").fetchone() == (0,)
            db.conn.rollback()
            assert db.execute("SELECT amount FROM custom_work") == []


def test_postgres_preserves_all_returning_rows_and_plain_writes_return_nothing(
    local_postgres, policy_instance, instance_owner
):
    # The signed runner supplies a fresh local database for this test only.
    conninfo = make_conninfo(local_postgres.conninfo, dbname=f"pcmrp_pilot_{policy_instance.instance_id.hex}")
    with closing(PostgresBackend(conninfo, auto_migrate=False)) as db:
        exercise(db, instance_owner)

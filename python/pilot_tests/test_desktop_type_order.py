"""Use a temporary table inside the repository-owned disposable PostgreSQL cluster."""

from contextlib import nullcontext
from types import SimpleNamespace

import psycopg
import pytest
from psycopg.rows import dict_row

from pcmrp.postgres import PostgresBackend


def test_postgres_reorder_rolls_back_then_rejects_a_stale_view(local_postgres):
    with psycopg.connect(local_postgres.conninfo, hostaddr="127.0.0.1", row_factory=dict_row) as conn:
        conn.execute("""CREATE TEMP TABLE part_types(
            name text PRIMARY KEY, sort_order integer, flag boolean,
            CONSTRAINT stop_middle CHECK (NOT (name='CUT' AND sort_order=2)))""")
        conn.execute("INSERT INTO part_types VALUES ('CUT',1,true),('FORM',2,false),('WELD',3,true)")
        conn.commit()
        # Hold the same private connection so that the table is visible only to this test.
        db = PostgresBackend.__new__(PostgresBackend)
        db._mgr = SimpleNamespace(connection=lambda: nullcontext(conn))
        original = ["CUT", "FORM", "WELD"]
        with pytest.raises(psycopg.errors.CheckViolation):
            db.reorder_part_types(original, ["WELD", "CUT", "FORM"])
        assert conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
        assert [r["name"] for r in db.list_part_types()] == original
        conn.commit()
        db.reorder_part_types(original, original[::-1])
        assert conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
        with pytest.raises(ValueError, match="changed"):
            db.reorder_part_types(original, ["CUT", "WELD", "FORM"])
        assert db.list_part_types() == [
            {"name": "WELD", "sort_order": 1, "flag": True},
            {"name": "FORM", "sort_order": 2, "flag": False},
            {"name": "CUT", "sort_order": 3, "flag": True},
        ]


def test_postgres_silent_refusal_restores_the_whole_order(local_postgres):
    with psycopg.connect(local_postgres.conninfo, hostaddr="127.0.0.1", row_factory=dict_row) as conn:
        conn.execute("CREATE TEMP TABLE part_types(name text PRIMARY KEY, sort_order integer)")
        conn.execute("INSERT INTO part_types VALUES ('CUT',1), ('FORM',2), ('WELD',3)")
        conn.execute("""
            CREATE FUNCTION pg_temp.retain_last() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.sort_order = 3 THEN RETURN NULL; END IF;
                RETURN NEW;
            END; $$
        """)
        conn.execute("""
            CREATE TRIGGER unchanged BEFORE UPDATE ON pg_temp.part_types
            FOR EACH ROW EXECUTE FUNCTION pg_temp.retain_last()
        """)
        conn.commit()
        db = PostgresBackend.__new__(PostgresBackend)
        db._mgr = SimpleNamespace(connection=lambda: nullcontext(conn))
        before = db.list_part_types()
        conn.commit()
        with pytest.raises(RuntimeError, match="order"):
            db.reorder_part_types(["CUT", "FORM", "WELD"], ["FORM", "WELD", "CUT"])
        assert conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
        assert db.list_part_types() == before

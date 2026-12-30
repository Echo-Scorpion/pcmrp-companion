"""Check the deployed history cleanup method with synthetic tables on the local test cluster."""

from contextlib import nullcontext
from datetime import timedelta
from itertools import product
from types import SimpleNamespace

import psycopg
from psycopg.rows import dict_row

from pcmrp.postgres import PostgresBackend


def test_retention_keeps_the_cutoff_and_any_unsettled_observation(local_postgres):
    # PostgreSQL NOW() is stable inside the transaction. This lets us hit both
    # sides and the exact cutoff deterministically, with no sleeping.
    with psycopg.connect(local_postgres.conninfo, hostaddr="127.0.0.1", row_factory=dict_row) as connection:
        database = PostgresBackend.__new__(PostgresBackend)
        database._mgr = SimpleNamespace(connection=lambda: nullcontext(connection))
        connection.execute("SET TIME ZONE 'UTC'")
        connection.execute("""
            CREATE TEMP TABLE inventory_changes(
                id integer PRIMARY KEY, created_at timestamptz NOT NULL)
        """)
        connection.execute("""
            CREATE TEMP TABLE inventory_observation_batches(
                id integer PRIMARY KEY, state text NOT NULL, acknowledged_at text, finished_at text)
        """)
        for lifetime in (0, 1, 90, 366):
            connection.execute("TRUNCATE pg_temp.inventory_changes, pg_temp.inventory_observation_batches")
            now = connection.execute("SELECT NOW() AS anchor").fetchone()["anchor"]
            cutoff = now - timedelta(days=lifetime)
            ages = (-1, 0, 1)
            for offset in ages:
                connection.execute(
                    "INSERT INTO inventory_changes VALUES (%s, %s)", (offset, cutoff + timedelta(seconds=offset))
                )
            expected = set()
            moments = (None, *ages)
            for index, (state, finished, ack) in enumerate(
                product(("pending", "applied", "abandoned"), moments, moments)
            ):
                connection.execute(
                    "INSERT INTO inventory_observation_batches VALUES (%s,%s,%s,%s)",
                    (
                        index,
                        state,
                        *[
                            None if dt is None else (cutoff + timedelta(seconds=dt)).isoformat()
                            for dt in (ack, finished)
                        ],
                    ),
                )
                # A pending batch is never eligible. A completed batch needs
                # acknowledgement. Abandonment can instead expire on finish.
                if state == "pending" or (state == "applied" and ack is None):
                    expected.add(index)
                else:
                    when = ack if ack is not None else finished
                    if when is None or when >= 0:
                        expected.add(index)
            database.prune_inventory_changes(lifetime)
            assert [
                row["id"] for row in connection.execute("SELECT id FROM pg_temp.inventory_changes ORDER BY id")
            ] == [0, 1]
            assert {
                row["id"] for row in connection.execute("SELECT id FROM pg_temp.inventory_observation_batches")
            } == expected

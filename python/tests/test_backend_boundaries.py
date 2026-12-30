"""Exercise real pool acquisition and logging boundaries with synthetic inputs."""

import logging
from contextlib import contextmanager
from types import SimpleNamespace

import psycopg
import pytest

from pcmrp.postgres import PostgresManager


def test_pool_acquisition_retries_the_context_entry(monkeypatch):
    attempts = []
    delays = []
    connection = object()

    @contextmanager
    def acquire():
        attempts.append(True)
        if len(attempts) == 1:
            raise psycopg.OperationalError("Synthetic unavailable pool")
        yield connection

    manager = PostgresManager.__new__(PostgresManager)
    manager._pool = SimpleNamespace(connection=acquire)
    monkeypatch.setattr("pcmrp.postgres.time.sleep", delays.append)
    with manager.connection() as current:
        assert current is connection
    assert len(attempts) == 2
    assert delays == [0.1]


def test_connection_body_failure_is_never_replayed(monkeypatch):
    attempts = []

    @contextmanager
    def acquire():
        attempts.append(True)
        yield object()

    manager = PostgresManager.__new__(PostgresManager)
    manager._pool = SimpleNamespace(connection=acquire)
    monkeypatch.setattr("pcmrp.postgres.time.sleep", lambda _: pytest.fail("Body must not retry"))
    with pytest.raises(psycopg.OperationalError, match="outcome unknown"):
        with manager.connection():
            raise psycopg.OperationalError("Synthetic write outcome unknown")
    assert len(attempts) == 1


def test_pool_logs_do_not_include_uri_credentials(monkeypatch, caplog):
    monkeypatch.setattr("pcmrp.postgres.ConnectionPool", lambda **_: SimpleNamespace(close=lambda: None))
    with caplog.at_level(logging.INFO, logger="pcmrp.postgres"):
        manager = PostgresManager("postgresql://audit:synthetic-secret@localhost/example", auto_migrate=False)
        manager.close()
    assert "synthetic-secret" not in caplog.text

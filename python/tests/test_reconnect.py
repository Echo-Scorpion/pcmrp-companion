"""T22: Test reconnection and PostgreSQL fallback behavior."""

import os
import tempfile

import pytest

from pcmrp.db import LocalDB, create_backend


@pytest.fixture
def db():
    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "test.db")
        _db = LocalDB(db_path)
        yield _db
        _db.close()


class TestTryConnectPostgresNoHost:
    def test_create_backend_sqlite_fallback(self):
        """When given a sqlite path, create_backend returns a SQLite backend."""
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "fallback.db")
            backend = create_backend(path)
            try:
                assert hasattr(backend, "execute")
            finally:
                backend.close()


class TestTryConnectPostgresInvalidHost:
    def test_pg_import_skip_or_fail(self):
        """When psycopg is not available, PostgresBackend import fails gracefully."""
        try:
            # If import succeeds, connection to invalid host should fail
            from psycopg_pool import PoolTimeout

            from pcmrp.postgres import PostgresBackend

            with pytest.raises(PoolTimeout):
                PostgresBackend("postgresql://invalid-host:5432/nonexistent")
        except ImportError:
            # psycopg not installed -- expected in CI
            pytest.skip("psycopg not available")

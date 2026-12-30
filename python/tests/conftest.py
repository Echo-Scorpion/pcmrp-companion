"""Shared pytest configuration and fixtures.

Auto-starts a temporary PostgreSQL instance (via ``pgtest``) when
``PCMRP_PG_TEST_CONNINFO`` is **not** already set, so that the PG test
suites (``test_postgres.py``, ``test_concurrent_access.py``) run without
requiring a system-level database.

If ``PCMRP_PG_TEST_CONNINFO`` is already set (e.g. pointing at a
manually-started server), that value is used as-is and no temporary
instance is created.

Requirements
------------
- ``pip install pgtest``  (manages temp PG instances)
- PostgreSQL binaries on PATH, **or** installed at one of the standard
  locations (auto-detected below).
"""

from __future__ import annotations

import glob
import os
import shutil
import sys

import pytest


@pytest.fixture(autouse=True)
def close_test_handlers(monkeypatch):
    """Release each function's real IPC handlers, including their live timers."""
    from book_builder.main import IPCHandler

    initialize = IPCHandler.__init__
    handlers = []

    def tracked_initialize(handler, *args, **kwargs):
        initialize(handler, *args, **kwargs)
        handlers.append(handler)

    monkeypatch.setattr(IPCHandler, "__init__", tracked_initialize)
    yield
    for handler in reversed(handlers):
        handler.close()


# ---------------------------------------------------------------
# Locate pg_ctl on Windows (standard installer paths)
# ---------------------------------------------------------------


def _find_pg_ctl() -> str | None:
    """Return the path to ``pg_ctl`` or *None* if not found."""
    # 1. Already on PATH?
    found = shutil.which("pg_ctl")
    if found:
        return found

    # 2. Standard Windows install locations
    if sys.platform == "win32":
        pattern = os.path.join(
            os.environ.get("ProgramFiles", r"C:\Program Files"),
            "PostgreSQL",
            "*",
            "bin",
            "pg_ctl.exe",
        )
        candidates = sorted(glob.glob(pattern), reverse=True)  # newest first
        if candidates:
            return candidates[0]

    return None


# ---------------------------------------------------------------
# pytest hook: start temp PG before test collection
# ---------------------------------------------------------------

# Module-level reference so teardown can reach it.
_pgtest_instance = None


def pytest_configure(config):
    """Start a temporary PostgreSQL server if needed.

    Runs before test collection so that the module-level
    ``_pg_available`` checks in ``test_postgres.py`` and
    ``test_concurrent_access.py`` see the env var.
    """
    global _pgtest_instance

    if os.environ.get("PCMRP_PG_TEST_CONNINFO"):
        return  # already configured externally

    pg_ctl = _find_pg_ctl()
    if not pg_ctl:
        return  # no PG binaries -- tests will be skipped as before

    try:
        from pgtest.pgtest import PGTest
    except ImportError:
        return  # pgtest not installed -- tests will be skipped

    try:
        _pgtest_instance = PGTest(pg_ctl=pg_ctl)
        dsn = _pgtest_instance.dsn
        conninfo = f"host={dsn['host']} port={dsn['port']} dbname={dsn['database']} user={dsn['user']}"
        os.environ["PCMRP_PG_TEST_CONNINFO"] = conninfo
    except Exception:
        # If startup fails (e.g. corrupt binaries), let the tests skip.
        _pgtest_instance = None


def pytest_unconfigure(config):
    """Shut down the temporary PostgreSQL server after the session."""
    global _pgtest_instance
    if _pgtest_instance is not None:
        try:
            _pgtest_instance.close()
        except Exception:
            pass
        _pgtest_instance = None
        os.environ.pop("PCMRP_PG_TEST_CONNINFO", None)

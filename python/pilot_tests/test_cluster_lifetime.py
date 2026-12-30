"""An interrupted Windows test must release just its own disposable cluster."""

import multiprocessing
import os
import time
from pathlib import Path

import psycopg
import pytest

from pilot_tests.conftest import _owned_postgres


class _PrivateDirectory:
    def __init__(self, base: Path):
        self.base = base

    def mktemp(self, prefix):
        root = self.base / prefix
        root.mkdir()
        return root


def _interrupt_restarted_client(base):
    with _owned_postgres(_PrivateDirectory(base), kind="service") as cluster:
        # Never abandon an unguarded database, even when checking the old fixture.
        if not multiprocessing.active_children():
            return
        cluster.restart()
        assert cluster.control("status") == 0
        os._exit(73)  # Same abrupt Windows exit used by the test timeout plugin.


@pytest.mark.skipif(os.name != "nt", reason="Windows hard-exit behavior")
@pytest.mark.timeout(300, func_only=True)
def test_abrupt_client_exit_stops_restarted_service_cluster_only(local_postgres, tmp_path):
    other_data = local_postgres.root / "data"
    original = (other_data / "postmaster.pid").read_bytes().splitlines()[:4]
    child = multiprocessing.get_context("spawn").Process(target=_interrupt_restarted_client, args=(tmp_path,))
    child.start()
    child.join(timeout=110)
    assert child.exitcode == 73
    child.close()

    root = tmp_path / "owned-service-postgres"
    deadline = time.monotonic() + 180
    while not (root / "stopped").exists() and time.monotonic() < deadline:
        time.sleep(0.1)
    assert (root / "stopped").is_file()
    assert not (root / "data/postmaster.pid").exists()
    assert (root / "control.log").is_file()
    assert (root / "postgres.log").is_file()
    assert (other_data / "postmaster.pid").read_bytes().splitlines()[:4] == original
    with psycopg.connect(local_postgres.conninfo, hostaddr="127.0.0.1") as connection:
        assert connection.execute("SELECT 1").fetchone() == (1,)

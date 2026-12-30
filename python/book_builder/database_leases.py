"""Bounded sessions; each enrolled adapter owns target and identity validation."""

from contextlib import contextmanager
from typing import Protocol
from uuid import UUID

from psycopg.pq import TransactionStatus
from psycopg_pool import ConnectionPool


class EnrolledDatabase(Protocol):
    instance_id: UUID
    conninfo: str

    def connection_options(self) -> dict: ...
    def validate_connection(self, connection) -> None: ...


def _reset(connection):
    # Service operations use SET LOCAL, but do not let a future session setting
    # contaminate another borrower. RESET restores the startup timeout options.
    connection.autocommit = True
    try:
        # Fixed statements with no parameters can share a single round trip.
        connection.execute("RESET ROLE; RESET ALL", prepare=False)
    finally:
        connection.autocommit = False


class DatabaseLeases:
    def __init__(self, database: EnrolledDatabase):
        self.instance_id = database.instance_id
        self._database = database
        self._pool = ConnectionPool(
            database.conninfo,
            kwargs=database.connection_options(),  # Validate before any contact.
            min_size=1,
            max_size=4,
            max_waiting=8,
            timeout=2,
            max_lifetime=300,
            max_idle=30,
            reconnect_timeout=5,
            num_workers=1,
            check=ConnectionPool.check_connection,
            open=False,
        )

    def __enter__(self):
        self._pool.open()
        return self

    def __exit__(self, *_args):
        self.close()

    def close(self):
        # Current leases close on return; the HTTP owner must first drain work.
        self._pool.close()

    @contextmanager
    def connect(self):
        with self._pool.connection() as connection:
            try:
                if connection.info.transaction_status != TransactionStatus.IDLE:
                    raise ValueError("Runtime requires an idle database lease")
                _reset(connection)
                # A healthy socket is not enrollment proof. Check rights and
                # instance afresh, outside the pool's automatic retry callback.
                self._database.validate_connection(connection)
            except BaseException:
                connection.close()
                raise
            yield connection

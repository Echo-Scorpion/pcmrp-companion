"""Package I/O must not consume the enrolled SQL transaction's idle budget."""

import os
import time
from uuid import uuid4

import psycopg
import pytest
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from psycopg.pq import TransactionStatus

from book_builder.service import database
from book_builder.service.store import Actor, Forbidden, authorize


def test_windows_checkout_preserves_each_enrolled_migration_byte():
    # Schema 4 is still a supported upgrade source. A CRLF checkout must never
    # masquerade as those same immutable bytes under either enrollment.
    files = database.migration_files()
    original = tuple(path.read_bytes() for path in files)
    assert all(b"\n" in data and b"\r" not in data for data in original)
    attributes = files[0].parents[4] / ".gitattributes"
    rules = [line.split() for line in attributes.read_text(encoding="utf-8").splitlines()]
    assert ["python/book_builder/service/migrations/*.sql", "text", "eol=lf"] in rules
    for version in (4, 5):
        receipt = database.schema_digest(version)
        assert receipt == database.schema_digest(version, migration_contents=original)
        for index, content in enumerate(original):
            alternate = list(original)
            alternate[index] = content.replace(b"\n", b"\r\n")
            changed = database.schema_digest(version, migration_contents=tuple(alternate))
            assert (changed != receipt) == (index < version), (version, files[index].name)


def test_schema_paths_follow_the_selected_migration_set(monkeypatch):
    current = database.migration_files()
    original = database.schema_digest(4)
    with monkeypatch.context() as legacy:
        legacy.setattr(database, "MIGRATIONS", database.MIGRATIONS[:4])
        legacy.setattr(database, "SCHEMA_VERSION", 4)
        assert database.migration_files() == current[:4]
        assert database.schema_digest() == original
    assert database.migration_files() == current


def test_schema_digest_reuses_only_paths_and_reads_all_chunks_even_after_a_short_read(tmp_path, monkeypatch):
    paths = database.migration_files()
    assert database.migration_files() is paths
    target = tmp_path / paths[0].name
    target.write_bytes(bytes(range(256)) * 155)
    read = os.read
    sizes = []

    def short_read(fd, size):
        chunk = read(fd, min(size, 997))
        sizes.append(len(chunk))
        return chunk

    with monkeypatch.context() as limited:
        limited.setattr(os, "read", short_read)
        first = database._read_migration(target)
    assert first == target.read_bytes() and len(sizes) > 2 and sizes[-1] == 0
    target.write_bytes(first[:-1] + b"X")
    assert database._read_migration(target) != first


def test_package_digest_delay_precedes_any_enrollment_transaction(service_database, monkeypatch):  # noqa: F811
    digest = database.schema_digest
    observed = []
    with psycopg.connect(service_database.conninfo, **service_database.connection_options()) as connection:
        assert connection.info.transaction_status == TransactionStatus.IDLE

        def delayed_digest():
            observed.append(connection.info.transaction_status)
            time.sleep(6)  # Actual protected package I/O can outlast the unchanged 5-second SQL idle limit.
            return digest()

        monkeypatch.setattr(database, "schema_digest", delayed_digest)
        service_database.validate_connection(connection)
        assert observed == [TransactionStatus.IDLE]
        assert connection.info.transaction_status == TransactionStatus.IDLE
        assert (
            connection.execute("SHOW idle_in_transaction_session_timeout").fetchone()[
                "idle_in_transaction_session_timeout"
            ]
            == "5s"
        )


def test_eligibility_read_stands_alone_and_business_writes_remain_transactional(
    service_database,  # noqa: F811
    monkeypatch,
):
    checked = []
    execute = psycopg.Connection.execute

    def record(connection, sql, *args, **kwargs):
        if isinstance(sql, str) and "companion_service.enrollment" in sql:
            checked.append(connection.autocommit)
        return execute(connection, sql, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record)
    with service_database.pooled() as pool:
        for _ in range(2):
            with pool.connect() as connection:
                assert connection.info.transaction_status == TransactionStatus.IDLE
                assert connection.autocommit is False
                connection.execute("SELECT 1")
                assert connection.info.transaction_status == TransactionStatus.INTRANS
                connection.rollback()
    assert checked == [True, True]


def test_checkout_combines_checks_but_still_rejects_an_equal_length_package_change(
    service_database,  # noqa: F811
    monkeypatch,
    tmp_path,
):
    paths = []
    for sql in database.migration_files():
        copy = tmp_path / sql.name
        copy.write_bytes(sql.read_bytes())
        paths.append(copy)
    monkeypatch.setattr(database, "migration_files", lambda: tuple(paths))
    execute = psycopg.Connection.execute
    statements = []

    def record(connection, sql, *args, **kwargs):
        if isinstance(sql, str):
            statements.append(sql)
        return execute(connection, sql, *args, **kwargs)

    monkeypatch.setattr(psycopg.Connection, "execute", record)
    with service_database.pooled() as pool:
        with pool.connect():
            pass
        statements.clear()
        with pool.connect():
            pass
        assert len([s for s in statements if "RESET" in s]) == 1
        assert len([s for s in statements if "pg_roles" in s or "service.enrollment" in s]) == 1
        first = paths[0]
        before = first.stat()
        first.write_bytes(b"X" + first.read_bytes()[1:])
        os.utime(first, ns=(before.st_atime_ns, before.st_mtime_ns))
        with pytest.raises(database.EnrollmentMismatch):
            with pool.connect():
                pytest.fail("Changed service package admitted")


def test_actor_and_session_authorized_by_one_statement(service_database, monkeypatch):  # noqa: F811

    statements = []
    execute = psycopg.Connection.execute

    def record(connection, sql, *args, **kwargs):
        statements.append(sql)
        return execute(connection, sql, *args, **kwargs)

    with service_database.connect() as conn:
        monkeypatch.setattr(psycopg.Connection, "execute", record)
        with pytest.raises(Forbidden, match="session expired"):
            authorize(conn, Actor("S-1-5-21-1-2-3-1001", uuid4(), "0" * 64))
        # The enrolled view covers both employee and company sign-ins and
        # applies the current policy. A raw table check would miss one path.
        assert len(statements) == 1
        statement = statements[0]
        assert "companion_service.principals" in statement
        assert "companion_service.live_sessions" in statement
        assert "e.sid=p.sid" in statement and "e.digest=%s" in statement

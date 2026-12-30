"""Inventory one explicitly selected PostgreSQL source without app initialization.

By default only schema metadata and selected table counts are returned.
--include-policy explicitly adds private values from three policy tables;
configuration, credentials and unrelated business rows remain excluded. Neither
mode migrates data, establishes authority or reconciles pending work. Credentials
use existing libpq authentication; never put passwords on the command line.
--include-work adds fixed legacy history counts and queue-state aggregates;
stored labels are not print-completion receipts or authority to replay work.
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import psycopg
from profile_inventory import CORE_TABLES, InventoryError
from psycopg import sql
from psycopg.pq import TransactionStatus
from work_state_inventory import WORK_TABLES, summarize_work_state

MAX_SECONDS = 10
MAX_OBJECTS = 256
MAX_COLUMNS = 128
WORKER_SECONDS = 20
OPTIONS = (
    "-c default_transaction_read_only=on -c search_path=pg_catalog "
    "-c statement_timeout=2000 -c lock_timeout=500 "
    "-c idle_in_transaction_session_timeout=10000 -c transaction_timeout=10000"
)


def _query(connection, deadline, statement, parameters=None):
    remaining = int((deadline - time.monotonic()) * 1000)
    if remaining <= 0:
        raise InventoryError("PostgreSQL inventory deadline exceeded")
    connection.execute(f"SET LOCAL statement_timeout = {min(remaining, 2000)}")
    return connection.execute(statement, parameters)


def _count_rows(connection, deadline, table):
    if table not in CORE_TABLES + WORK_TABLES:
        raise InventoryError("Unexpected inventory table")
    return _query(
        connection,
        deadline,
        sql.SQL("SELECT pg_catalog.count(*) FROM ONLY public.{}").format(sql.Identifier(table)),
    ).fetchone()[0]


def inspect_postgres(
    connection, *, include_policy=False, include_work=False, include_work_records=False, work_source_id=None
) -> dict:
    """Use an idle autocommit connection; always roll back our read transaction."""
    if include_work_records and (
        not isinstance(work_source_id, str) or not work_source_id.strip() or len(work_source_id) > 128
    ):
        raise InventoryError("Work-order capture requires an explicit stable source identity")
    if not connection.autocommit or connection.info.transaction_status != TransactionStatus.IDLE:
        raise InventoryError("Inventory requires a dedicated idle autocommit connection")
    if connection.info.server_version < 170000:
        raise InventoryError("Inventory requires PostgreSQL 17 or newer")
    deadline = time.monotonic() + MAX_SECONDS
    connection.execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    try:
        connection.execute("SET LOCAL search_path = pg_catalog")
        connection.execute("SET LOCAL lock_timeout = 500")
        connection.execute("SET LOCAL idle_in_transaction_session_timeout = 10000")
        connection.execute("SET LOCAL transaction_timeout = 10000")
        connection.execute("SET LOCAL row_security = off")
        read_only, isolation = _query(
            connection,
            deadline,
            "SELECT pg_catalog.current_setting('transaction_read_only'), "
            "pg_catalog.current_setting('transaction_isolation')",
        ).fetchone()
        if (read_only, isolation) != ("on", "repeatable read"):
            raise InventoryError("Read transaction characteristics were not established")
        database, address, port, snapshot = _query(
            connection,
            deadline,
            "SELECT pg_catalog.current_database(), pg_catalog.inet_server_addr()::text, "
            "pg_catalog.inet_server_port(), pg_catalog.pg_current_snapshot()::text",
        ).fetchone()
        objects = _query(
            connection,
            deadline,
            "SELECT c.oid, c.relname, c.relkind, c.relrowsecurity, c.relispartition, a.amname "
            "FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace "
            "LEFT JOIN pg_catalog.pg_am a ON a.oid=c.relam "
            "WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S') "
            "ORDER BY c.relname LIMIT 257",
        ).fetchall()
        if len(objects) > MAX_OBJECTS:
            raise InventoryError("Source schema exceeds the inventory bound")
        by_name = {row[1]: row for row in objects}
        if not {"overrides", "part_types"}.issubset(by_name):
            raise InventoryError("Required Companion tables are missing")
        include_work = include_work or include_work_records
        selected_tables = CORE_TABLES + (WORK_TABLES if include_work else ())
        selected = [name for name in selected_tables if name in by_name]
        for table in selected:
            _, _, kind, rls, partition, access_method = by_name[table]
            if kind != "r" or rls or partition or access_method != "heap":
                raise InventoryError("Selected source objects must be ordinary unrestricted heap tables")
        # Lock together in stable order, then verify the names still resolve to
        # the observed OIDs. Locks prevent concurrent replacement until rollback.
        _query(
            connection,
            deadline,
            sql.SQL("LOCK TABLE {} IN ACCESS SHARE MODE").format(
                sql.SQL(", ").join(sql.SQL("ONLY public.{}").format(sql.Identifier(name)) for name in sorted(selected))
            ),
        )
        inventory = {}
        for table in selected_tables:
            if table not in by_name:
                inventory[table] = {"present": False}
                continue
            oid = by_name[table][0]
            resolved = _query(
                connection,
                deadline,
                "SELECT pg_catalog.to_regclass(%s)::oid",
                (f"public.{table}",),
            ).fetchone()[0]
            if resolved != oid:
                raise InventoryError("Source schema changed during inventory admission")
            inherited = _query(
                connection,
                deadline,
                "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE inhparent=%s OR inhrelid=%s)",
                (oid, oid),
            ).fetchone()[0]
            if inherited:
                raise InventoryError("Inherited source tables require separate reconciliation")
            columns = _query(
                connection,
                deadline,
                "SELECT attname, pg_catalog.format_type(atttypid,atttypmod), attnotnull, attidentity, attgenerated "
                "FROM pg_catalog.pg_attribute WHERE attrelid=%s AND attnum>0 AND NOT attisdropped "
                "ORDER BY attnum LIMIT 129",
                (oid,),
            ).fetchall()
            if len(columns) > MAX_COLUMNS:
                raise InventoryError("Source table has too many columns")
            inventory[table] = {
                "present": True,
                "rows": _count_rows(connection, deadline, table),
                "columns": [
                    {
                        "name": name,
                        "type": kind,
                        "notNull": not_null,
                        "identity": identity,
                        "generated": generated,
                    }
                    for name, kind, not_null, identity, generated in columns
                ],
            }
        if time.monotonic() >= deadline:
            raise InventoryError("PostgreSQL inventory deadline exceeded")
        result = {
            "schema": "companion-postgres-inventory-1",
            "observedAtUtc": datetime.now(UTC).isoformat(),
            "source": {
                "database": database,
                "address": address,
                "port": port,
                "serverVersion": connection.info.server_version,
            },
            "readView": {
                "readOnly": True,
                "isolation": isolation,
                "snapshot": snapshot,
            },
            "tables": inventory,
            "otherObjects": [{"name": row[1], "kind": row[2]} for row in objects if row[1] not in selected_tables],
            "scope": "Selected metadata/counts only; no application initialization, credentials or business-row export",
            "limitation": "Read view is not an exported/reusable snapshot, migration, source-authority or provenance acceptance",
        }
        if include_policy:
            from policy_capture import capture_policy

            identity = hashlib.sha256(json.dumps([database, address, port, snapshot]).encode()).hexdigest()
            result["policyCapture"] = capture_policy(
                lambda statement: _query(connection, deadline, statement),
                inventory,
                source_id="postgres:" + identity,
                postgres=True,
            )
            result["scope"] = "Selected metadata and policy values only; no credentials or application initialization"
            if time.monotonic() >= deadline:
                raise InventoryError("PostgreSQL inventory deadline exceeded")
        if include_work:
            result["workState"] = summarize_work_state(
                lambda statement: _query(connection, deadline, statement),
                inventory,
                postgres=True,
            )
            if time.monotonic() >= deadline:
                raise InventoryError("PostgreSQL inventory deadline exceeded")
        if include_work_records:
            from legacy_work_capture import capture_legacy_work

            identity = hashlib.sha256(json.dumps([database, address, port, snapshot]).encode()).hexdigest()
            result["legacyWorkCapture"] = capture_legacy_work(
                lambda statement: _query(connection, deadline, statement),
                inventory,
                source_id=work_source_id,
                read_view_id="postgres:" + identity,
                postgres=True,
            )
            result["scope"] = (
                "Selected metadata and explicitly selected records; no credentials or application initialization"
            )
            if time.monotonic() >= deadline:
                raise InventoryError("PostgreSQL inventory deadline exceeded")
        return result
    finally:
        connection.execute("ROLLBACK")


def _connect_and_inspect(args):
    # Explicit fields prevent ambient libpq target selection. Authentication
    # may use an existing password provider; it is not returned or logged.
    with psycopg.connect(
        host=str(args.host),
        hostaddr=str(args.host),
        port=args.port,
        dbname=args.database,
        user=args.user,
        autocommit=True,
        connect_timeout=5,
        application_name="pcmrp-read-only-inventory",
        options=OPTIONS,
        sslmode="disable" if args.host.is_loopback else "require",
    ) as connection:
        return inspect_postgres(
            connection,
            include_policy=args.include_policy,
            include_work=args.include_work,
            include_work_records=getattr(args, "include_work_records", False),
            work_source_id=getattr(args, "work_source_id", None),
        )


def _run_worker(args):
    """Own one client process through all network waits, including rollback."""
    entry = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, str(Path(__file__).resolve())]
    command = entry + [
        "--worker",
        "--host",
        str(args.host),
        "--port",
        str(args.port),
        "--database",
        args.database,
        "--user",
        args.user,
        "--output",
        str(args.output),
    ]
    if args.include_policy:
        command.append("--include-policy")
    if getattr(args, "include_work", False):
        command.append("--include-work")
    if getattr(args, "include_work_records", False):
        command.append("--include-work-records")
        command.extend(["--work-source-id", getattr(args, "work_source_id", None) or ""])
    worker = subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    try:
        try:
            stdout, _ = worker.communicate(timeout=WORKER_SECONDS)
        except subprocess.TimeoutExpired:
            raise InventoryError("PostgreSQL inventory client deadline exceeded") from None
        if worker.returncode != 0:
            raise InventoryError("PostgreSQL inventory authentication or read admission failed")
        result = json.loads(stdout)
        maximum = (
            64 * 1024 * 1024
            if getattr(args, "include_work_records", False)
            else (32 * 1024 * 1024 if args.include_policy else 1024 * 1024)
        )
        if result.get("schema") != "companion-postgres-inventory-1" or len(stdout) > maximum:
            raise InventoryError("Inventory worker result was not admitted")
        return result
    finally:
        try:
            if worker.poll() is None:
                try:
                    worker.kill()
                except OSError:
                    pass  # Still verify exit; a kill error does not prove exit.
                try:
                    worker.wait(timeout=5)
                except (OSError, subprocess.TimeoutExpired):
                    raise InventoryError("Inventory worker cleanup could not be verified") from None
        finally:
            if worker.poll() is not None:
                worker.stdout.close()
                worker.stderr.close()
            # If exit is unverified, communicate's Windows reader threads may
            # still hold pipe locks. Closing their buffered handles here could
            # itself wait indefinitely; report the retained process instead.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=ipaddress.ip_address)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--database", required=True)
    parser.add_argument("--user", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument(
        "--include-policy",
        action="store_true",
        help="Capture selected private policy values explicitly",
    )
    parser.add_argument(
        "--include-work",
        action="store_true",
        help="Include fixed history counts and queue-state aggregates",
    )
    parser.add_argument(
        "--include-work-records",
        action="store_true",
        help="Capture private inactive work-order history explicitly",
    )
    parser.add_argument("--work-source-id", help="Stable selected-store identity required with work records")
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or any(
        not re.fullmatch(r"[A-Za-z0-9_-]{1,63}", value) for value in (args.database, args.user)
    ):
        parser.error("An explicit single database target is required")
    if not args.output.is_absolute() or args.output.suffix != ".json" or args.output.exists():
        parser.error("Output must be a fresh absolute JSON path")
    try:
        if args.worker:
            print(json.dumps(_connect_and_inspect(args)))
            return  # Only the parent may publish an admitted inventory file.
        result = _run_worker(args)
        with args.output.open("x", encoding="utf-8") as output:
            json.dump(result, output, ensure_ascii=True, indent=2)
            output.write("\n")
    except InventoryError as error:
        parser.exit(1, f"PostgreSQL inventory did not complete: {error}.\n")
    except (psycopg.Error, OSError, ValueError):
        parser.exit(
            1,
            "PostgreSQL inventory did not complete; authentication, read admission or local output failed.\n",
        )
    print(
        json.dumps(
            {
                "completed": True,
                "schema": result["schema"],
                "readOnly": True,
                "migrationPerformed": False,
            }
        )
    )


if __name__ == "__main__":
    main()

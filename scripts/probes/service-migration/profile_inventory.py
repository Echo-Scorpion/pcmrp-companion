"""Read an explicitly selected Companion SQLite profile without starting the app.

This is an inventory, not a migration or a determination of the live authority.
It never connects to the configured server or opens configured resource paths.
Private results belong outside version control. The default selects no business
rows; --include-policy explicitly adds values from three policy tables. Password
and configuration-user values remain excluded. --include-work adds fixed legacy
history counts and queue-state aggregates without individual records. An existing app may have fallen
back to SQLite even when the profile contains a PostgreSQL target; confirm that
separately.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import stat
import time
from contextlib import closing
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path

from inventory_errors import InventoryError as InventoryError
from work_state_inventory import WORK_TABLES, summarize_work_state

CORE_TABLES = (
    "overrides",
    "part_types",
    "part_lead_overrides",
    "jobs",
    "job_transitions",
    "inventory_changes",
    "inventory_observation_batches",
    "schedule_orders",
    "purchase_orders",
)
PROFILE_KINDS = {
    "companion": CORE_TABLES,
    "work-order-queue": (
        "work_order_items",
        "work_order_bundles",
        "work_order_audit",
        "work_order_print_jobs",
    ),
    "report-scheduling": (
        "report_schedules",
        "report_run_records",
        "report_schedule_audit",
    ),
}
TARGET_KEYS = ("db_host", "db_port", "db_name")
RESOURCE_KEYS = (
    "pcmrp_path",
    "snapshot_path",
    "output_path",
    "drawings_path",
    "templates_path",
)
SELECTED_KEYS = TARGET_KEYS + RESOURCE_KEYS + ("db_migration_handoff", "inventory_observation_origin")
MAX_SECONDS = 10
MAX_PROFILE_BYTES = 64 * 1024 * 1024


def _ordinary_file(path: Path) -> Path:
    if not path.is_absolute():
        raise InventoryError("An explicit absolute profile path is required")
    for item in (path, *path.parents):
        metadata = item.lstat()
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
            raise InventoryError("Profile paths must not traverse links or reparse points")
    if not path.is_file():
        raise InventoryError("The selected profile is not a file")
    return path


def _columns(connection, table):
    rows = connection.execute("SELECT name, type, pk, hidden FROM pragma_table_xinfo(?) LIMIT 129", (table,)).fetchall()
    if len(rows) > 128:
        raise InventoryError("Profile table has too many columns")
    return [
        {
            "name": row[0],
            "type": row[1],
            "primaryKeyPosition": row[2],
            "hiddenOrGenerated": row[3],
        }
        for row in rows
    ]


def _snapshot(profile):
    """Deny writers/deletion while bounded source bytes enter private memory.

    Never open the source through SQLite: mode=ro can create WAL/SHM sidecars.
    Existing journals require separate reconciliation, never a checkpoint by
    this reader. The original source, including its WAL header, is unchanged.
    """
    if os.name != "nt":
        raise InventoryError("Quiescent profile acquisition requires Windows")
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    kernel.GetFinalPathNameByHandleW.argtypes = [
        wintypes.HANDLE,
        wintypes.LPWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
    ]
    kernel.GetFinalPathNameByHandleW.restype = wintypes.DWORD
    # GENERIC_READ, FILE_SHARE_READ (no write/delete), OPEN_EXISTING,
    # FILE_FLAG_OPEN_REPARSE_POINT; non-inheritable handle.
    handle = kernel.CreateFileW(str(profile), 0x80000000, 1, None, 3, 0x00200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise InventoryError("Profile is unavailable or still open for writing")
    try:
        resolved = ctypes.create_unicode_buffer(32768)
        length = kernel.GetFinalPathNameByHandleW(handle, resolved, len(resolved), 0)
        if (
            not 0 < length < len(resolved)
            or resolved.value.removeprefix("\\\\?\\").casefold() != str(profile).casefold()
        ):
            raise InventoryError("Opened profile differs from the selected ordinary path")
        if any(os.path.lexists(str(profile) + suffix) for suffix in ("-wal", "-shm", "-journal")):
            raise InventoryError("Retained SQLite journals require separate reconciliation")
        descriptor = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
        handle = None  # Descriptor owns CloseHandle from this point onward.
        with os.fdopen(descriptor, "rb") as source:
            metadata = os.fstat(source.fileno())
            if (
                not stat.S_ISREG(metadata.st_mode)
                or metadata.st_nlink != 1
                or not 100 <= metadata.st_size <= MAX_PROFILE_BYTES
            ):
                raise InventoryError("Profile type or size exceeds the acquisition contract")
            content = source.read(MAX_PROFILE_BYTES + 1)
            if len(content) != metadata.st_size:
                raise InventoryError("Profile changed during acquisition")
    finally:
        if handle is not None:
            kernel.CloseHandle(handle)
    if content[:16] != b"SQLite format 3\x00" or content[18:20] not in (
        b"\x01\x01",
        b"\x02\x02",
    ):
        raise InventoryError("Profile header is unsupported")
    digest = sha256(content).hexdigest()
    # Documented SQLite deserialize() adaptation of the private WAL-mode image;
    # the source was acquired quiescent and is never opened by SQLite.
    return content[:18] + b"\x01\x01" + content[20:], digest


def _count_rows(connection, table):
    # count(1) uses aggregation steps instead of count(*)'s non-interruptible
    # optimized opcode. The progress budget is checked during those steps.
    if table not in CORE_TABLES + WORK_TABLES:
        raise InventoryError("Unexpected inventory table")
    return connection.execute(f'SELECT count(1) FROM "{table}"').fetchone()[0]


def _target(values):
    host = values.get("db_host", "")
    if not host:
        return {"kind": "sqlite", "liveAuthorityVerified": False}
    port = values.get("db_port") or "5432"
    database = values.get("db_name") or "pcmrp"
    if (
        not re.fullmatch(r"[A-Za-z0-9.:-]{1,253}", host)
        or not re.fullmatch(r"[0-9]{1,5}", port)
        or not 1 <= int(port) <= 65535
        or not re.fullmatch(r"[A-Za-z0-9_-]{1,63}", database)
    ):
        raise InventoryError("Configured PostgreSQL target needs separate inspection")
    return {
        "kind": "postgresql",
        "host": host,
        "port": int(port),
        "database": database,
        "liveAuthorityVerified": False,
    }


def inspect_profile(
    profile: Path,
    *,
    include_policy=False,
    include_work=False,
    include_work_records=False,
    work_source_id=None,
    profile_kind="companion",
) -> dict:
    """One read-only memory transaction; SQLite never opens the original source."""
    if profile_kind not in PROFILE_KINDS or (profile_kind != "companion" and include_policy):
        raise InventoryError("Unsupported profile kind or policy capture combination")
    if include_work_records and profile_kind == "report-scheduling":
        raise InventoryError("Work-order capture does not inspect report-scheduling profiles")
    if include_work_records and (
        not isinstance(work_source_id, str) or not work_source_id.strip() or len(work_source_id) > 128
    ):
        raise InventoryError("Work-order capture requires an explicit stable source identity")
    include_work = include_work or include_work_records
    companion = profile_kind == "companion"
    profile = _ordinary_file(profile)
    content, source_digest = _snapshot(profile)
    deadline = time.monotonic() + MAX_SECONDS
    with closing(sqlite3.connect(":memory:", isolation_level=None)) as connection:
        connection.deserialize(content)
        connection.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
        connection.execute("PRAGMA query_only=ON")
        connection.execute("PRAGMA trusted_schema=OFF")
        connection.execute("BEGIN")
        try:
            objects = connection.execute(
                "SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 257"
            ).fetchall()
            if len(objects) > 256:
                raise InventoryError("Profile schema exceeds the inventory bound")
            tables = {name: ddl for name, kind, ddl in objects if kind == "table"}
            selected_tables = tuple(dict.fromkeys(PROFILE_KINDS[profile_kind] + (WORK_TABLES if include_work else ())))
            selected = (("config",) if companion else ()) + selected_tables
            for name, kind, ddl in objects:
                if name in selected and (
                    kind != "table" or not ddl or not re.match(r"CREATE\s+TABLE\b", ddl, re.IGNORECASE)
                ):
                    raise InventoryError("Selected profile objects must be ordinary tables")
            if companion and "config" not in tables:
                raise InventoryError("Companion configuration table is missing")
            if not companion and not set(PROFILE_KINDS[profile_kind]).issubset(tables):
                raise InventoryError("Selected auxiliary profile tables are missing")
            if companion and not {"key", "value"}.issubset(
                {column["name"] for column in _columns(connection, "config")}
            ):
                raise InventoryError("Companion configuration columns are missing")
            placeholders = ",".join("?" for _ in SELECTED_KEYS)
            # The opaque handoff/origin values are deliberately not retrieved.
            rows = (
                connection.execute(
                    f"SELECT key, CASE WHEN key IN ('db_migration_handoff','inventory_observation_origin') "
                    f"THEN NULL ELSE value END FROM config WHERE key IN ({placeholders}) LIMIT 33",
                    SELECTED_KEYS,
                ).fetchall()
                if companion
                else []
            )
            values = {}
            present = set()
            for key, value in rows:
                if key in present:
                    raise InventoryError("Duplicate selected configuration keys require reconciliation")
                present.add(key)
                if key not in ("db_migration_handoff", "inventory_observation_origin"):
                    if not isinstance(value, str) or len(value) > 4096 or "\x00" in value:
                        raise InventoryError("Selected configuration exceeds the inventory contract")
                    values[key] = value
            inventory = {}
            for table in selected_tables:
                if time.monotonic() >= deadline:
                    raise InventoryError("Profile inventory deadline exceeded")
                if table not in tables:
                    inventory[table] = {"present": False}
                    continue
                count = _count_rows(connection, table)
                inventory[table] = {
                    "present": True,
                    "rows": count,
                    "columns": _columns(connection, table),
                }
            if time.monotonic() >= deadline:
                raise InventoryError("Profile inventory deadline exceeded")
            result = {
                "schema": "companion-profile-inventory-1",
                "observedAtUtc": datetime.now(UTC).isoformat(),
                "sourceProfile": str(profile),
                "sourceSha256": source_digest,
                "profileKind": profile_kind,
                "configuredBackend": _target(values)
                if companion
                else {"kind": "not-applicable", "liveAuthorityVerified": False},
                "configuredResources": {key: values[key] for key in RESOURCE_KEYS if key in values},
                "retainedMarkersPresent": {
                    key: key in present for key in ("db_migration_handoff", "inventory_observation_origin") if companion
                },
                "tables": inventory,
                "otherTables": sorted(set(tables) - set(selected)),
                "scope": "Local selected metadata/counts only; no credentials, business rows, server or resource access",
                "limitation": "Configured target is not proof of active authority; no migration or provenance acceptance",
            }
            if include_policy:
                from policy_capture import capture_policy

                result["policyCapture"] = capture_policy(
                    lambda query: connection.execute(query),
                    inventory,
                    source_id="sqlite:" + source_digest,
                )
                result["scope"] = "Selected metadata and policy values only; no credentials, server or resource access"
                if time.monotonic() >= deadline:
                    raise InventoryError("Profile inventory deadline exceeded")
            if include_work:
                result["workState"] = summarize_work_state(connection.execute, inventory)
                if time.monotonic() >= deadline:
                    raise InventoryError("Profile inventory deadline exceeded")
            if include_work_records:
                from legacy_work_capture import capture_legacy_work

                result["legacyWorkCapture"] = capture_legacy_work(
                    connection.execute, inventory, source_id=work_source_id, read_view_id="sqlite:" + source_digest
                )
                result["scope"] = "Selected metadata and explicitly selected records; no credentials or resource access"
                if time.monotonic() >= deadline:
                    raise InventoryError("Profile inventory deadline exceeded")
            return result
        finally:
            connection.execute("ROLLBACK")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--profile-kind", choices=PROFILE_KINDS, default="companion")
    parser.add_argument("--output", type=Path, required=True)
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
    args = parser.parse_args()
    if not args.output.is_absolute() or args.output.suffix != ".json" or args.output.exists():
        parser.error("Output must be a fresh absolute JSON path")
    try:
        result = inspect_profile(
            args.profile,
            include_policy=args.include_policy,
            include_work=args.include_work,
            include_work_records=args.include_work_records,
            work_source_id=args.work_source_id,
            profile_kind=args.profile_kind,
        )
        with args.output.open("x", encoding="utf-8") as stream:
            json.dump(result, stream, indent=2, ensure_ascii=True)
            stream.write("\n")
    except InventoryError as error:
        # InventoryError messages are fixed, credential/path-free contract facts.
        parser.exit(
            1,
            f"Profile inventory did not complete: {error}. No source change or server access attempted.\n",
        )
    except (sqlite3.Error, OSError):
        # Never display raw exceptions that may contain paths/configuration.
        parser.exit(
            1,
            "Profile inventory did not complete; no source changes or server access were attempted.\n",
        )
    print(
        json.dumps(
            {
                "completed": True,
                "schema": result["schema"],
                "configuredBackend": result["configuredBackend"]["kind"],
                "liveAuthorityVerified": False,
                "serverContacted": False,
            }
        )
    )


if __name__ == "__main__":
    main()

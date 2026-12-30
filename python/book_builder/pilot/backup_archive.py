"""Bounded synthetic data archives; no service control or operational connections.

The host caller owns admission, enrollment, tool provenance and process lifetime.
Only its retained manifest hash authorizes a transferred archive. A restore always
creates a new instance; this module cannot select an existing destination.
"""

import json
import os
import re
import secrets
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from .enrollment_files import ordinary, read_bytes, unique_object
from .schema import RuntimeDatabase, area_digest, create_synthetic_instance, migration_digest, prepare_area_schema

TABLES = (
    "principals",
    "principal_audit",
    "state",
    "commands",
    "versions",
    "events",
    "audit",
    "reports",
    "report_history",
    "report_retries",
    "report_artifacts",
)
AREA_TABLES = (*TABLES, "area_trial", "area_journal")
VERSION = "17.11"
ARCHIVE_LIMIT = 16 * 1024 * 1024
INVENTORY_LIMIT = 32 * 1024 * 1024
ROW_LIMIT = 10000
ARTIFACT_LIMIT = 128
_DIGEST = re.compile(r"[0-9a-f]{64}\Z")
_CONNECTION_KEYS = {"host", "port", "dbname", "user", "password", "connect_timeout", "sslmode"}


def _json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def _write_new(path, content):
    with path.open("xb") as output:
        output.write(content)
        output.flush()
        os.fsync(output.fileno())


def _connection(conninfo):
    target = conninfo_to_dict(conninfo)
    if (
        set(target) != _CONNECTION_KEYS
        or target["host"] != "127.0.0.1"
        or target["sslmode"] != "disable"
        or target["connect_timeout"] != "5"
        or not target["port"].isdigit()
        or not 1 <= int(target["port"]) <= 65535
        or len(target["password"]) < 32
    ):
        raise ValueError("Synthetic backup requires an explicit private connection")
    return target


class BackupToolError(ValueError):
    """Credential-safe failure facts for the host's retained operation evidence."""

    def __init__(self, diagnostic):
        self.diagnostic = diagnostic
        super().__init__("Synthetic backup tool failed: " + diagnostic["category"])


@dataclass(frozen=True)
class BackupTools:
    """Hashes come from the caller's verified package, never from an archive."""

    directory: Path
    digests: dict[str, str]

    def run(self, name, arguments, *, conninfo=None, input_bytes=None, limit=65536):
        if set(self.digests) != {"pg_dump", "pg_restore"} or name not in self.digests:
            raise ValueError("Unexpected synthetic backup tool")
        executable = self.directory / (name + (".exe" if os.name == "nt" else ""))
        if sha256(read_bytes(executable, 64 * 1024 * 1024)).hexdigest() != self.digests[name]:
            raise ValueError("Synthetic backup tool differs from its package")
        environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("PG")}
        command = [str(executable), *arguments]
        if conninfo is not None:
            target = _connection(conninfo)
            environment["PGPASSWORD"] = target.pop("password")
            environment["PGOPTIONS"] = "-c statement_timeout=30000 -c lock_timeout=2000"
            command += ["--no-password", "--dbname", make_conninfo(**target, hostaddr="127.0.0.1")]
        # Temporary handles avoid unbounded PIPE buffers. The enclosing installed
        # setup Job owns this child as well; this local owner always waits for it.
        with tempfile.TemporaryFile() as source, tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
            if input_bytes is not None:
                source.write(input_bytes)
                source.seek(0)
            process = subprocess.Popen(
                command,
                stdin=source,
                stdout=output,
                stderr=errors,
                env=environment,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            category, failure, forced = None, None, False
            cleanup_errors = []
            try:
                deadline = time.monotonic() + 35
                while process.poll() is None:
                    if time.monotonic() >= deadline:
                        category = "deadline"
                        break
                    if os.fstat(output.fileno()).st_size > limit or os.fstat(errors.fileno()).st_size > 65536:
                        category = "output-limit"
                        break
                    time.sleep(0.025)
                if category is None:
                    if os.fstat(output.fileno()).st_size > limit or os.fstat(errors.fileno()).st_size > 65536:
                        category = "output-limit"
                    elif process.returncode != 0:
                        category = "nonzero-exit"
            except BaseException as error:
                failure = error
            finally:
                try:
                    if process.poll() is None:
                        process.kill()
                        forced = True
                except Exception as error:
                    cleanup_errors.append(error)
                try:
                    process.wait(timeout=5)
                except Exception as error:
                    cleanup_errors.append(error)
            if category or cleanup_errors:
                errors.seek(0)
                diagnostic = BackupToolError(
                    {
                        "tool": name,
                        "category": category or "cleanup",
                        "exitCode": process.returncode,
                        "childExited": process.poll() is not None,
                        "forcedStop": forced,
                        "stderrBytes": os.fstat(errors.fileno()).st_size,
                        "stderrPrefixSha256": sha256(errors.read(65536)).hexdigest(),
                    }
                )
                if failure or cleanup_errors:
                    raise BaseExceptionGroup(
                        "Synthetic backup operation/cleanup failed",
                        [diagnostic, *([failure] if failure else []), *cleanup_errors],
                    )
                raise diagnostic
            if failure:
                raise failure
            output.seek(0)
            return output.read(limit + 1)

    def verify_versions(self):
        for name in ("pg_dump", "pg_restore"):
            if self.run(name, ["--version"], limit=512).decode("ascii").strip() != f"{name} (PostgreSQL) {VERSION}":
                raise ValueError("Synthetic backup tool version changed")


def inventory(connection):
    """Compare all selected row bytes in an already established UTC snapshot."""
    result, total = {}, 0
    row = connection.execute("SELECT migration_sha256 FROM pilot.instance WHERE singleton AND synthetic").fetchone()
    if row and row["migration_sha256"] == migration_digest():
        tables = TABLES
    elif row and row["migration_sha256"] == area_digest():
        tables = AREA_TABLES
    else:
        raise ValueError("Unknown synthetic archive enrollment")
    for table in tables:
        size = connection.execute(
            sql.SQL(
                "SELECT count(*) AS rows, coalesce(sum(octet_length(row_to_json(t)::text)), 0) AS bytes "
                "FROM (SELECT * FROM {} LIMIT %s) t"
            ).format(sql.Identifier("pilot", table)),
            (ROW_LIMIT + 1,),
        ).fetchone()
        if size["rows"] > ROW_LIMIT or total + size["bytes"] > INVENTORY_LIMIT:
            raise ValueError("Synthetic backup inventory exceeds its bound")
        rows = []
        with connection.cursor(name="inventory_" + table) as cursor:
            cursor.itersize = 1
            cursor.execute(
                sql.SQL("SELECT row_to_json(t)::text AS row FROM {} t LIMIT %s").format(sql.Identifier("pilot", table)),
                (ROW_LIMIT + 1,),
            )
            for row in cursor:
                encoded = row["row"].encode("utf-8")
                total += len(encoded)
                if len(rows) >= ROW_LIMIT or total > INVENTORY_LIMIT:
                    raise ValueError("Synthetic backup inventory exceeds its bound")
                rows.append(encoded)
        digest = sha256()
        for row in sorted(rows):
            digest.update(row + b"\n")
        result[table] = {"rows": len(rows), "sha256": digest.hexdigest()}
    return result


def _snapshot(connection):
    connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
    connection.execute("SET LOCAL TIME ZONE 'UTC'")
    connection.execute("SET LOCAL DateStyle = 'ISO, YMD'")
    connection.execute("SET LOCAL bytea_output = 'hex'")
    connection.execute("SET LOCAL idle_in_transaction_session_timeout = '45000'")
    connection.execute("SET LOCAL transaction_timeout = '45000'")
    if connection.info.server_version != 170011:
        raise ValueError("Synthetic backup server version changed")


def _artifacts(connection):
    result = []
    with connection.cursor(name="artifact_inventory") as cursor:
        cursor.itersize = 1
        cursor.execute("SELECT * FROM pilot.report_artifacts ORDER BY report_id LIMIT %s", (ARTIFACT_LIMIT + 1,))
        for row in cursor:
            if (
                len(result) >= ARTIFACT_LIMIT
                or row["size"] != len(row["content"])
                or row["sha256"] != sha256(row["content"]).hexdigest()
            ):
                raise ValueError("Synthetic Report artifact exceeds its bound or differs from its receipt")
            result.append(
                {"reportId": str(row["report_id"]), "sha256": row["sha256"], "size": row["size"], "pages": row["pages"]}
            )
    return result


def _toc(tools, archive, source, expected):
    listing = tools.run("pg_restore", ["--list"], input_bytes=archive).decode("utf-8")
    tables = []
    for line in listing.splitlines():
        if not line or line.startswith(";"):
            continue
        match = re.fullmatch(r"\d+; \d+ \d+ TABLE DATA pilot ([a-z_]+) pilot_owner_([0-9a-f]{32})", line)
        if not match or match[2] != source.hex:
            raise ValueError("Synthetic archive contains an unexpected object")
        tables.append(match[1])
    if sorted(tables) != sorted(expected):
        raise ValueError("Synthetic archive table inventory differs")


def export_archive(database: RuntimeDatabase, tools: BackupTools, directory: Path) -> dict:
    ordinary(directory.parent)
    directory.mkdir()  # Never overwrite or resume an earlier export.
    tools.verify_versions()
    with database.connect() as connection:
        _snapshot(connection)
        snapshot = connection.execute("SELECT pg_export_snapshot() AS id").fetchone()["id"]
        retained = inventory(connection)
        artifacts = _artifacts(connection)
        arguments = [
            "--format=custom",
            "--data-only",
            "--no-owner",
            "--no-acl",
            "--strict-names",
            "--snapshot=" + snapshot,
        ]
        tables = tuple(retained)
        for table in tables:
            arguments += ["--table", "pilot." + table]
        archive = tools.run("pg_dump", arguments, conninfo=database.conninfo, limit=ARCHIVE_LIMIT)
    _toc(tools, archive, database.instance_id, tables)
    areas = tables == AREA_TABLES
    manifest = {
        "schema": "pilot-data-archive-2" if areas else "pilot-data-archive-1",
        "synthetic": True,
        "sourceInstance": str(database.instance_id),
        "migrationSha256": area_digest() if areas else migration_digest(),
        "postgresVersion": VERSION,
        "tables": list(tables),
        "inventory": retained,
        "artifacts": artifacts,
        "archiveBytes": len(archive),
        "archiveSha256": sha256(archive).hexdigest(),
    }
    _write_new(directory / "data.dump", archive)
    content = _json(manifest)
    _write_new(directory / "manifest.json", content)
    return {"sourceInstance": str(database.instance_id), "manifestSha256": sha256(content).hexdigest()}


@dataclass(frozen=True)
class VerifiedArchive:
    source: UUID
    manifest_sha256: str
    manifest: bytes = field(repr=False)
    content: bytes = field(repr=False)


def verify_archive(directory: Path, expected_manifest_sha256: str, expected_source: UUID, tools: BackupTools):
    content = read_bytes(directory / "manifest.json", 65536)
    if sha256(content).hexdigest() != expected_manifest_sha256:
        raise ValueError("Synthetic archive manifest differs from its retained receipt")
    archive = VerifiedArchive(
        expected_source, expected_manifest_sha256, content, read_bytes(directory / "data.dump", ARCHIVE_LIMIT)
    )
    _verify(archive, tools)
    return archive


def _verify(archive, tools):
    if sha256(archive.manifest).hexdigest() != archive.manifest_sha256:
        raise ValueError("Synthetic archive manifest differs from its retained receipt")
    manifest = json.loads(archive.manifest, object_pairs_hook=unique_object)
    areas = isinstance(manifest, dict) and manifest.get("schema") == "pilot-data-archive-2"
    tables = AREA_TABLES if areas else TABLES
    keys = {
        "schema",
        "synthetic",
        "sourceInstance",
        "migrationSha256",
        "postgresVersion",
        "tables",
        "inventory",
        "artifacts",
        "archiveBytes",
        "archiveSha256",
    }
    if (
        not isinstance(archive.source, UUID)
        or not archive.source.int
        or not isinstance(manifest, dict)
        or set(manifest) != keys
        or manifest["schema"] not in ("pilot-data-archive-1", "pilot-data-archive-2")
        or manifest["synthetic"] is not True
        or manifest["sourceInstance"] != str(archive.source)
        or manifest["migrationSha256"] != (area_digest() if areas else migration_digest())
        or manifest["postgresVersion"] != VERSION
        or manifest["tables"] != list(tables)
        or type(manifest["archiveBytes"]) is not int
        or not 1 <= len(archive.content) <= ARCHIVE_LIMIT
        or manifest["archiveBytes"] != len(archive.content)
        or manifest["archiveSha256"] != sha256(archive.content).hexdigest()
        or not isinstance(manifest["inventory"], dict)
        or set(manifest["inventory"]) != set(tables)
        or not isinstance(manifest["artifacts"], list)
        or len(manifest["artifacts"]) > ARTIFACT_LIMIT
    ):
        raise ValueError("Synthetic archive manifest is invalid")
    for row in manifest["inventory"].values():
        if (
            not isinstance(row, dict)
            or set(row) != {"rows", "sha256"}
            or type(row["rows"]) is not int
            or not 0 <= row["rows"] <= ROW_LIMIT
            or not isinstance(row["sha256"], str)
            or not _DIGEST.fullmatch(row["sha256"])
        ):
            raise ValueError("Synthetic archive row inventory is invalid")
    identities = []
    for item in manifest["artifacts"]:
        if (
            not isinstance(item, dict)
            or set(item) != {"reportId", "sha256", "size", "pages"}
            or not isinstance(item["reportId"], str)
            or str(UUID(item["reportId"])) != item["reportId"]
            or not isinstance(item["sha256"], str)
            or not _DIGEST.fullmatch(item["sha256"])
            or type(item["size"]) is not int
            or not 1 <= item["size"] <= 1048576
            or type(item["pages"]) is not int
            or not 1 <= item["pages"] <= 4
        ):
            raise ValueError("Synthetic archive artifact inventory is invalid")
        identities.append(item["reportId"])
    if len(set(identities)) != len(identities) or len(identities) != manifest["inventory"]["report_artifacts"]["rows"]:
        raise ValueError("Synthetic archive artifact count differs")
    tools.verify_versions()
    _toc(tools, archive.content, archive.source, tables)
    return manifest


def restore_archive(archive, tools, *, owner_conninfo, bootstrap_token, administrator_sid):
    manifest = _verify(archive, tools)  # Before creating or clearing anything.
    target = _connection(owner_conninfo)
    if target["dbname"] != "postgres":
        raise ValueError("Restore requires a separately owned local synthetic cluster")
    with psycopg.connect(
        owner_conninfo, hostaddr="127.0.0.1", connect_timeout=5, options="-c statement_timeout=5000"
    ) as owner:
        if owner.info.server_version != 170011:
            raise ValueError("Synthetic restore server version changed")
    database = create_synthetic_instance(
        owner_conninfo,
        bootstrap_token=bootstrap_token,
        instance_id=uuid4(),
        administrator_sid=administrator_sid,
        runtime_password=secrets.token_urlsafe(32),
    )
    owner_dsn = make_conninfo(owner_conninfo, dbname=f"pcmrp_pilot_{database.instance_id.hex}")
    # Only this function's newly created instance is eligible. Failure retains
    # it for diagnosis; no retry, worker startup or existing-destination option.
    with database.connect():
        pass
    with psycopg.connect(
        owner_dsn, hostaddr="127.0.0.1", connect_timeout=5, options="-c statement_timeout=5000 -c lock_timeout=2000"
    ) as owner:
        owner.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(f"pilot_owner_{database.instance_id.hex}")))
        owner.execute(
            sql.SQL("TRUNCATE {}").format(sql.SQL(", ").join(sql.Identifier("pilot", table) for table in TABLES))
        )
        if manifest["schema"] == "pilot-data-archive-2":
            prepare_area_schema(owner, database.instance_id)
    tools.run(
        "pg_restore",
        ["--single-transaction", "--no-owner", "--no-acl"],
        conninfo=owner_dsn,
        input_bytes=archive.content,
    )
    with database.connect() as connection:
        _snapshot(connection)
        if inventory(connection) != manifest["inventory"] or _artifacts(connection) != manifest["artifacts"]:
            raise ValueError("Restored synthetic rows differ from the retained inventory")
        if connection.execute("SELECT count(*) AS n FROM pilot.assertions").fetchone()["n"] != 0:
            raise ValueError("Restored instance unexpectedly contains authentication replay state")
    return database

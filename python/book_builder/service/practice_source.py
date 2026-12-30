"""Acquire only the laptop's named practice company under the current Windows account."""

import hashlib
import json
import os
import subprocess
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from psycopg.conninfo import conninfo_to_dict

from book_builder.bridge_assertions import valid_sid
from book_builder.pilot.enrollment_files import read_bytes, read_text, write_new
from pcmrp.snapshot import PARTMAST_PROJECTION
from pcmrp.source_capture import MAX_CAPTURE_BYTES, MAX_FILE_BYTES, CaptureError
from pcmrp.source_generation import _seal_reviewed_source

from .bom_direct_transport import local_path
from .source_publication import SourcePublications

PRACTICE_PORT = 15442
TABLES = ("PARTMAST", "BOM", "SALES", "INVOICE", "PURCHASE", "RTMPLATE")


def practice_port(home: Path) -> int:
    """Keep the separately signed local preview off the regular walkthrough cluster."""
    if home.parts[-4:] == ("PCMRPCompanion", "Rehearsals", "Companion-Preview", "Home"):
        return 15443
    return PRACTICE_PORT


def _root(root):
    expected = Path(os.environ["LOCALAPPDATA"]) / "PCMRPCompanion/Rehearsals/engineering-bom-970p/walkthrough"
    if root != expected:
        raise ValueError("Unexpected operator practice root")
    return local_path(root)


def ensure_practice_database(root, database, *, allow_start=True):
    """Start the enrolled loopback cluster on demand after a workstation restart."""
    _root(root)
    database.connection_options()
    target = conninfo_to_dict(database.conninfo)
    if target["port"] != str(practice_port(Path(os.environ["LOCALAPPDATA"]))) or read_text(
        local_path(root / "backend/instance.id", file=True), 36
    ) != str(database.instance_id):
        raise ValueError("Unexpected practice database")
    folder = local_path(root / "database/data")
    if read_text(local_path(folder / "PG_VERSION", file=True), 16).strip() != "17":
        raise ValueError("Unexpected practice PostgreSQL version")
    pg_ctl = local_path(Path(os.environ["ProgramFiles"]) / "PostgreSQL/17/bin/pg_ctl.exe", file=True)
    args = [str(pg_ctl), "-D", str(folder)]
    options = dict(
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
        env={k: v for k, v in os.environ.items() if not k.startswith("PG")},
    )
    state = subprocess.run([*args, "status"], timeout=10, **options).returncode
    if state == 3:
        if not allow_start:
            # The disposable document preview's database belongs to the
            # fixture, never to the desktop's process group.
            raise RuntimeError("Practice database owner is offline")
        log = local_path(root / "database/logs") / "startup.log"
        if log.exists():
            local_path(log, file=True)
        result = subprocess.run([*args, "-l", str(log), "-w", "-t", "20", "start"], timeout=30, **options)
        if result.returncode and subprocess.run([*args, "status"], timeout=10, **options).returncode:
            raise RuntimeError("The operator practice database could not start")
    elif state:
        raise RuntimeError("The operator practice database could not be checked")
    with database.connect():
        pass


def _observe(company, destination=None):
    """Read a bounded, fixed set. With a destination, copy exactly the bytes hashed."""
    result = []
    total = 0
    vendors = ("PARTVEND", "ADDRBOOK")
    tables = TABLES + vendors if all((company / f"{key}.DBF").exists() for key in vendors) else TABLES
    for table in tables:
        for ext in ("DBF",) if table == "RTMPLATE" or table in vendors else ("DBF", "FPT", "DBT"):
            name = f"{table}.{ext}"
            path = company / name
            if not path.exists() and ext != "DBF":
                continue
            before = local_path(path, file=True).stat()
            total += before.st_size
            if not 0 < before.st_size <= MAX_FILE_BYTES or total > MAX_CAPTURE_BYTES:
                raise CaptureError("Practice capture exceeds file bounds")
            digest = hashlib.sha256()
            size = 0
            with ExitStack() as stack:
                stream = stack.enter_context(path.open("rb"))
                out = stack.enter_context((destination / name).open("xb")) if destination else None
                while block := stream.read(1024 * 1024):
                    size += len(block)
                    if size > before.st_size:
                        raise CaptureError("Practice source grew during a read")
                    digest.update(block)
                    if out is not None:
                        out.write(block)
                if out is not None:
                    out.flush()
                    os.fsync(out.fileno())
            after = path.stat()
            if size != before.st_size or after.st_mtime_ns != before.st_mtime_ns or before.st_ino != after.st_ino:
                raise CaptureError("Practice source changed during a read")
            result.append(
                dict(
                    name=name,
                    bytes=size,
                    sha256=digest.hexdigest().upper(),
                    lastWriteUtcTicks=before.st_mtime_ns // 100 + 116444736000000000,
                )
            )
    return sorted(result, key=lambda entry: entry["name"])


def _stamp():
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def refresh_practice(database, sid, root):
    """Compare two local reads, then publish using the ordinary service generation transaction."""
    _root(root)
    if not valid_sid(sid) or read_text(local_path(root / "backend/operator.sid", file=True), 200) != sid:
        raise ValueError("Windows account differs from the practice enrollment")
    import msvcrt

    backend = local_path(root / "backend")
    lock = backend / "source-check.lock"
    try:
        write_new(lock, b"0")
    except FileExistsError:
        pass
    with local_path(lock, file=True).open("r+b") as lease:
        msvcrt.locking(lease.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            return _refresh(database, sid, root, backend)
        except Exception:
            status = backend / "last-source-check.json"
            if status.exists():
                observation = json.loads(read_bytes(status, 4096))
                observation["failedAtUtc"] = _stamp()
                _write_check(backend, observation)
            raise


def retry_after_failure(count: int) -> int:
    return (1800, 15, 60, 300, 900, 1800)[min(5, max(0, count))]


def _discard_unpublished(generations: Path, destination: Path) -> None:
    """Remove only the private files we just prepared. Never scan earlier generations."""
    try:
        if (
            not generations.is_absolute()
            or destination.parent != generations
            or len(destination.name) != 32
            or not all(char in "0123456789abcdef" for char in destination.name)
            or local_path(destination) != destination
        ):
            return
        source = destination / "source"
        if source.is_dir():
            local_path(source)
            for member in source.iterdir():
                if member.stem in (*TABLES, "PARTVEND", "ADDRBOOK") and member.suffix in (".DBF", ".FPT", ".DBT"):
                    local_path(member, file=True).unlink()
            source.rmdir()
        for leaf in (
            "capture.json",
            "snapshot.db",
            "snapshot.db-shm",
            "snapshot.db-wal",
            "snapshot.db-journal",
            "generation.json",
        ):
            member = destination / leaf
            if member.is_file():
                local_path(member, file=True).unlink()
        destination.rmdir()
    except (OSError, ValueError):
        # Preserve the original capture error if an unexpected file or an open handle prevents cleanup.
        return


def _refresh(database, sid, root, backend):
    company = local_path(root.parent / "UTEM-Practice")
    generations = local_path(root / "generations")
    pub = SourcePublications(database, generations=generations, source_instance=database.source_instance)
    current = pub.current()
    prior = current.generation if current else None
    files = _observe(company)
    previous = prior.metadata() if prior else {}
    if previous.get("partMasterProjection") == PARTMAST_PROJECTION and previous["receipt"]["files"] == files:
        if _observe(company) != files:
            raise CaptureError("Practice files changed between reads")
        result, outcome = current, "unchanged"
    else:
        identity = uuid4().hex
        destination = generations / identity
        destination.mkdir()
        try:
            copied = destination / "source"
            copied.mkdir()
            if _observe(company, copied) != files:
                raise CaptureError("Copied practice files differ from the first read")
            stamp = _stamp()
            receipt = dict(
                schema="pcmrp-interactive-practice-1",
                instanceId=str(database.source_instance),
                captureId=identity,
                sid=sid,
                capturedAtUtc=stamp,
                files=files,
                twoReadPassesMatched=True,
                transactionalSnapshot=False,
                sourceWriteAccessRequested=False,
            )
            encoded = json.dumps(receipt, sort_keys=True, separators=(",", ":")).encode()
            write_new(destination / "capture.json", encoded)
            review = dict(
                schema="pcmrp-source-review-2",
                sourceSchema=receipt["schema"],
                purchaseSourcePresent=True,
                instanceId=receipt["instanceId"],
                captureId=identity,
                receiptSha256=hashlib.sha256(encoded).hexdigest(),
                files=files,
                bytes=sum(f["bytes"] for f in files),
                storedByteIdentityVerified=True,
                transactionalSnapshot=False,
                backendPublished=False,
                limitation="Two reads of the local UTEM-Practice company under its enrolled Windows operator.",
            )
            generation = _seal_reviewed_source(destination, review, captured_at=stamp)
        except Exception:
            _discard_unpublished(generations, destination)
            raise
        # Once publication starts a lost reply may hide a committed database reference.
        result = pub.publish(generation, expected_generation=prior.generation_id if prior else None)
        outcome = "published"
    check = dict(
        schema="companion-source-check-status-1",
        instanceId=str(database.instance_id),
        sourceInstanceId=str(database.source_instance),
        failedAtUtc=None,
        lastSuccess=dict(
            generationId=result.generation.generation_id,
            cursor=str(result.cursor),
            checkedAtUtc=_stamp(),
            outcome=outcome,
        ),
    )
    _write_check(backend, check)
    return result.generation.generation_id


def _write_check(backend, check):
    temp = backend / (uuid4().hex + ".tmp")
    write_new(temp, json.dumps(check).encode())
    temp.replace(backend / "last-source-check.json")

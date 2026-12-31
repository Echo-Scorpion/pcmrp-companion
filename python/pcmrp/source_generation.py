"""Prepare a complete source generation without changing the active one.

The host supplies authenticated reader execution and an exclusively writable,
protected staging parent. Caller-owned input handles are copied as the shared
receipt verifier consumes them; decoding subsequently uses only those copies.
This module never reads the share, initializes Companion data or publishes a
generation. PostgreSQL publication/observation receipts are a separate owner.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import BinaryIO

from dbfread import DBF

from pcmrp.production_planning import PurchaseSupplySnapshot
from pcmrp.purchase_reporting import capture_purchases, seal_purchase_reporting
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.reader import PcmrpReader
from pcmrp.snapshot import PARTMAST_PROJECTION, SnapshotManager
from pcmrp.snapshot_reader import SnapshotReader
from pcmrp.source_capture import CaptureError, review_capture

_SNAPSHOT = "snapshot.db"
_MANIFEST = "generation.json"
_PURCHASE_COLUMNS = tuple(PurchaseSupplySnapshot.__dataclass_fields__)
_FILE_NAME = re.compile(
    r"(?:(?:PARTMAST|BOM|SALES|INVOICE|PURCHASE)\.(?:DBF|FPT|DBT)|(?:RTMPLATE|PARTVEND|ADDRBOOK)\.DBF)"
)


def _digest(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _write_new(path: Path, contents: bytes) -> None:
    with path.open("xb") as destination:
        destination.write(contents)
        destination.flush()
        os.fsync(destination.fileno())


class _CopyingStream:
    """Copy exactly the bytes hashed by review_capture, including short reads."""

    def __init__(self, source: BinaryIO, destination: BinaryIO):
        self.source = source
        self.destination = destination

    def tell(self):
        return self.source.tell()

    def read(self, size):
        block = self.source.read(size)
        if isinstance(block, bytes) and len(block) <= size:
            self.destination.write(block)
        return block


@dataclass(frozen=True)
class PreparedSourceGeneration:
    """A host-private descriptor, not a client-supplied resource or permission.

    The generation identifier binds the manifest bytes, including the derived
    snapshot digest and original receipt digest. No active-generation pointer
    or shared observation is implied by successful preparation.
    """

    directory: Path
    generation_id: str
    snapshot_sha256: str
    receipt_sha256: str
    captured_at: str

    def metadata(self) -> dict:
        """Read small pinned provenance; no unbounded or unauthenticated JSON."""
        with (self.directory / _MANIFEST).open("rb") as source:
            encoded = source.read(16385)
        if len(encoded) > 16384 or hashlib.sha256(encoded).hexdigest() != self.generation_id:
            raise CaptureError("Prepared generation manifest changed")
        manifest = json.loads(encoded)
        if (
            manifest["snapshotSha256"] != self.snapshot_sha256
            or manifest["receipt"]["receiptSha256"] != self.receipt_sha256
            or manifest["capturedAtUtc"] != self.captured_at
        ):
            raise CaptureError("Prepared generation descriptor differs from its manifest")
        return manifest

    @contextmanager
    def open_reader(self):
        """Verify retained artifacts and borrow a reader that cannot mutate them.

        Files must remain protected from replacement for the entire lease.
        The installed host owns that ACL/lifetime guarantee; hashes do not.
        """
        self.metadata()
        if _digest(self.directory / _SNAPSHOT) != self.snapshot_sha256:
            raise CaptureError("Prepared generation snapshot changed")
        reader = SnapshotReader(str(self.directory / _SNAPSHOT), readonly=True)
        try:
            rows = reader.snapshot.conn.execute(
                "SELECT " + ", ".join(_PURCHASE_COLUMNS) + " FROM source_purchase_supply ORDER BY supply_id"
            ).fetchall()
            supply = tuple(
                PurchaseSupplySnapshot(
                    **(dict(row) | {"held": bool(row["held"]), "blanket_released": bool(row["blanket_released"])})
                )
                for row in rows
            )
            yield reader, supply
        finally:
            reader.snapshot.close()


def _check_source_schema(source: Path, names: set[str]) -> None:
    required = {
        "PARTMAST": {"PARTNO", "PART_ASSY", "ONHAND", "ONORDER", "AREA2QTY"},
        "BOM": {"BOMNO", "PARTNO", "ITEMNO"},
        "SALES": {"SONO", "PARTNO", "ORQTYREQ", "QTYSHIP", "COMPLETE", "DATEREQ"},
        "INVOICE": {"SONO"},
    }
    for table, columns in required.items():
        name = table + ".DBF"
        if name not in names:
            continue
        fields = set(DBF(str(source / name), ignorecase=False).field_names)
        if not columns <= fields or (table == "BOM" and not fields.intersection({"QTY", "QTYPER"})):
            raise CaptureError("Captured table lacks required source columns")


def prepare_source_generation(
    destination: Path,
    receipt_bytes: bytes,
    streams: Mapping[str, BinaryIO],
    *,
    expected_instance: str,
    expected_capture: str,
    expected_sid: str,
) -> PreparedSourceGeneration:
    """Build a new private generation; never replace/adopt an existing directory.

    A failed directory is retained without a completion manifest. The caller
    must run this bounded acquisition/decoding job under its process owner and
    deadline. No retries, cleanup guesses, source write or live publication.
    """
    # Reject names before opening destinations; the common verifier enforces
    # complete receipt identity/membership/size before consuming any stream.
    if (
        not isinstance(streams, Mapping)
        or not 4 <= len(streams) <= 16
        or any(not isinstance(name, str) or _FILE_NAME.fullmatch(name) is None for name in streams)
    ):
        raise CaptureError("Invalid generation stream membership")
    destination = destination.absolute()
    destination.mkdir()  # Parent admission belongs to the enrolled host.
    source = destination / "source"
    source.mkdir()
    with ExitStack() as stack:
        copied = {}
        for name, stream in streams.items():
            target = stack.enter_context((source / name).open("xb"))
            copied[name] = _CopyingStream(stream, target)
        review = review_capture(
            receipt_bytes,
            copied,
            expected_instance=expected_instance,
            expected_capture=expected_capture,
            expected_sid=expected_sid,
        )
        for stream in copied.values():
            stream.destination.flush()
            os.fsync(stream.destination.fileno())
    _write_new(destination / "capture.json", receipt_bytes)
    return _seal_reviewed_source(destination, review, captured_at=json.loads(receipt_bytes)["capturedAtUtc"])


def _seal_reviewed_source(destination: Path, review: dict, *, captured_at: str) -> PreparedSourceGeneration:
    """Decode private, verified source copies and seal the derived snapshot."""
    source = destination / "source"
    names = {file["name"] for file in review["files"]}
    _check_source_schema(source, names)
    raw = PcmrpReader(str(source))
    purchases, purchase_rows, purchase_units = capture_purchases(raw)
    snapshot = SnapshotManager(str(destination / _SNAPSHOT))
    try:
        snapshot.init_schema()
        loaded = snapshot.full_load(raw)
        if loaded.get("publication_state") != "published" or any(
            name + ".DBF" in names for name in loaded["missing_tables"]
        ):
            raise CaptureError("Captured source could not be decoded completely")
        connection = snapshot.conn
        if "RTMPLATE.DBF" in names:
            from .routing_comments import import_routing_comments

            import_routing_comments(connection, source / "RTMPLATE.DBF")
        if "ADDRBOOK.DBF" in names:
            from .sales_customers import seal_sales_customers

            seal_sales_customers(connection, raw)
        PartOrderTerms.seal(connection, purchases.order_terms)
        seal_purchase_reporting(
            connection, raw, purchases, purchase_rows, purchase_units, suppliers="PARTVEND.DBF" in names
        )
        del purchase_rows, purchase_units
        # Acquisition time, never cache-build time, is source freshness.
        connection.execute("UPDATE snapshot_meta SET value = ? WHERE key = 'last_full_load'", (captured_at,))
        connection.execute(
            "CREATE TABLE source_purchase_supply (supply_id TEXT PRIMARY KEY, part_number TEXT NOT NULL, "
            "quantity_ordered REAL NOT NULL, quantity_received REAL NOT NULL, available_date TEXT, "
            "status TEXT NOT NULL, held INTEGER NOT NULL, blanket_released INTEGER NOT NULL, peg_demand_id TEXT)"
        )
        connection.executemany(
            "INSERT INTO source_purchase_supply VALUES (?,?,?,?,?,?,?,?,?)",
            (tuple(asdict(line).values()) for line in purchases.supply),
        )
        connection.execute(
            "CREATE TABLE source_purchase_exclusions (supply_id TEXT PRIMARY KEY, part_number TEXT, reason TEXT)"
        )
        connection.executemany(
            "INSERT INTO source_purchase_exclusions VALUES (?,?,?)",
            (tuple(asdict(line).values()) for line in purchases.exclusions),
        )
        connection.commit()
        if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise CaptureError("Derived source snapshot failed integrity verification")
        # Close WAL before hashing. Readers must need only the sealed database,
        # never a journal that a later publisher could checkpoint or replace.
        if connection.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
            raise CaptureError("Derived source snapshot still requires a journal")
    finally:
        snapshot.close()
    snapshot_path = destination / _SNAPSHOT
    with snapshot_path.open("rb+") as retained:
        os.fsync(retained.fileno())
    snapshot_hash = _digest(snapshot_path)
    manifest = {
        "schema": "pcmrp-prepared-source-1",
        "partMasterProjection": PARTMAST_PROJECTION,
        "receipt": review,
        "capturedAtUtc": captured_at,
        "snapshotSha256": snapshot_hash,
        "snapshotBytes": snapshot_path.stat().st_size,
        "rows": {name: loaded[name] for name in ("partmast", "bom", "sales", "invoices")},
        "purchases": {
            "open": len(purchases.supply),
            "excluded": len(purchases.exclusions),
            "closed": purchases.closed_rows,
            "fulfilled": purchases.fulfilled_rows,
            "historicalDuplicateKeys": purchases.historical_duplicate_keys,
        },
        "backendPublished": False,
    }
    encoded = json.dumps(manifest, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    # A failed write/flush must not leave an apparent completion marker.
    pending = destination / "generation.pending"
    _write_new(pending, encoded)
    pending.rename(destination / _MANIFEST)
    return PreparedSourceGeneration(
        destination, hashlib.sha256(encoded).hexdigest(), snapshot_hash, review["receiptSha256"], captured_at
    )

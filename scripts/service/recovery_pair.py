"""Select the service package allowed to open a verified, still-isolated restore.

The operator owns the write fence, verified manifests, matching file backups and
independent migration check. This reader never starts a worker or grants access.
"""

import hashlib
import json
import math
import re
from dataclasses import dataclass
from uuid import UUID

_HISTORY = frozenset(
    (
        "preliminary_bom_revisions",
        "bom_workspace_events",
        "bom_workspace_commands",
        "bom_proposal_events",
    )
)
_AUDIT = frozenset(("service_audit", "system_audit", "audit"))
_BUSINESS_AUDIT = frozenset(("policy_audit", "agent_access_audit"))
_SINGLETONS = frozenset(("state", "replay_guard"))


def _digest(parts):
    digest = hashlib.sha256()
    for part in parts:
        data = part.encode("utf-8")
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
    return digest.hexdigest().upper()


@dataclass(frozen=True)
class Image:
    manifest: str
    instance: UUID
    source: UUID
    clock: float
    tables: tuple[tuple[str, str], ...]
    retained: tuple[tuple[str, tuple[str, ...]], ...]

    def digest(self, *, exclude=frozenset()):
        return _digest(
            part
            for name, value in self.tables
            if name not in exclude
            for part in (name, value)
        )

    def contains(self, previous):
        """Append-only evidence also has to survive a switch to a newer schema."""
        available = dict(self.retained)
        for name, rows in previous.retained:
            if name not in available:
                return False
            # Both are sorted. One occurrence is needed for each earlier row.
            remaining = iter(available[name])
            if not all(row in remaining for row in rows):
                return False
        return dict(self.tables).keys() >= dict(previous.tables).keys()


def capture(tables, manifest):
    """Fingerprint a complete snapshot of row_to_json text, without retaining its contents."""
    if not re.fullmatch(r"[A-F0-9]{64}", manifest) or manifest == "0" * 64:
        raise ValueError("Invalid reviewed manifest")
    if not tables.keys() >= _HISTORY | _SINGLETONS | {"principals", "assertions"}:
        raise ValueError("Incomplete recovery evidence")
    if len(tables["state"]) != 1:
        raise ValueError("Expected one service identity")
    state = json.loads(tables["state"][0])
    instance, source = (
        UUID(state[key]) for key in ("instance_id", "source_instance_id")
    )
    if not instance.int or not source.int:
        raise ValueError("Missing service identity")
    if len(tables["replay_guard"]) != 1:
        raise ValueError("Expected one service clock")
    guard = json.loads(tables["replay_guard"][0])
    clock = guard.get("latest_clock")
    if (
        guard.get("singleton") is not True
        or guard.get("clock_failed") is not False
        or type(clock) not in (int, float)
        or not math.isfinite(clock)
        or clock < 0
    ):
        raise ValueError("Unverified service clock")
    inventory, retained = [], []
    for name, rows in sorted(tables.items()):
        fingerprints = tuple(sorted(_digest((row,)) for row in rows))
        inventory.append((name, _digest(fingerprints)))
        if name in _HISTORY or name in _AUDIT or name in _BUSINESS_AUDIT:
            retained.append((name, fingerprints))
    return Image(manifest, instance, source, clock, tuple(inventory), tuple(retained))


def read_image(connection, manifest):
    """Read an idle, independently identified PostgreSQL connection in a single snapshot."""
    from psycopg import sql
    from psycopg.pq import TransactionStatus
    from psycopg.rows import tuple_row

    if connection.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError("Recovery requires a dedicated connection")
    with connection.transaction(), connection.cursor(row_factory=tuple_row) as cur:
        cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        cur.execute("SET LOCAL TIME ZONE 'UTC'")
        cur.execute("SET LOCAL DateStyle = 'ISO, YMD'")
        cur.execute("SET LOCAL row_security = off")
        names = cur.execute(
            "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='companion_service' ORDER BY 1"
        ).fetchall()

        def rows(name):
            with connection.cursor(
                name="recovery_snapshot", row_factory=tuple_row
            ) as batch:
                batch.execute(
                    sql.SQL(
                        "SELECT row_to_json(t)::text FROM companion_service.{} t"
                    ).format(sql.Identifier(name))
                )
                for (row,) in batch:
                    yield row

        tables = {
            name: list(rows(name)) if name in _SINGLETONS else rows(name)
            for (name,) in names
        }
        return capture(tables, manifest)


def select_reader(*, baseline, migrated, stopped, restored):
    """Return only a matched manifest. Any exception keeps service and distribution on hold.

    Capture migrated immediately after the reviewed migration and before writes.
    Capture stopped after quiescing the service again, and restored before startup.
    Use a separate restore for each attempt. Never overwrite the later image.
    """
    if any(
        (point.instance, point.source) != (baseline.instance, baseline.source)
        for point in (migrated, stopped, restored)
    ):
        raise ValueError("Recovery points belong to different services")
    if baseline.manifest == migrated.manifest or stopped.manifest != migrated.manifest:
        raise ValueError("Unexpected service pair")
    if not baseline.clock <= migrated.clock <= stopped.clock:
        raise ValueError("Service clock moved backwards")
    if not migrated.contains(baseline) or not stopped.contains(migrated):
        raise ValueError("Earlier history is incomplete")
    before, after = dict(baseline.tables), dict(migrated.tables)
    # A quiesced migration cannot create sign-in reservations, change earlier
    # access decisions or submit work. New schema tables are checked separately.
    unchanged = _HISTORY | {"assertions"} | _BUSINESS_AUDIT.intersection(before)
    if any(before[name] != after[name] for name in unchanged):
        raise ValueError("Work or access state changed during migration")
    if restored == stopped:
        return stopped.manifest
    # Clock advancement and appended audit records are the only exceptions.
    # Even a different set of reservations requires the compatible reader.
    exclude = _AUDIT | {"replay_guard"}
    if restored == baseline and stopped.digest(exclude=exclude) == migrated.digest(
        exclude=exclude
    ):
        return baseline.manifest
    raise ValueError(
        "Preserve later work and recover its complete image with the matching service"
    )

"""Durable observation batches; callers own the concrete write transaction."""

import json
import math
from datetime import UTC, datetime

QUANTITY_FIELDS = ("onhand", "onorder", "avail", "area2qty")


def observed_quantity_changes(previous, current, snapshot_time):
    """Compare retained facts; a first observation cannot reconstruct history.

    New or removed parts have no comparable pair, matching the existing desktop
    history contract. This observes source quantities, not planning availability.
    """
    changes = []
    for number, values in current.items():
        old = previous.get(number)
        if old is None:
            continue
        for field in QUANTITY_FIELDS:
            before, after = old[field], values[field]
            delta = after - before
            if not all(math.isfinite(value) for value in (before, after, delta)):
                raise ValueError("Inventory observation quantities must be finite")
            if before != after:
                changes.append((number, field, before, after, delta, snapshot_time))
    return changes


def stage_observation(conn, batch, *, postgres=False):
    marker = "%s" if postgres else "?"
    fields = ("batch_id", "origin_id", "replica_id", "prior_publication_id", "snapshot_time", "changes_json")
    values = tuple(batch[field] for field in fields)
    conn.execute(
        f"INSERT INTO inventory_observation_batches ({','.join(fields)}) "
        f"VALUES ({','.join([marker] * len(fields))}) ON CONFLICT(batch_id) DO NOTHING",
        values,
    )
    row = conn.execute(
        f"SELECT * FROM inventory_observation_batches WHERE batch_id={marker}", (batch["batch_id"],)
    ).fetchone()
    if any(row[field] != batch[field] for field in fields):
        raise ValueError("Observation identity already belongs to different captured values")


def finish_observation(conn, batch_id, *, published, postgres=False):
    marker = "%s" if postgres else "?"
    row = conn.execute(
        f"SELECT * FROM inventory_observation_batches WHERE batch_id={marker}" + (" FOR UPDATE" if postgres else ""),
        (batch_id,),
    ).fetchone()
    if row is None:
        raise ValueError("Observation recovery batch is unavailable; retain publication evidence")
    if row["state"] != "pending":
        expected = "applied" if published else "abandoned"
        if row["state"] != expected:
            raise ValueError("Observation publication outcome conflicts with retained evidence")
        return
    if published:
        cursor = conn.cursor()
        try:
            cursor.executemany(
                "INSERT INTO inventory_changes (part_number,field,old_value,new_value,delta,snapshot_time) "
                f"VALUES ({','.join([marker] * 6)})",
                json.loads(row["changes_json"]),
            )
        finally:
            cursor.close()
    conn.execute(
        f"UPDATE inventory_observation_batches SET state={marker}, finished_at={marker} WHERE batch_id={marker}",
        ("applied" if published else "abandoned", datetime.now(UTC).isoformat(), batch_id),
    )


def pending_observations(conn, origin_id, *, postgres=False):
    marker = "%s" if postgres else "?"
    return [
        dict(row)
        for row in conn.execute(
            f"SELECT * FROM inventory_observation_batches WHERE origin_id={marker} AND state='pending' "
            "ORDER BY created_at,batch_id",
            (origin_id,),
        ).fetchall()
    ]


def acknowledge_observations(conn, origin_id, replica_id, *, postgres=False):
    """Called only while the replica writer proves no source reference remains."""
    marker = "%s" if postgres else "?"
    conn.execute(
        f"UPDATE inventory_observation_batches SET acknowledged_at={marker} "
        f"WHERE origin_id={marker} AND replica_id={marker} AND state='applied' AND acknowledged_at IS NULL",
        (datetime.now(UTC).isoformat(), origin_id, replica_id),
    )


def reconcile_observations(backend, origin_id, replica_id, publication_id):
    """Apply only proven publication; never infer a missing replica's outcome."""
    for batch in backend.pending_inventory_observations(origin_id):
        if batch["replica_id"] != replica_id:
            raise RuntimeError("Inventory observation recovery needs the retained source cache; publication is unknown")
        if publication_id == batch["batch_id"]:
            published = True
        elif publication_id == batch["prior_publication_id"]:
            published = False
        else:
            raise RuntimeError("Inventory observation publication differs from the retained recovery record")
        backend.finish_inventory_observation(batch["batch_id"], published=published)

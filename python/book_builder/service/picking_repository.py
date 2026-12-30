"""One append is both the stock effect and WIP evidence. No second balance to repair."""

from dataclasses import replace
from decimal import Decimal

from psycopg.types.json import Jsonb

from .picking_domain import PickConflict, PickLedger, check_serial, pick_arithmetic
from .picking_values import PickMovement, PickRecord

REPLAY_BATCH = 512


def current_revision(connection):
    return str(
        connection.execute("SELECT COALESCE(MAX(revision),0) AS latest FROM companion_service.pick_journal").fetchone()[
            "latest"
        ]
    )


def replay(connection, actor, key, digest):
    previous = connection.execute(
        "SELECT revision,input_sha256 FROM companion_service.pick_journal WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, key),
    ).fetchone()
    if previous and previous["input_sha256"] != digest:
        raise PickConflict("changed_command")
    return str(previous["revision"]) if previous else None


def _movement(row):
    return PickMovement.model_validate_json(row["movement"])


def read_ledger(connection, jobs, items, *, paper=False):
    # Selected jobs replay their own history. Only net stock effects are visible across jobs.
    keys = [] if paper else [j.job_id for j in jobs]
    outside = connection.execute(
        "SELECT part_number,area,movement->>'unit' AS unit,SUM(stock_change) AS delta "
        "FROM companion_service.pick_journal WHERE part_number=ANY(%s::text[]) "
        "AND job_id<>ALL(%s::text[]) AND stock_change<>0 GROUP BY part_number,area,movement->>'unit' "
        "HAVING SUM(stock_change)<>0",
        (list(items), keys),
    ).fetchall()
    stock = dict(items)
    with pick_arithmetic():
        for effect in outside:
            number = effect["part_number"]
            item = stock[number]
            if effect["unit"] != item.unit:
                # An old balance cannot silently be carried to a different inventory unit.
                stock[number] = replace(item, unit="")
            elif effect["area"] == "STORES":
                stock[number] = replace(item, stores=item.stores + effect["delta"])
            else:
                stock[number] = replace(item, paint=item.paint + effect["delta"])
    return PickLedger(jobs, stock, list(_history(connection, keys)))


def _history(connection, keys):
    # The caller holds a repeatable snapshot or the service state lock. Walk
    # actual revisions, including gaps from other jobs, until every link is known.
    after = 0
    while keys:
        # Let the model decode JSON once, without building a second object tree for each batch.
        batch = connection.execute(
            "SELECT revision,actor_sid,generation_id,recorded_at,movement::text AS movement "
            "FROM companion_service.pick_journal "
            "WHERE job_id=ANY(%s::text[]) AND revision>%s ORDER BY revision LIMIT %s",
            (keys, after, REPLAY_BATCH),
        ).fetchall()
        for row in batch:
            yield PickRecord(
                revision=str(row["revision"]),
                actor=row["actor_sid"],
                generation_id=row["generation_id"],
                recorded_at=row["recorded_at"].isoformat(),
                movement=_movement(row),
            )
        if len(batch) < REPLAY_BATCH:
            break
        after = batch[-1]["revision"]


def check_scan(connection, scan_id):
    if (
        scan_id
        and connection.execute("SELECT 1 FROM companion_service.pick_journal WHERE scan_id=%s", (scan_id,)).fetchone()
    ):
        raise PickConflict("pick_scan")


def _verify_trace(connection, movement):
    if not movement.serial:
        return
    row = connection.execute(
        "SELECT j.revision,j.movement::text AS movement FROM companion_service.pick_journal j "
        "WHERE j.part_number=%s AND j.serial_number=%s AND j.stock_change<>0 "
        "AND j.reversed_revision IS NULL AND NOT EXISTS ("
        "SELECT 1 FROM companion_service.pick_journal r WHERE r.reversed_revision=j.revision) "
        "ORDER BY j.revision DESC LIMIT 1",
        (movement.part_number, movement.serial),
    ).fetchone()
    check_serial(movement, _movement(row) if row else None)
    if (
        movement.action == "reverse"
        and Decimal(movement.stock_change)
        and (not row or str(row["revision"]) != movement.reference)
    ):
        raise PickConflict("pick_reversal")


def append(connection, actor, key, digest, generation, revision, movement):
    _verify_trace(connection, movement)
    saved = connection.execute(
        "INSERT INTO companion_service.pick_journal "
        "(revision,actor_sid,assertion_id,command_id,input_sha256,generation_id,movement) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING recorded_at",
        (
            int(revision),
            actor.sid,
            actor.assertion_id,
            key,
            digest,
            generation,
            Jsonb(movement.model_dump(mode="json")),
        ),
    ).fetchone()
    return PickRecord(
        revision=revision,
        actor=actor.sid,
        generation_id=generation,
        recorded_at=saved["recorded_at"].isoformat(),
        movement=movement,
    )

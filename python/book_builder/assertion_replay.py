"""Shared durable assertion reservation; independent from business idempotency."""

from uuid import UUID

from psycopg import sql
from psycopg.pq import TransactionStatus

from book_builder.bridge_assertions import CLOCK_ALLOWANCE_SECONDS, VerifiedAssertion

REPLAY_CAPACITY = 512
# A 10-second assertion plus clock allowance can overlap three normal
# polling rounds. Keep room for foreground work alongside those reservations.
# This bounds stored IDs only. Worker and connection limits are independent.
SERVICE_REPLAY_CAPACITY = 8192
MAX_RESERVATIONS = 16


def reserve_assertion(connection, namespace: str, issuer: str, verified: VerifiedAssertion) -> str | None:
    return reserve_assertions(connection, namespace, issuer, [verified])[0]


def reserve_assertions(connection, namespace: str, issuer: str, requests: list[VerifiedAssertion]) -> list[str | None]:
    """Reserve a bounded group at one instant under the transaction's replay guard.

    The caller commits before raising the returned rejection, preserving a clock
    rollback latch. Namespace is fixed by the host profile, never request input.
    Signature, request binding and enrolled database checks precede this call.
    """
    if namespace not in ("pilot", "companion_service"):
        raise ValueError("Unknown assertion namespace")
    if not 1 <= len(requests) <= MAX_RESERVATIONS:
        raise ValueError("Invalid assertion reservation count")
    if connection.info.transaction_status != TransactionStatus.INTRANS:
        raise ValueError("Assertion reservation requires an owned transaction")
    guard_table = sql.Identifier(namespace, "replay_guard")
    assertions = sql.Identifier(namespace, "assertions")
    guard = connection.execute(sql.SQL("SELECT * FROM {} WHERE singleton FOR UPDATE").format(guard_table)).fetchone()
    if not guard:
        raise ValueError("Missing enrolled assertion guard")
    # Sample the clock once *after* acquiring the guard. The update and
    # returned sample then share a round trip, even after a long lock wait.
    clock = connection.execute(
        sql.SQL(
            "WITH sample AS MATERIALIZED (SELECT extract(epoch FROM clock_timestamp())::float8 AS now) "
            "UPDATE {} SET latest_clock=greatest(latest_clock,sample.now), "
            "clock_failed=clock_failed OR sample.now < latest_clock-%s "
            "FROM sample WHERE singleton RETURNING latest_clock,clock_failed,sample.now"
        ).format(guard_table),
        (CLOCK_ALLOWANCE_SECONDS,),
    ).fetchone()
    if clock["clock_failed"]:
        return ["assertion_clock"] * len(requests)
    effective_now, now = clock["latest_clock"], clock["now"]
    capacity = SERVICE_REPLAY_CAPACITY if namespace == "companion_service" else REPLAY_CAPACITY
    pruned = False
    decisions = []
    for verified in requests:
        if (
            verified.expires_at + CLOCK_ALLOWANCE_SECONDS <= effective_now
            or verified.issued_at > now + CLOCK_ALLOWANCE_SECONDS
        ):
            decisions.append("assertion_time")
            continue
        if not pruned:
            connection.execute(sql.SQL("DELETE FROM {} WHERE expires_at <= %s").format(assertions), (effective_now,))
            pruned = True
        decisions.append(_claim(connection, assertions, capacity, issuer, verified))
    return decisions


def _claim(connection, assertions, capacity, issuer, verified):
    # The guard serializes capacity decisions. Count after pruning in the
    # previous statement, so a newly free slot is immediately reusable.
    decision = connection.execute(
        sql.SQL(
            "WITH room AS (SELECT count(*) < %s AS available FROM {entries}), "
            "saved AS (INSERT INTO {entries} (issuer,assertion_id,expires_at) "
            "SELECT %s,%s,%s FROM room WHERE available ON CONFLICT DO NOTHING RETURNING 1) "
            "SELECT available,EXISTS(SELECT FROM saved) AS inserted FROM room"
        ).format(entries=assertions),
        (capacity, issuer, UUID(hex=verified.assertion_id), verified.expires_at + CLOCK_ALLOWANCE_SECONDS),
    ).fetchone()
    if not decision["available"]:
        return "assertion_capacity"
    return None if decision["inserted"] else "assertion_replay"

"""Local write queue for offline operation (E10-S5).

Queues write operations when PostgreSQL is unreachable and replays them
on reconnection. Limits: max 100 operations, max 30 minutes old.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

log = logging.getLogger(__name__)

MAX_QUEUE_SIZE = 100
MAX_AGE_SECONDS = 30 * 60  # 30 minutes


@dataclass
class QueuedWrite:
    """A single queued write operation."""

    method: str
    params: dict[str, Any]
    queued_at: float = field(default_factory=time.time)

    @property
    def age_seconds(self) -> float:
        return time.time() - self.queued_at

    @property
    def is_expired(self) -> bool:
        return self.age_seconds > MAX_AGE_SECONDS


class WriteQueue:
    """Thread-safe local write queue with size and age limits.

    Usage::

        queue = WriteQueue()
        # When DB is down:
        ok = queue.enqueue("update_schedule_order", {"order_id": 1, "status": "issued"})
        # When DB comes back:
        results = queue.replay(executor_fn)
    """

    def __init__(self, max_size: int = MAX_QUEUE_SIZE):
        self._queue: deque[QueuedWrite] = deque()
        self._lock = threading.Lock()
        self._max_size = max_size

    @property
    def count(self) -> int:
        with self._lock:
            return len(self._queue)

    @property
    def is_full(self) -> bool:
        with self._lock:
            return len(self._queue) >= self._max_size

    def enqueue(self, method: str, params: dict[str, Any]) -> bool:
        """Add a write operation to the queue.

        Returns True if enqueued, False if queue is full.
        """
        with self._lock:
            # Prune expired entries first
            self._prune_expired()
            if len(self._queue) >= self._max_size:
                log.warning("Write queue full (%d items), rejecting %s", len(self._queue), method)
                return False
            self._queue.append(QueuedWrite(method=method, params=params))
            log.info("Queued write: %s (%d in queue)", method, len(self._queue))
            return True

    def replay(self, executor: Callable[[str, dict[str, Any]], Any]) -> dict[str, Any]:
        """Replay all queued writes using the provided executor function.

        Args:
            executor: Callable(method, params) -> result. Should raise on failure.

        Returns:
            Dict with 'replayed', 'failed', 'expired', 'errors' keys.
        """
        with self._lock:
            items = list(self._queue)
            self._queue.clear()

        replayed = 0
        failed = 0
        expired = 0
        errors: list[dict[str, str]] = []

        for item in items:
            if item.is_expired:
                expired += 1
                log.info("Skipping expired queued write: %s (%.0fs old)", item.method, item.age_seconds)
                continue
            try:
                executor(item.method, item.params)
                replayed += 1
            except Exception as exc:
                failed += 1
                errors.append({"method": item.method, "error": str(exc)})
                log.warning("Failed to replay queued write %s: %s", item.method, exc)

        result = {
            "replayed": replayed,
            "failed": failed,
            "expired": expired,
            "errors": errors,
        }
        if replayed > 0:
            log.info("Replayed %d queued writes (%d failed, %d expired)", replayed, failed, expired)
        return result

    def clear(self) -> int:
        """Clear all queued writes. Returns the number cleared."""
        with self._lock:
            count = len(self._queue)
            self._queue.clear()
            return count

    def _prune_expired(self) -> None:
        """Remove expired entries (called under lock)."""
        while self._queue and self._queue[0].is_expired:
            item = self._queue.popleft()
            log.info("Pruned expired queued write: %s", item.method)


# ── Retry decorator with exponential backoff ──────────────────────────

_BACKOFF_DELAYS = [0.1, 0.5, 2.0, 5.0]  # 100ms, 500ms, 2s, 5s

"""Test-only interval probes. No request values or user identities are retained."""

from collections import defaultdict
from contextlib import ExitStack, contextmanager
from functools import wraps
from threading import Lock
from time import monotonic
from unittest.mock import patch

from psycopg_pool import ConnectionPool
from shared_capacity_workload import percentile_ms

from book_builder.service.isolated_views import _Process


class StageTimings(ExitStack):
    def __init__(self):
        super().__init__()
        self.lock = Lock()
        self.durations = defaultdict(list)

    @contextmanager
    def measure(self, name):
        start = monotonic()
        try:
            yield
        finally:
            elapsed = monotonic() - start
            with self.lock:
                self.durations[name].append(elapsed)

    def function(self, target, method, metric):
        original = getattr(target, method)

        @wraps(original)
        def timed(*args, **kwargs):
            with self.measure(metric):
                return original(*args, **kwargs)

        self.enter_context(patch.object(target, method, timed))

    def enter(self, target, method, metric):
        """Measure acquisition and setup, excluding use and resource cleanup."""
        original = getattr(target, method)

        @wraps(original)
        @contextmanager
        def timed(*args, **kwargs):
            with ExitStack() as acquired:
                with self.measure(metric):
                    value = acquired.enter_context(original(*args, **kwargs))
                yield value

        self.enter_context(patch.object(target, method, timed))

    def attach(self, work, app):
        # Patched only inside an isolated benchmark process, between sign-in
        # and the independent fresh calculation used for verification.
        self.enter(work, "_short_slot", "short_connection")
        self.function(work.ops.admission, "admit", "employee_admission")
        self.function(ConnectionPool, "getconn", "database_lease")
        self.enter(work.ops.inventory, "_selection", "selection")
        self.enter(work.ops.inventory, "_entry", "view_ready")
        self.function(_Process, "reconfigure", "reconfigure")
        self.function(_Process, "read", "view_read")
        admit = app._admit_short

        @wraps(admit)
        async def admission(planning, arrived):
            with self.measure("backend_slot"):
                return await admit(planning, arrived)

        self.enter_context(patch.object(app, "_admit_short", admission))

    def summary(self):
        with self.lock:
            timings = {key: sorted(group) for key, group in self.durations.items()}
        return {
            name: {
                "samples": len(values),
                "p50_ms": percentile_ms(values, 0.5),
                "p95_ms": percentile_ms(values, 0.95),
                "p99_ms": percentile_ms(values, 0.99),
                "max_ms": percentile_ms(values, 1),
                "over_50_ms": sum(t > 0.05 for t in values),
            }
            for name, values in timings.items()
        }

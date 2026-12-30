"""Run the detached scale driver's timers on an independent machine.

The host uses the existing private loopback fixture. Only bounded action
indices, cursor deltas, HTTP statuses and aggregate measurements use these
pipes. Neither side opens a listener or accepts endpoints, paths or SQL.
"""

import asyncio
import json
import math
import os
import sys
from contextlib import ExitStack, contextmanager
from time import monotonic

import psutil

MAX_LINE = 8192


def _integer(value, limit):
    return type(value) is int and 0 <= value < limit


class StageInputs:
    """Validate each command before it can select a fixture employee."""

    def __init__(self, count, seconds, *, publication=False):
        self.count = count
        self.events = 2 if publication else 1
        self.seconds = seconds
        self.sequence = 0
        self.winner = None
        self.writes = set()
        self.reads = set()

    def accept(self, frame):
        if not isinstance(frame, list) or len(frame) != 4:
            raise ValueError("Expected one fixture action")
        seq, i, op, turn = frame
        if (
            not _integer(seq, self.count * self.seconds * 2)
            or seq != self.sequence
            or not _integer(i, self.count)
            or not _integer(turn, self.seconds)
        ):
            raise ValueError("Invalid fixture sequence or employee")
        if op == "read":
            slot = i + turn * self.count
            if slot >= self.count * self.seconds // 2 or slot in self.reads:
                raise ValueError("Invalid foreground slot")
            self.reads.add(slot)
        elif op in ("assign", "replay"):
            if turn or i > 1 or (i, op) in self.writes or (op == "replay" and i != self.winner):
                raise ValueError("Invalid write slot or replay")
            self.writes.add((i, op))
        elif not ((op == "poll" and turn <= self.events) or (op == "reload" and turn < self.events)):
            raise ValueError("Unknown fixture action")
        self.sequence += 1
        return i, op, turn


def verify_completion(results, count, seconds, reads, observed, *, refreshed=None):
    required = {"arrivals", "visible", "visible_p95_ms"}
    if refreshed is not None:
        required.add("refreshed")
    if not isinstance(results, dict) or set(results) != required:
        raise ValueError("Missing driver receipts")
    arrivals = results["arrivals"]
    expected = count * seconds // 2
    visible = results["visible"]
    delay = results["visible_p95_ms"]
    if (
        not isinstance(arrivals, dict)
        or set(arrivals)
        != {"scheduled", "not_issued", "busy_slots", "late_slots", "driver_late_p95_ms", "wall_seconds"}
        or not all(type(x) in (float, int) and math.isfinite(x) and x >= 0 for x in arrivals.values())
        or not all(
            _integer(arrivals[key], expected + 1) for key in ("scheduled", "not_issued", "busy_slots", "late_slots")
        )
        or not seconds - 2 / count - 0.01 <= arrivals["wall_seconds"] <= seconds + 45
        or arrivals["scheduled"] != expected
        or arrivals["not_issued"] + reads != expected
        or arrivals["busy_slots"] + arrivals["late_slots"] != arrivals["not_issued"]
        or not isinstance(visible, list)
        or any(not _integer(i, count) or i not in observed for i in visible)
        or len(set(visible)) != len(visible)
        or bool(visible) != (delay is not None)
        or (delay is not None and (type(delay) not in (float, int) or not 0 <= delay <= seconds * 1000))
    ):
        raise ValueError("Driver totals disagree with fixture observations")
    if refreshed is not None:
        after = results["refreshed"]
        if (
            not isinstance(after, list)
            or any(not _integer(i, count) or i not in refreshed or i not in visible for i in after)
            or len(set(after)) != len(after)
        ):
            raise ValueError("Missing independent source receipts")
    return results


def encode(frame):
    line = (json.dumps(frame, separators=(",", ":"), allow_nan=False) + "\n").encode("ascii")
    if len(line) > MAX_LINE:
        raise ValueError("Driver message too large")
    return line


@contextmanager
def nonblocking(*streams):
    """Use nonblocking descriptors on POSIX. Windows pipes can deny changes to their mode."""
    if os.name == "nt":
        yield
        return
    with ExitStack() as stack:
        for stream in streams:
            fd = stream.fileno()
            if os.get_blocking(fd):
                os.set_blocking(fd, False)
                stack.callback(os.set_blocking, fd, True)
        yield


async def pipe_io(operation, stream, arg):
    """One pending operation per fixture pipe. Drain it before releasing the descriptor."""
    fd = stream.fileno()
    if os.name != "nt":
        return operation(fd, arg)
    # Windows OpenSSH grants read/write only on the respective ends of its
    # private pipes. Leave blocking mode alone. If the peer stalls, cancelling
    # a Python task alone would leave the underlying synchronous I/O running.
    pending = asyncio.create_task(asyncio.to_thread(operation, fd, arg))
    try:
        return await asyncio.shield(pending)
    except asyncio.CancelledError:
        import ctypes
        import msvcrt
        from ctypes.wintypes import HANDLE

        handle = HANDLE(msvcrt.get_osfhandle(fd))
        while not pending.done():
            # Cancellation may precede submission by the executor, or race
            # normal completion. The task is the only writer or only reader.
            ctypes.windll.kernel32.CancelIoEx(handle, None)
            await asyncio.wait({pending}, timeout=0.02)
        await asyncio.gather(pending, return_exceptions=True)
        raise


async def frames(source):
    pending = bytearray()
    while True:
        try:
            chunk = await pipe_io(os.read, source, MAX_LINE + 1 - len(pending))
        except BlockingIOError:
            await asyncio.sleep(0.001)
            continue
        if not chunk:
            if pending:
                raise ValueError("Truncated fixture action")
            return
        pending.extend(chunk)
        while (end := pending.find(b"\n")) >= 0:
            if end >= MAX_LINE:
                raise ValueError("Oversized fixture action")
            yield json.loads(pending[:end])
            del pending[: end + 1]
        if len(pending) >= MAX_LINE:
            raise ValueError("Oversized fixture action")


async def serve(count, seconds, dispatch, source, sink, *, publication=False):
    """Execute just one stage. Drain work on EOF, never retry a missing command."""
    inputs = StageInputs(count, seconds, publication=publication)
    observed = set()
    refreshed = set() if publication else None
    active = set()
    writing = asyncio.Lock()

    async def send(frame):
        data = memoryview(encode(frame))
        async with writing:
            while data:
                try:
                    sent = await pipe_io(os.write, sink, data)
                except BlockingIOError:
                    sent = 0
                if not sent:
                    await asyncio.sleep(0.001)
                data = data[sent:]

    async def reply(seq, i, op, turn):
        code, hint = await dispatch(i, op, turn)
        if op == "assign" and code == 200:
            inputs.winner = i
        if op == "reload" and code == 200:
            (refreshed if turn else observed).add(i)
        await send([seq, code, hint])

    final = None
    with nonblocking(source, sink):
        async with asyncio.timeout(seconds + 60), asyncio.TaskGroup() as tasks:
            await send({"ready": count, "seconds": seconds, "publication": publication})
            async for frame in frames(source):
                if isinstance(frame, dict):
                    final = frame
                    break
                if len(active) >= 2 * count + 4:
                    raise ValueError("Too many in-flight fixture actions")
                args = inputs.accept(frame)
                task = tasks.create_task(reply(frame[0], *args))
                active.add(task)
                task.add_done_callback(active.discard)
    if final is None:
        raise EOFError("Independent driver disconnected")
    return verify_completion(final, count, seconds, len(inputs.reads), observed, refreshed=refreshed)


async def host(count, seconds, dispatch, *, publication=False):
    return await serve(count, seconds, dispatch, sys.stdin.buffer, sys.stdout.buffer, publication=publication)


def valid_receipt(op, status, hint, *, publication=False):
    if not _integer(status, 600) or 0 < status < 100:
        return False
    if op == "poll":
        return type(hint) is bool and (status == 200 or hint is False)
    if op == "read" and status == 200 and hint is not None:
        return (
            isinstance(hint, list)
            and len(hint) == 2
            and _integer(hint[1], 2)
            and (_integer(hint[0], 2) or (publication and type(hint[0]) is int and hint == [2, 1]))
        )
    return hint is None


class Driver:
    """Multiplex strictly numbered requests. Never send client credentials or part data."""

    def __init__(self, process, *, publication=False):
        self.process = process
        self.publication = publication
        self.sequence = 0
        self.pending = {}
        self.records = []

    async def receive(self):
        while True:
            line = await self.process.stdout.readline()
            if not line:
                raise EOFError("Fixture stopped without a receipt")
            if len(line) > MAX_LINE or not line.endswith(b"\n"):
                raise ValueError("Truncated or oversized receipt")
            frame = json.loads(line)
            if not isinstance(frame, list) or len(frame) != 3:
                raise ValueError("Invalid fixture receipt")
            seq, status, hint = frame
            if not _integer(seq, self.sequence) or seq not in self.pending:
                raise ValueError("Unmatched fixture receipt")
            op, waiting = self.pending[seq]
            if not valid_receipt(op, status, hint, publication=self.publication):
                raise ValueError("Receipt does not match the requested action")
            del self.pending[seq]
            waiting.set_result((status, hint))

    async def call(self, employee, op, turn):
        start = monotonic()
        seq = self.sequence
        self.sequence += 1
        future = asyncio.get_running_loop().create_future()
        self.pending[seq] = (op, future)
        self.process.stdin.write(encode([seq, employee, op, turn]))
        await self.process.stdin.drain()
        status, hint = await future
        self.records.append((op, "all", status, "", monotonic() - start))
        return status, hint

    async def stage(self, count, seconds):
        from measure_interactive_scale import drive
        from shared_capacity_workload import summarize

        async with asyncio.timeout(seconds + 45), asyncio.TaskGroup() as tasks:
            reader = tasks.create_task(self.receive())
            try:
                result = await drive(count, seconds, self.call, publication=self.publication)
                if self.pending:
                    raise RuntimeError("Unacknowledged actions")
            finally:
                reader.cancel()
        self.process.stdin.write(encode(result))
        await self.process.stdin.drain()
        return {op: summary["all"] for op, summary in summarize(self.records).items()}


def qualifies(stage, seconds):
    """A host success alone cannot qualify a two-machine stage."""
    count = stage["employees"]
    planned = count * seconds // 2
    host, driver = stage["phases"], stage["driver"]

    def replies(report, name):
        return report.get(name, {}).get("responses", {})

    def foreground(report, name):
        elapsed = report.get(name, {}).get("p95_ms")
        return replies(report, name) == {"200": planned} and type(elapsed) in (int, float) and 0 <= elapsed < 250

    def enough(available, minimum):
        return type(available) in (float, int) and math.isfinite(available) and available >= minimum

    checks = replies(driver, "poll").get("200", 0)
    publication = stage.get("publication")
    reload_count = count if publication is None else 2 * count
    return (
        stage["successful"]
        and enough(stage.get("driver_free_low_MiB"), 512)
        and enough(stage.get("resources", {}).get("minimum_host_available_MiB"), 2048)
        and stage["arrivals"]["scheduled"] == planned
        and stage["arrivals"]["not_issued"] == 0
        and stage["employees_with_verified_type"] == stage["employees_with_verified_quantities"] == count
        and stage["conflict_and_replay_verified"]
        and foreground(host, "mixed")
        and foreground(driver, "read")
        and checks > 0
        and replies(driver, "poll") == replies(host, "events") == {"200": checks}
        and (publication is None or publication.get("employees_reloaded") == count)
        and replies(driver, "reload") == replies(host, "after edit") == {"200": reload_count}
        and replies(driver, "assign") == {"200": 1, "409": 1}
        and replies(driver, "replay") == {"200": 1}
        and replies(host, "change") == {"200": 2, "409": 1}
    )


async def measure_driver(process, count, seconds, *, publication):
    """Keep independent, per-stage evidence of available memory on the driver."""
    samples = []

    async def monitor():
        while True:
            samples.append(psutil.virtual_memory().available)
            await asyncio.sleep(1)

    async with asyncio.TaskGroup() as group:
        watcher = group.create_task(monitor())
        try:
            summary = await Driver(process, publication=publication).stage(count, seconds)
        finally:
            watcher.cancel()
    return summary, round(min(samples) / 2**20, 1)


async def run_driver(process, stages, seconds, *, publish_source=False):
    """Use a preconnected no-TTY subprocess with separate stdout and stderr."""
    measurements = []
    for count in stages:
        publication = publish_source and count == stages[-1]
        while True:
            line = await asyncio.wait_for(process.stdout.readline(), 300)
            if not line:
                raise EOFError("Detached host did not start the requested stage")
            if line.startswith(b"Preparing "):
                continue
            if line.startswith(b"Detached fixture failure:"):
                raise RuntimeError("Fixture preparation failed. Check the private test log on the host.")
            message = json.loads(line)
            if message.get("employees") and measurements and message["employees"] == stages[len(measurements) - 1]:
                continue
            if message != {"ready": count, "seconds": seconds, "publication": publication}:
                raise ValueError("Stage parameters did not match")
            break
        timing = await measure_driver(process, count, seconds, publication=publication)
        measurements.append(timing)
    process.stdin.close()
    # A successful run has a separate, final host report after cluster shutdown.
    while line := await asyncio.wait_for(process.stdout.readline(), 180):
        message = json.loads(line)
        if "stages" in message:
            if (
                len(message["stages"]) != len(stages)
                or message["sampled_owned_processes_after_shutdown"] != 0
                or message["seconds_per_stage"] != seconds
            ):
                raise ValueError("Incomplete or unclean server run")
            for count, measured, stage in zip(stages, measurements, message["stages"], strict=True):
                if stage["employees"] != count or ("publication" in stage) != (publish_source and count == stages[-1]):
                    raise ValueError("Stage order changed")
                stage["driver"], stage["driver_free_low_MiB"] = measured
                stage["paired_successful"] = qualifies(stage, seconds)
            message["paired_successful"] = all(row["paired_successful"] for row in message["stages"])
            return message
    raise EOFError("Missing host cleanup confirmation")


if __name__ == "__main__":
    from pathlib import Path

    # The portable test kit keeps its privately bundled PostgreSQL next
    # to its Python. Normal developer environments already have it on PATH.
    root = Path(__file__).resolve(strict=True).parents[4]
    sys.path.insert(0, str(root / "python"))
    os.environ["PYTHONPATH"] = os.pathsep.join((str(root / "python"), str(Path(__file__).resolve().parent)))
    os.environ["PCMRP_DATA_PATH"] = str(root / "no-operational-inputs")
    postgres = Path(sys.executable).parent.parent / "payload" / "postgres" / "bin"
    if (postgres / "pg_ctl.exe").is_file():
        os.environ["PATH"] = str(postgres) + os.pathsep + os.environ["PATH"]

    from measure_interactive_scale import main

    main(paired_driver=host)

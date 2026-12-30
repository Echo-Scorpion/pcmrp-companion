"""Fixed-rate desktop reads and concurrent classification edits on a detached Windows service.

This complements measure_shared_capacity's sign-in, IIS, publication and document
checks. It has no gateway, DSN or server address switch. Only the local test
employees and disposable database are changed. Outputs contain aggregate timings.
"""

import argparse
import asyncio
import json
import logging
import os
import random
import tempfile
from collections import Counter, deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager, nullcontext
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from queue import LifoQueue
from threading import BoundedSemaphore, Lock
from time import monotonic
from uuid import uuid4

from measure_shared_capacity import DenialTimings, private_directory, processes_remaining, sample, sampling_process
from scale_timings import StageTimings
from shared_capacity_fixture import detached
from shared_capacity_workload import Workload, percentile_ms, summarize

from book_builder.bounded_http import (
    COMPANION_PLAN_SLOTS,
    COMPANION_PLAN_WAITERS,
    COMPANION_SHORT_SLOTS,
    COMPANION_SHORT_WAITERS,
)
from book_builder.service.admission import PLANNING_ROUTES
from book_builder.service.api import InventoryRow
from book_builder.service.bom_direct_transport import local_path, require_system_drive
from book_builder.service.inventory import InventoryQuery
from book_builder.service.inventory_view import LocalInventoryViews
from pcmrp.models import TicketType
from pcmrp.production_planning import planning_as_of_date


class GatewayBusy(RuntimeError):
    pass


class PooledWorkload(Workload):
    """Model IIS's short lane only. No Windows authentication or gateway timing claims.

    Each exchange still signs the exact request with the current subject.
    This mode runs no streams, document transfers or concurrent sign-ins.
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.slots = LifoQueue(maxsize=COMPANION_SHORT_SLOTS)
        for _ in range(self.slots.maxsize):
            self.slots.put(None)
        self.admission = BoundedSemaphore(COMPANION_SHORT_SLOTS)
        self.planning = BoundedSemaphore(COMPANION_PLAN_SLOTS)
        self.waiters = BoundedSemaphore(COMPANION_SHORT_WAITERS)
        self.planning_waiters = BoundedSemaphore(COMPANION_PLAN_WAITERS)
        self._counts = Counter()
        self._lock = Lock()

    def count(self, key):
        with self._lock:
            self._counts[key] += 1

    def counts(self):
        with self._lock:
            return self._counts.copy()

    @contextmanager
    def _short_slot(self, path):
        """Model both gateway limits with one shared 1.5-second queue deadline."""
        deadline = monotonic() + 1.5
        planned = path in PLANNING_ROUTES
        waiting = False
        with ExitStack() as active, ExitStack() as queue:
            for gate in [self.planning, self.admission] if planned else [self.admission]:
                if not gate.acquire(blocking=False):
                    if not waiting:
                        for slots in [self.waiters, self.planning_waiters] if planned else [self.waiters]:
                            if not slots.acquire(blocking=False):
                                raise GatewayBusy("full")
                            queue.callback(slots.release)
                        waiting = True
                    if not gate.acquire(timeout=max(0, deadline - monotonic())):
                        raise GatewayBusy("timeout")
                active.callback(gate.release)
            queue.close()
            yield

    @contextmanager
    def connection(self, endpoint, path):
        if endpoint != self.port or self.gateway_port or path in ("/auth/sign-in", "/events"):
            raise RuntimeError("Pooled simulation only supports the detached short lane")
        with self._short_slot(path):
            slot = self.slots.get_nowait()
            conn = None
            try:
                if slot:
                    conn, returned = slot
                    if monotonic() - returned >= 3 or conn.sock is None:
                        conn.close()
                        conn = None
                self.count("reused" if conn else "opened")
                if conn is None:
                    conn = self.new_connection(endpoint, path)
                yield conn
            except BaseException:
                if conn is not None:
                    conn.close()
                    conn = None
                raise
            finally:
                self.slots.put_nowait((conn, monotonic()) if conn else None)

    def _exchange(self, *args):
        try:
            return super()._exchange(*args)
        except GatewayBusy as busy:
            self.count(str(busy))
            return 503, {"error": "capacity"}

    def close(self):
        for _ in range(self.slots.maxsize):
            slot = self.slots.get_nowait()
            if slot:
                slot[0].close()


def check_quantities(samples, expected, original, component):
    """Never print or persist customer rows. Compare every field, including planning and sizing."""
    if component is not None:

        def balance(rows):
            return next(row["to_make"] for row in rows if row["partno"] == component)

        if balance(original) == balance(expected):
            raise RuntimeError("Selected assembly caused no change in the component shortage")
    if any(rows != expected for rows in samples):
        raise RuntimeError("Employee received different quantities from fresh planning")
    return len(samples)


@dataclass(frozen=True)
class PlanningCheck:
    generation_id: str
    policy_revision: str
    query: dict
    original: list[dict]
    component: str | None
    samples: list[list[dict]]
    business_date: str


def verify_planning(ops, sources, observed: PlanningCheck, refreshed: PlanningCheck | None = None):
    # Run after the timed stage, independently of the retained worker and its
    # projection caches. Reopen the exact committed policy and sealed generation.
    if planning_as_of_date() != observed.business_date:
        raise RuntimeError("Detached stage crossed the planning business date")
    selected = ops.inventory.policy.for_refresh()
    final = refreshed or observed
    if selected.generation_id != final.generation_id or str(selected.revision) != observed.policy_revision:
        raise RuntimeError("The final planning selection differs from the winning command")
    second = sources.retained(final.generation_id) if refreshed else None
    if refreshed and (
        second.prior_generation != observed.generation_id
        or refreshed.policy_revision != observed.policy_revision
        or refreshed.business_date != observed.business_date
    ):
        raise RuntimeError("The new source did not follow the verified selection")
    verified = verify_rows(sources.retained(observed.generation_id).generation, selected.values, observed)
    if refreshed:
        verified = min(verified, verify_rows(second.generation, selected.values, refreshed))
    return verified


def verify_rows(source, values, observed):
    with LocalInventoryViews().open(source, values, date.fromisoformat(observed.business_date)) as fresh:
        params = InventoryQuery.model_validate_json(json.dumps(observed.query)).model_dump(mode="json")
        items = fresh.read("query", params)["result"]["items"]
        expected = [InventoryRow.model_validate_json(json.dumps(row)).model_dump(mode="json") for row in items]
    return check_quantities(observed.samples, expected, observed.original, observed.component)


def write_timings(records):
    def elapsed(action, status):
        return next(
            (
                round(seconds * 1000, 1)
                for phase, name, code, _, seconds in records
                if phase == "change" and name == action and code == status
            ),
            None,
        )

    return {
        "confirmed_ms": elapsed("assign", 200),
        "conflict_ms": elapsed("assign", 409),
        "replay_ms": elapsed("replay", 200),
    }


def check_assignment(page, generation, revision, number, target, component=None, *, introduced=None):
    rows = page["result"]["items"]
    expected = {number} if component is None else {number, component}
    if introduced:
        expected.add(introduced)
    assignments = {row["partno"]: row["parttype"] for row in rows}
    if (
        page["generation_id"] != generation
        or page["policy_revision"] != revision
        or len(rows) != len(expected)
        or set(assignments) != expected
        or assignments.get(number) != target
    ):
        raise RuntimeError("Employee received the wrong part, type, policy or source after the acknowledged edit")


class ActiveCatalog:
    """Model the desktop's cursor hint without skipping any requested action."""

    def __init__(self):
        self.last_read = 0
        self.latest_hint = 0
        self.wake = asyncio.Event()

    def observe(self, cursor, revision, *, seen):
        if cursor > int(seen):
            self.latest_hint = max(self.latest_hint, cursor)
            self.wake.set()
        elif cursor == int(seen) and revision == min(int(seen), 1):
            self.last_read = monotonic()

    def reloaded(self, cursor):
        # The desktop rechecks the completed read before following a cursor.
        # Discard duplicate hints without losing a newer source notification.
        if self.latest_hint <= cursor:
            self.wake.clear()
        else:
            self.wake.set()

    def remaining(self, start, interval):
        return max(0, self.last_read + interval - monotonic()) if self.last_read > start else 0

    async def wait(self, delay):
        start = monotonic()
        try:
            await asyncio.wait_for(self.wake.wait(), delay)
        except TimeoutError:
            if extension := self.remaining(start, delay):
                try:
                    await asyncio.wait_for(self.wake.wait(), extension)
                except TimeoutError:
                    pass


async def fixed_rate(count, seconds, read):
    """One scheduled foreground action per employee every two seconds.

    Count missed opportunities explicitly to avoid hiding saturation by
    offering less work when the service slows down. Only one outstanding
    foreground action per desktop. Its poll runs independently.
    """
    start = monotonic()
    pending, late = {}, []
    busy_slots = late_slots = 0
    total = count * seconds // 2

    async with asyncio.TaskGroup() as requests:
        for turn in range(total):
            due = start + turn * 2 / count
            await asyncio.sleep(max(0, due - monotonic()))
            delay = monotonic() - due
            late.append(delay)
            i = turn % count
            if delay > 1:
                late_slots += 1
                continue
            if i in pending and not pending[i].done():
                busy_slots += 1
                continue
            pending[i] = requests.create_task(read(i, turn // count))
    return {
        "scheduled": total,
        "not_issued": busy_slots + late_slots,
        "busy_slots": busy_slots,
        "late_slots": late_slots,
        "driver_late_p95_ms": percentile_ms(sorted(late), 0.95),
        "wall_seconds": round(monotonic() - start, 2),
    }


def visibility(visible, committed, cutoff):
    """Do not credit a late reload or measure from the slower losing writer."""
    seen = [at for at in visible.values() if at <= cutoff]
    delays = sorted(max(0, at - committed) for at in seen) if committed is not None else []
    return len(seen), percentile_ms(delays, 0.95)


async def drive(count, seconds, dispatch, *, publication=False):
    """Run the clocks, employees and deadlines here, with no access to the fixture."""
    finished = asyncio.Event()
    visible = {}
    refreshed = {}
    steps = [visible, refreshed] if publication else [visible]
    committed = None
    heads = [ActiveCatalog() for _ in range(count)]

    def seen(i):
        return sum(i in step for step in steps)

    async def read(i, turn):
        status, position = await dispatch(i, "read", turn)
        if status == 200 and position is not None:
            heads[i].observe(*position, seen=seen(i))

    async def watch(i):
        rng = random.Random(361 + i)
        delay = rng.uniform(0.1, 5)
        head = heads[i]
        while not finished.is_set():
            await head.wait(delay)
            if finished.is_set():
                return
            delay = rng.uniform(4, 6)
            changed = head.wake.is_set()
            head.wake.clear()
            cursor = seen(i)
            if not changed:
                status, notice = await dispatch(i, "poll", cursor)
                changed = status == 200 and notice
            if changed and cursor < len(steps):
                code, _ = await dispatch(i, "reload", cursor)
                if code == 200:
                    steps[cursor][i] = monotonic()
                    head.reloaded(cursor + 1)

    async def write(i):
        nonlocal committed
        code, _ = await dispatch(i, "assign", 0)
        if code == 200 and committed is None:
            committed = monotonic()
        return code

    cutoff = monotonic() + seconds
    async with asyncio.TaskGroup() as group:
        for i in range(count):
            group.create_task(watch(i))
        foreground = group.create_task(fixed_rate(count, seconds, read))
        try:
            await asyncio.sleep(seconds / 3)
            changes = await asyncio.gather(group.create_task(write(0)), group.create_task(write(1)))
            if changes.count(200) > 1:
                raise RuntimeError("Two writers succeeded from a single revision")
            if 200 in changes:
                await dispatch(changes.index(200), "replay", 0)
            arrivals = await foreground
        finally:
            finished.set()
            for head in heads:
                head.wake.set()
    _, visible_ms = visibility(visible, committed, cutoff)
    receipts = {
        "arrivals": arrivals,
        "visible": sorted(i for i, at in visible.items() if at <= cutoff),
        "visible_p95_ms": visible_ms,
    }
    if publication:
        receipts["refreshed"] = sorted(i for i, at in refreshed.items() if at <= cutoff)
    return receipts


def catalog_position(status, page, generation, cursor, revision, *, successor=None):
    """Only a position relative to the known selection crosses the driver link."""
    if status != 200:
        return None
    if successor is None and (page.get("generation_id") != generation or "freshness" not in page):
        return None
    delta = int(page["cursor"]) - cursor, int(page["policy_revision"]) - int(revision)
    if successor is not None:
        expected = {(0, 0): generation, (1, 1): generation, (2, 1): successor}
        if "freshness" not in page or delta not in expected or page.get("generation_id") != expected[delta]:
            raise RuntimeError("A catalog read mixed different generations or policy revisions")
    return delta


def introduced_part(first, second):
    """Require a visible source change in addition to checking generation metadata."""

    def numbers(snapshot):
        with snapshot.open_reader() as (reader, _):
            return {row[0] for row in reader.snapshot.conn.execute("SELECT partno FROM partmast WHERE partno<>''")}

    added = numbers(second) - numbers(first)
    if not added:
        raise RuntimeError("The publication scenario needs a new part in the second detached source")
    return min(added)


async def publish_on_timer(inventory, successor, generation, initial_cursor, delay):
    """Publish the second sealed copy on the host clock, independently of the driver."""
    await asyncio.sleep(delay)
    start = monotonic()
    receipt = await asyncio.to_thread(inventory.publish_refresh, successor, expected_generation=generation)
    published = monotonic()
    if (
        receipt.generation.generation_id != successor.generation_id
        or receipt.prior_generation != generation
        or receipt.cursor != initial_cursor + 2
    ):
        raise RuntimeError("Detached source publication did not follow exactly one classification change")
    return published, round(published - start, 3)


async def stage(work, count, seconds, *, material=False, active_catalog=False, driver=drive, publication=None):
    business_date = planning_as_of_date()
    number = work.parts["assembly" if material else "component"]
    component = work.parts["component"] if material else None
    numbers = [number, component] if material else [number]
    successor, added = publication if publication else (None, None)
    following = successor.generation_id if successor else None
    requested = numbers + [added] if publication else numbers
    query = {
        "column_filters": {"partno": {"type": "set", "values": requested}},
        "limit": len(requested),
        "include_demand_breakdown": True,
        "include_purchase_sizing": True,
    }
    samples = {}
    after_refresh = {}
    refreshed_at = {}
    actor = work.actors[0]
    status, policy = await work.call(actor, "open policy", "/policy", phase="warm")
    code, original = await work.call(actor, "open part", "/inventory/query", query, phase="warm")
    if status != 200 or code != 200 or original["policy_revision"] != policy["policy_revision"]:
        raise RuntimeError("Detached starting selection unavailable")
    before = original["result"]["items"]
    if {row["partno"] for row in before} != set(numbers):
        raise RuntimeError("The detached selection needs an unambiguous part and component")
    previous = next(row["parttype"] for row in before if row["partno"] == number)
    names = [row["name"] for row in policy["values"]["part_types"]]
    if material:
        # Select registered built-ins whose sourcing policies alternate this
        # actual open assembly between buying finished and building in-house.
        wanted = TicketType.ASSEMBLY if previous.strip().upper() == TicketType.PURCHASED else TicketType.PURCHASED
        target = next((name for name in names if name.strip().upper() == wanted), None)
        if target is None:
            raise RuntimeError("The detached material scenario needs registered Assembly and Purchased types")
    else:
        target = next(name for name in names if name != previous)
    revision = str(int(policy["policy_revision"]) + 1)
    generation = original["generation_id"]
    initial_cursor = int(original["cursor"])
    first, attempts = len(work.records), len(work.attempts)
    commands = [str(uuid4()), str(uuid4())]
    changes = {}
    write_ok = False

    async def dispatch(i, operation, turn):
        nonlocal write_ok
        user = work.actors[i]
        if operation == "read":
            action = work.action(i + 7 * turn, i + turn)
            status, page = await work.call(user, *action, phase="mixed")
            hint = None
            if active_catalog and action[1] in PLANNING_ROUTES:
                if status == 200 and page.get("context") != work.contexts[user]:
                    raise RuntimeError("Catalog reply did not identify the active employee")
                hint = catalog_position(
                    status, page, generation, initial_cursor, policy["policy_revision"], successor=following
                )
            return status, hint
        if operation == "poll":
            status, notice = await work.call(
                user, "poll", "/events/poll", phase="events", cursor=str(initial_cursor + turn)
            )
            return status, status == 200 and int(notice["next_cursor"]) > initial_cursor + turn
        if operation == "reload":
            code, page = await work.call(user, "reload", "/inventory/query", query, phase="after edit")
            if code == 200:
                if int(page["cursor"]) != initial_cursor + turn + 1:
                    raise RuntimeError("Reload did not observe the expected cursor")
                if turn:
                    check_assignment(page, following, revision, number, target, component, introduced=added)
                    after_refresh[i] = page["result"]["items"]
                    refreshed_at[i] = monotonic()
                else:
                    check_assignment(page, generation, revision, number, target, component)
                    samples[i] = page["result"]["items"]
            return code, None
        if operation not in ("assign", "replay") or i not in (0, 1):
            raise ValueError("Unknown fixture action")
        body = {
            "expected_context": work.contexts[user],
            "expected_revision": policy["policy_revision"],
            "parts": [{"part_number": number, "ticket_type": target}],
        }
        response = await work.call(
            user, operation, "/policy/classifications", body, phase="change", identity=commands[i]
        )
        code, saved = response
        if operation == "assign":
            changes[i] = response
            if code == 200 and (
                saved["status"] != "applied"
                or saved["policy_revision"] != revision
                or int(saved["cursor"]) != initial_cursor + 1
            ):
                raise RuntimeError("Unexpected policy revision or duplicate event")
        else:
            if code == 200 and response != changes[i]:
                raise RuntimeError("Replay changed the original receipt")
            other, result = changes[1 - i]
            write_ok = code == 200 and other == 409 and result.get("status") == "stale_revision"
        return code, None

    async with asyncio.TaskGroup() as group:
        if publication:
            refresh = group.create_task(
                publish_on_timer(work.ops.inventory, successor, generation, initial_cursor, seconds * 0.60)
            )
        completed = await driver(count, seconds, dispatch, publication=bool(publication))
    arrivals = completed["arrivals"]
    seen = completed["visible"]
    observed = len(seen)
    visible_ms = completed["visible_p95_ms"]
    records = work.records[first:]
    latency = summarize([(p, "all", s, r, t) for p, _, s, r, t in records])
    failures = sum(s != 200 for p, _, s, _, _ in records if p != "change")
    result = {
        "employees": count,
        "arrivals": arrivals,
        "phases": {name: row["all"] for name, row in latency.items()},
        "first_and_retry_attempts": dict(Counter(status for _, _, status, _, _ in work.attempts[attempts:])),
        "actions": summarize(records).get("mixed", {}),
        "write_timings": write_timings(records),
        "conflict_and_replay_verified": write_ok,
        "employees_with_verified_type": observed,
        "visible_p95_ms": visible_ms,
        "successful": write_ok and observed == count and not failures and not arrivals["not_issued"],
    }
    original_check = PlanningCheck(
        generation_id=generation,
        policy_revision=revision,
        query=query,
        original=before,
        component=component,
        samples=[samples[i] for i in seen],
        business_date=business_date,
    )
    refreshed = None
    if publication:
        published, elapsed = refresh.result()
        received = completed["refreshed"]
        lags = sorted(max(0, refreshed_at[i] - published) for i in received)
        result["publication"] = {
            "publish_seconds": elapsed,
            "employees_reloaded": len(received),
            "reloaded_p95_ms": percentile_ms(lags, 0.95),
        }
        result["successful"] &= len(received) == count
        refreshed = PlanningCheck(
            generation_id=following,
            policy_revision=revision,
            query=query,
            original=[],
            component=None,
            samples=[after_refresh[i] for i in received],
            business_date=business_date,
        )
    return result, original_check, refreshed


async def run(directory, args, identities, *, paired_driver=None):
    results = []
    loop = asyncio.get_running_loop()
    with (
        ThreadPoolExecutor(max_workers=128, thread_name_prefix="detached-client") as pool,
        sampling_process(identities) as observer,
    ):
        loop.set_default_executor(pool)
        async with detached(directory, args) as (ops, key, port, parts, first, second, sources, cluster, app, _, cases):
            publication = (second, introduced_part(first.generation, second)) if args.publish_source else None
            workload = PooledWorkload if args.pooled else Workload
            work = workload(ops, key, port, directory, parts, cases=cases)
            with nullcontext() if not args.pooled else closing(work):
                activations = deque(maxlen=55)
                for count in args.stages:
                    print(f"Preparing {count} distinct employees", flush=True)
                    for goal in range(len(work.actors) + 1, count + 1):
                        # Preserve anonymous sign-in throttling even for the synthetic
                        # fixture. Count from each completed activation, outside timing.
                        if len(activations) == activations.maxlen:
                            await asyncio.sleep(max(0, 61 + activations[0] - monotonic()))
                        await work.provision(goal, assign_types=True)
                        activations.append(monotonic())
                    starting = work.counts() if args.pooled else None
                    stop = asyncio.Event()
                    metrics = asyncio.create_task(sample(cluster, stop, identities, None, observer))
                    denials = DenialTimings()
                    logger = logging.getLogger("book_builder.bounded_http")
                    previous = logger.propagate
                    logger.addHandler(denials)
                    logger.propagate = False
                    try:
                        with StageTimings() as timings:
                            if paired_driver is not None:
                                timings.attach(work, app)
                            result, observed, refreshed = await stage(
                                work,
                                count,
                                args.seconds,
                                material=args.material_change,
                                active_catalog=args.active_catalog,
                                driver=paired_driver or drive,
                                publication=publication if count == args.stages[-1] else None,
                            )
                        if paired_driver is not None:
                            result["intervals"] = timings.summary()
                    finally:
                        logger.removeHandler(denials)
                        logger.propagate = previous
                        stop.set()
                        resources = await metrics
                    result["material_change"] = args.material_change
                    result["active_catalog"] = args.active_catalog
                    verified = 0
                    if result["conflict_and_replay_verified"]:
                        verified = await asyncio.to_thread(verify_planning, ops, sources, observed, refreshed)
                    result["employees_with_verified_quantities"] = verified
                    result["successful"] &= verified == count
                    result["backend_capacity_diagnostics"] = denials.summary()
                    if args.pooled:
                        result["short_lane"] = dict(work.counts() - starting)
                    result["resources"] = resources
                    results.append(result)
                    print(
                        json.dumps({k: v for k, v in result.items() if k not in ("resources", "actions")}), flush=True
                    )
                if any(app._active.values()):
                    raise RuntimeError("Request lanes did not drain")
    return {"stages": results, "seconds_per_stage": args.seconds, "distinct_cases": len(cases), "pooled": args.pooled}


def output_path(candidate):
    parent = local_path(candidate.parent)
    require_system_drive(candidate, parent.drive)
    if candidate.exists():
        raise ValueError("Choose a new local output file")
    return candidate


def main(*, paired_driver=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stages", type=int, nargs="+", default=[10, 30, 60, 100])
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument(
        "--publish-source",
        action="store_true",
        help="Publish a sealed source containing a new part during the final stage",
    )
    parser.add_argument(
        "--active-catalog",
        action="store_true",
        help="Use successful foreground catalog cursors to trigger an early refresh or defer one redundant poll",
    )
    parser.add_argument(
        "--material-change",
        action="store_true",
        help="Require an actual component shortage change after switching an open assembly between make and buy",
    )
    parser.add_argument(
        "--pooled", action="store_true", help="Model the Companion gateway's short connections and bounded queue"
    )
    for name in ("payload", "first", "second", "policy", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    if args.publish_source and (not args.active_catalog or args.seconds < 60):
        parser.error("Source publication needs an active catalog and at least 60 seconds")
    if paired_driver is not None and (not args.pooled or not args.active_catalog):
        parser.error("A paired stage requires the pooled short lane and active catalog")
    if (
        os.name != "nt"
        or args.stages != sorted(set(args.stages))
        or not 2 <= min(args.stages) <= max(args.stages) <= 120
    ):
        parser.error("Requires increasing Windows employee counts from 2 through 120")
    if not 30 <= args.seconds <= 300:
        parser.error("Specify 30 to 300 seconds per stage")
    args.iis = False
    args.vary_items = True
    for path in (Path(tempfile.gettempdir()), args.payload, args.first, args.second, args.policy):
        local_path(path)
    args.output = output_path(args.output)
    identities = set()
    with private_directory() as directory:
        report = asyncio.run(run(directory, args, identities, paired_driver=paired_driver))
        report["sampled_owned_processes_after_shutdown"] = processes_remaining(identities, 15)
        if report["sampled_owned_processes_after_shutdown"]:
            raise RuntimeError("Sampled test processes survived shutdown")
    with args.output.open("x", encoding="utf-8") as results:
        json.dump(report, results, indent=2)
        results.write("\n")
    if paired_driver is not None:
        print(json.dumps(report, separators=(",", ":")), flush=True)
    if not all(row["successful"] for row in report["stages"]):
        raise SystemExit(1)


if __name__ == "__main__":
    main()

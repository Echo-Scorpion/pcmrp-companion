"""Run 10 or 30 authenticated employees on an exclusively owned detached service.

Requires the service's Windows Python test environment, psutil, PostgreSQL
binaries and a matching unpacked service payload with its native workers.
PYTHONPATH must select the backend commit to measure. No live URL or DSN input.
"""

import argparse
import asyncio
import ctypes
import hashlib
import json
import logging
import math
import os
import platform
import subprocess
import tempfile
import traceback
from collections import Counter, defaultdict
from collections.abc import Iterable
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime
from multiprocessing import get_context
from pathlib import Path
from time import monotonic, sleep

import psutil
import psycopg
from pilot_tests.test_service_policy import ADMIN
from shared_capacity_fixture import detached
from shared_capacity_gateway import (
    DEFAULT_IIS_PROFILE,
    IIS_PROFILES,
    IisRehearsalDeferred,
    require_standalone_iis,
    verified_iis_limits,
)
from shared_capacity_workload import Workload, summarize
from shared_capacity_writes import exercise_save


def source_fingerprint(files: Iterable[Path]):
    digest = hashlib.sha256()
    for path in sorted(files, key=lambda p: p.name):
        digest.update(path.name.encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()


def grant_fixture_operator(path):
    from book_builder.service.bom_direct_transport import local_path
    from book_builder.service.practice_operator import current_sid

    # CPython's 0700 ACL grants OWNER RIGHTS. Under an elevated token the
    # owner may be Administrators; initdb deliberately drops that group.
    # Only this newly-created, private fixture needs the operator's user SID.
    icacls = local_path(Path(os.environ["SystemRoot"]) / "System32/icacls.exe")
    subprocess.run(
        [icacls, path, "/grant", f"*{current_sid()}:(OI)(CI)F"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=True,
        timeout=10,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


def fixture_failure(exc):
    # Trace locations and bounded error categories identify the failed phase
    # without recording customer data, DSNs or subprocess argument values.
    detail = {
        "exception": type(exc).__name__,
        "trace": [
            f"{Path(frame.filename).name}:{frame.lineno} {frame.name}"
            for frame in traceback.extract_tb(exc.__traceback__)[-8:]
        ],
    }
    if isinstance(exc, OSError):
        detail.update(errno=exc.errno, winerror=getattr(exc, "winerror", None))
    if isinstance(exc, (subprocess.CalledProcessError, subprocess.TimeoutExpired)) and isinstance(
        exc.cmd, (list, tuple)
    ):
        image = Path(exc.cmd[0]).name.lower()
        if image in {"initdb.exe", "pg_ctl.exe", "powershell.exe", "whoami.exe", "icacls.exe"}:
            detail["subprocess"] = image
        if isinstance(exc, subprocess.CalledProcessError):
            detail["exit_code"] = exc.returncode
        stderr = exc.stderr or b""
        if isinstance(stderr, bytes):
            stderr = stderr.decode("utf-8", errors="replace")
        for phrase in ("permission denied", "access is denied", "no space left", "no such file", "path too long"):
            if phrase in stderr.casefold():
                detail["diagnostic"] = phrase
                break
    return detail


@contextmanager
def private_directory():
    owner = tempfile.TemporaryDirectory(prefix="companion-capacity-", delete=False)
    path = Path(owner.name).resolve(strict=True)
    try:
        if os.name == "nt" and ctypes.windll.shell32.IsUserAnAdmin():
            grant_fixture_operator(path)
        yield path
        if (path / "owned-iis.json").exists():
            raise RuntimeError("Detached IIS cleanup was not verified")
    except BaseException as exc:
        diagnostic = json.dumps(fixture_failure(exc))
        print(f"Detached fixture failure: {diagnostic}", flush=True)
        try:
            (path / "fixture-failure.json").write_text(diagnostic + "\n", encoding="utf-8")
        except OSError:
            pass  # The operator still has the diagnostic in the run output.
        print(f"Retained private fixture for operator recovery at {path}", flush=True)
        raise
    else:
        owner.cleanup()


class DenialTimings(logging.Handler):
    def __init__(self):
        super().__init__()
        self.timings = defaultdict(list)

    def emit(self, record):
        if not isinstance(record.msg, str) or not record.msg.startswith("service_503 lane="):
            return
        lane, reason, queue, *processing = record.args
        self.timings[(lane, reason)].append((queue, processing[0] if processing else 0))

    def summary(self):
        return [
            {
                "lane": lane,
                "reason": reason,
                "count": len(items),
                "max_queue_ms": round(max(q for q, t in items), 1),
                "max_processing_ms": round(max(t for q, t in items), 1),
            }
            for (lane, reason), items in sorted(self.timings.items())
        ]


def iis_workers(pool_name):
    for proc in psutil.process_iter(["name"]):
        if not proc.info["name"] or proc.info["name"].lower() != "w3wp.exe":
            continue
        try:
            args = proc.cmdline()
            if any(flag.lower() == "-ap" and name == pool_name for flag, name in zip(args, args[1:], strict=False)):
                yield proc
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue


def processes_remaining(identities, seconds):
    deadline = monotonic() + seconds
    remaining = set(identities)
    while remaining:
        for pid, created in tuple(remaining):
            try:
                if psutil.Process(pid).create_time() == created:
                    continue
            except psutil.NoSuchProcess:
                pass
            remaining.remove((pid, created))
        if monotonic() >= deadline or not remaining:
            break
        sleep(0.2)
    return len(remaining)


def _monitor_identity():
    monitor = psutil.Process()
    return monitor.pid, monitor.create_time()


@contextmanager
def sampling_process(identities):
    # A Windows process-tree walk can hold Python's interpreter lock for
    # hundreds of milliseconds even in a background thread. Start a single
    # separate observer before timing. It needs no credentials or database.
    with ProcessPoolExecutor(max_workers=1, mp_context=get_context("spawn")) as observer:
        identities.add(observer.submit(_monitor_identity).result(timeout=60))
        yield observer


def process_sample(roots, pool_name):
    processes = {}
    for pid, created in roots:
        root = psutil.Process(pid)
        if root.create_time() != created:
            raise RuntimeError("Detached sampling root changed")
        processes[pid] = root
        processes.update((p.pid, p) for p in root.children(recursive=True))
    matched = set()
    if pool_name:
        for proc in iis_workers(pool_name):
            processes[proc.pid] = proc
            matched.add((proc.pid, proc.create_time()))
    rows = {}
    for proc in processes.values():
        if proc.pid == os.getpid():
            continue  # The measuring process is tracked separately for cleanup.
        try:
            identity = (proc.pid, proc.create_time())
            ticks = proc.cpu_times()
            rows[identity] = (proc.name(), ticks.user + ticks.system, proc.memory_info().rss, proc.num_handles())
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return rows, matched, psutil.virtual_memory().available


async def sample(cluster, finished, identities, pool_name, observer):
    peaks = Counter()
    host_available = []
    waits = Counter()
    cpu = []
    fixture_cpu = Counter()
    previous = {}
    matched_iis = set()
    previous_system = psutil.cpu_times()
    pg_pid = int((cluster.root / "data/postmaster.pid").read_text().splitlines()[0])
    roots = tuple((proc.pid, proc.create_time()) for proc in (psutil.Process(), psutil.Process(pg_pid)))

    def read(db):
        nonlocal previous_system
        processes, matched, available = observer.submit(process_sample, roots, pool_name).result(timeout=15)
        matched_iis.update(matched)
        rss, handles = 0, 0
        for identity, (name, total, memory, count) in processes.items():
            if identity[0] != os.getpid():
                identities.add(identity)
            if identity in previous:
                fixture_cpu[name] += max(0, total - previous[identity])
            previous[identity] = total
            rss += memory
            handles += count
        rows = db.execute(
            "SELECT state,wait_event_type,count(*) FROM pg_stat_activity "
            "WHERE pid<>pg_backend_pid() AND datname LIKE 'pcmrp_service_%' GROUP BY 1,2"
        ).fetchall()
        for state, kind, n in rows:
            if state == "active" and kind:
                waits[str(kind)] += n
        for key, value in {
            "fixture_processes": len(processes),
            "fixture_sum_working_set_MiB": round(rss / 2**20, 1),
            "fixture_handles": handles,
            "service_database_connections": sum(r[2] for r in rows),
        }.items():
            peaks[key] = max(peaks[key], value)
        host_available.append(available / 2**20)
        latest = psutil.cpu_times()
        interval = sum(latest) - sum(previous_system)
        if interval > 0:
            cpu.append(round(100 * (1 - (latest.idle - previous_system.idle) / interval), 1))
        previous_system = latest

    with psycopg.connect(cluster.conninfo, autocommit=True) as db:
        psutil.cpu_percent()
        while not finished.is_set():
            await asyncio.to_thread(read, db)
            await asyncio.sleep(1)
    cpu = sorted(cpu[1:])
    return {
        "sample_peak": dict(peaks),
        "host_cpu_p95_pct": cpu[math.ceil(len(cpu) * 0.95) - 1] if cpu else None,
        "minimum_host_available_MiB": round(min(host_available), 1) if host_available else None,
        "sampled_pg_active_waits": dict(waits),
        "samples": len(cpu),
        "sampled_IIS_worker_processes": len(matched_iis),
        "sampled_fixture_cpu_seconds_by_image": {k: round(v, 2) for k, v in fixture_cpu.items()},
    }


async def run(directory, args, identities):
    loop = asyncio.get_running_loop()
    with (
        ThreadPoolExecutor(max_workers=3 * args.employees + 8, thread_name_prefix="detached-client") as pool,
        sampling_process(identities) as observer,
    ):
        loop.set_default_executor(pool)
        print("Starting owned PostgreSQL and detached service", flush=True)
        async with detached(directory, args) as (
            ops,
            key,
            port,
            parts,
            published,
            second,
            sources,
            cluster,
            app,
            gateway_port,
            cases,
        ):
            limits = (
                verified_iis_limits(directory, ops.admission.instance_id, gateway_port, args.iis_profile)
                if args.iis
                else None
            )
            work = Workload(ops, key, port, directory, parts, gateway_port, cases=cases)
            print(f"Provisioning {args.employees} independent employee sessions", flush=True)
            await work.provision(args.employees)
            first = published.generation
            before = ops.events.read(ADMIN, after=None).cursor
            from book_builder import bounded_http, bridge_runtime
            from book_builder.service import admission, api, http, policy

            runtime_files = [Path(m.__file__) for m in (bounded_http, bridge_runtime, admission, api, http, policy)]
            result = {
                "timestamp_utc": datetime.now(UTC).isoformat(),
                "machine": platform.node(),
                "employee_count": args.employees,
                "fixture_fingerprint": source_fingerprint(
                    [Path(__file__), *Path(__file__).parent.glob("shared_capacity_*.py")]
                ),
                "backend_fingerprint": source_fingerprint(runtime_files),
                "source_generation_fingerprints": [first.generation_id, second.generation_id],
                "startup_prepared_inventory": True,
                "document_standby": args.document_standby,
                "event_transport": args.events,
                "iis_gateway": args.iis,
                "logical_cpus": psutil.cpu_count(),
                "RAM_GiB": round(psutil.virtual_memory().total / 2**30, 1),
                "worker_payload_version": args.payload_version,
                "source_rows": first.metadata()["rows"],
                "policy_from_detached_copy": bool(args.policy),
                "duration_requested_s": args.seconds,
                "distinct_workload_assemblies": len({case["assembly"] for case in cases}),
                "distinct_workload_components": len({case["component"] for case in cases}),
                "distinct_workload_orders": len({case["order"] for case in cases}),
            }
            if args.iis:
                result["iis_profile"] = args.iis_profile
                result["effective_iis_limits"] = limits
            metric_stop = asyncio.Event()
            pool_name = "Companion-Capacity-" + ops.admission.instance_id.hex if args.iis else None
            metrics = asyncio.create_task(sample(cluster, metric_stop, identities, pool_name, observer))
            other_tasks = []
            try:
                result["sign_in_wave"] = await work.sign_in_wave(shift_start=args.shift_start)
                print("Checking the first visible Inventory page after normal service startup", flush=True)
                status, data = await work.call(
                    work.actors[0], "cold inventory", "/inventory/query", {"limit": 1}, phase="cold"
                )
                if status != 200:
                    result["cold_error"] = [status, data.get("error")]
                print("Starting simultaneous screen actions", flush=True)
                await asyncio.gather(
                    *[work.call(actor, *work.action(i, i), phase="burst") for i, actor in enumerate(work.actors)]
                )
                print("Running mixed screens, events and document jobs", flush=True)
                monitors = [
                    asyncio.create_task(work.notices(i, args.events, before, before + 1, second.generation_id))
                    for i in range(args.employees)
                ]
                mixed = [asyncio.create_task(work.mixed(i, args.seconds)) for i in range(args.employees)]
                probes = asyncio.create_task(work.scheduled_probes(args.seconds))
                write = asyncio.create_task(exercise_save(work))
                other_tasks += monitors + mixed + [probes, write]
                report = asyncio.create_task(work.report(first))
                other_tasks.append(report)
                await asyncio.sleep(args.seconds * 0.55)
                started = monotonic()
                receipt = await asyncio.to_thread(
                    ops.inventory.publish_refresh, second, expected_generation=first.generation_id
                )
                completed = monotonic()
                if receipt.cursor != before + 1:
                    raise RuntimeError("Unexpected detached source cursor")
                print("Published second sealed source while clients were active", flush=True)
                await asyncio.gather(*mixed)
                end = monotonic()
                work.finished.set()
                await asyncio.gather(*monitors)
                await asyncio.gather(*work.refresh_tasks)
                result["scheduled_probes"] = await probes
                try:
                    result["write"] = await write
                except RuntimeError as exc:
                    result["write"] = {"failure": str(exc)}
                result["refresh"] = {
                    "publish_seconds": round(completed - started, 3),
                    "employees_saw_new_cursor": len([t for t in work.seen.values() if t <= end]),
                    "visibility_p95_s": None,
                    "employees_reloaded_new_inventory": len([t for t in work.visible.values() if t <= end]),
                }
                lags = sorted(max(0, t - completed) for t in work.seen.values() if t <= end)
                reloaded = sorted(max(0, t - completed) for t in work.visible.values() if t <= end)
                if args.vary_items:
                    result["refresh"]["employee_lag_seconds"] = [
                        {
                            "employee": employee + 1,
                            "notice": round(max(0, work.seen[employee] - completed), 3)
                            if employee in work.seen and work.seen[employee] <= end
                            else None,
                            "visible_inventory": round(max(0, work.visible[employee] - completed), 3)
                            if employee in work.visible and work.visible[employee] <= end
                            else None,
                        }
                        for employee in range(args.employees)
                    ]
                if reloaded:
                    result["refresh"]["reloaded_inventory_p95_s"] = round(
                        reloaded[math.ceil(0.95 * len(reloaded)) - 1], 3
                    )
                if lags:
                    result["refresh"]["visibility_p95_s"] = round(lags[math.ceil(len(lags) * 0.95) - 1], 3)
                try:
                    result["document"] = await report
                except RuntimeError as exc:
                    result["document"] = {"failure": str(exc)}
                status, data = await work.call(
                    work.actors[0],
                    "new generation verified",
                    "/inventory/query",
                    {"limit": 1},
                    phase="recovery",
                )
                result["fresh_inventory"] = status == 200 and data.get("generation_id") == second.generation_id
                result["requests"] = summarize(work.records)
                result["phase_latency"] = summarize([(p, "all", s, r, t) for p, _, s, r, t in work.records])
                result["first_and_retry_attempts"] = summarize(work.attempts)
                result["gateway_pressure"] = dict(Counter(value for _, _, value in work.gateway_timings if value))
                gateway_delays = sorted(
                    float(part.removeprefix("gateway-queue;dur="))
                    for _, timing, _ in work.gateway_timings
                    for part in timing.split(",")
                    if part.startswith("gateway-queue;dur=")
                )
                if gateway_delays:
                    result["gateway_queue_ms_p95"] = gateway_delays[math.ceil(0.95 * len(gateway_delays)) - 1]
                result["owned_lanes_drained"] = all(n == 0 for n in app._active.values())
                result["totals"] = {
                    phase: dict(Counter(status for p, n, status, msg, t in work.records if p == phase))
                    for phase in (
                        "setup",
                        "simultaneous sign-in",
                        "cold",
                        "burst",
                        "mixed",
                        "report",
                        "events",
                        "recovery",
                        "scheduled",
                        "event refresh",
                        "renewal",
                        "write",
                    )
                }
            finally:
                work.finished.set()
                for task in other_tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(*other_tasks, return_exceptions=True)
                refresh_tasks = tuple(work.refresh_tasks)
                for task in refresh_tasks:
                    task.cancel()
                await asyncio.gather(*refresh_tasks, return_exceptions=True)
                metric_stop.set()
                result["resources"] = await metrics
            return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--employees", type=int, choices=[10, 30], required=True)
    parser.add_argument(
        "--shift-start",
        action="store_true",
        help="Use the desktop's sign-in busy retry policy and overlap Inventory reads",
    )
    parser.add_argument("--events", choices=["legacy", "poll"], required=True)
    parser.add_argument("--seconds", type=int, default=120, choices=range(45, 601), metavar="45..600")
    parser.add_argument("--payload", type=Path, required=True)
    parser.add_argument("--payload-version", required=True)
    parser.add_argument("--vary-items", action="store_true", help="Exercise 30 small through large assembly roots")
    parser.add_argument(
        "--document-standby", action="store_true", help="Enable the matching runtime's single-use standby worker"
    )
    parser.add_argument(
        "--iis", action="store_true", help="Include a machine-wide IIS site on a dedicated Windows test host or guest"
    )
    parser.add_argument("--gateway-bin", type=Path, help="Exact built .NET gateway binaries for --iis")
    parser.add_argument(
        "--iis-profile",
        choices=IIS_PROFILES,
        help="Detached IIS site connections and app-pool queue length (default 16-10)",
    )
    parser.add_argument("--policy", type=Path, help="Detached exported shared part classification policy")
    parser.add_argument("--first", type=Path, help="First detached sealed source directory")
    parser.add_argument("--second", type=Path, help="Second detached sealed source directory")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.iis != bool(args.gateway_bin):
        parser.error("Specify both --iis and --gateway-bin for the IIS rehearsal")
    if args.iis_profile and not args.iis:
        parser.error("--iis-profile requires --iis and --gateway-bin")
    args.iis_profile = args.iis_profile or DEFAULT_IIS_PROFILE
    if os.name != "nt" or bool(args.first) != bool(args.second):
        parser.error("Requires Windows and either two detached generations or the synthetic fixture")
    if args.iis:
        try:
            require_standalone_iis()
        except IisRehearsalDeferred as exc:
            parser.exit(75, f"{exc}\n")
    output = args.output.resolve()
    temp = Path(tempfile.gettempdir()).resolve()
    if any(p.drive.upper() == "L:" or p.drive.startswith("\\\\") for p in (output, temp, args.payload.resolve())):
        parser.error("All artifacts must be local to the detached host")
    if args.policy and (args.policy.resolve().drive.upper() == "L:" or args.policy.resolve().drive.startswith("\\\\")):
        parser.error("Use a detached local policy file")
    if output.exists():
        parser.error("Choose a new results file")
    identities = set()
    denials = DenialTimings()
    logger = logging.getLogger("book_builder.bounded_http")
    previous_propagation = logger.propagate
    logger.addHandler(denials)
    logger.propagate = False
    try:
        with private_directory() as directory:
            result = asyncio.run(run(directory, args, identities))
            survivors = processes_remaining(identities, 15)
            if survivors:
                raise RuntimeError(f"{survivors} sampled test-owned processes survived shutdown")
            result["sampled_owned_processes_after_shutdown"] = survivors
    except IisRehearsalDeferred as exc:
        parser.exit(75, f"{exc}\n")
    finally:
        logger.removeHandler(denials)
        logger.propagate = previous_propagation
    result["backend_capacity_diagnostics"] = denials.summary()
    with output.open("x", encoding="utf-8") as outfile:
        json.dump(result, outfile, indent=2)
        outfile.write("\n")
    print(
        json.dumps(
            {
                k: result[k]
                for k in (
                    "totals",
                    "refresh",
                    "sign_in_wave",
                    "write",
                    "scheduled_probes",
                    "document",
                    "resources",
                    "fresh_inventory",
                    "owned_lanes_drained",
                )
            },
            indent=2,
        ),
        flush=True,
    )
    if (
        (args.iis and not result["resources"]["sampled_IIS_worker_processes"])
        or result["sampled_owned_processes_after_shutdown"]
        or result["sign_in_wave"]["continued_on_activated_session"]
        or (
            args.shift_start
            and (
                not result["sign_in_wave"]["foreground_requests"]
                or result["sign_in_wave"]["foreground_requests"] != result["sign_in_wave"]["foreground_succeeded"]
            )
        )
        or "failure" in result["write"]
        or result["scheduled_probes"]["dropped"]
        or result["refresh"]["employees_reloaded_new_inventory"] != args.employees
        or not result["fresh_inventory"]
        or "failure" in result["document"]
        or not result["owned_lanes_drained"]
        or result["refresh"]["employees_saw_new_cursor"] != args.employees
        or any(
            status != 200
            for phase in ("cold", "burst", "mixed", "events", "recovery", "event refresh", "scheduled", "renewal")
            for status in result["totals"][phase]
        )
    ):
        raise SystemExit(1)


if __name__ == "__main__":
    main()

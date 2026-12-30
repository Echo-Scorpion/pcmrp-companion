"""Qualify private-backend rehearsal against the real Windows refresh controller.

Run on Windows with the Companion service test Python environment, local
PostgreSQL binaries on PATH, PYTHONPATH=python, and an extracted matching
backend --payload. No service URL, DSN, source directory, or IIS mode is accepted.
"""

import argparse
import asyncio
import json
import os
import re
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from time import monotonic, sleep
from types import SimpleNamespace
from unittest.mock import patch

import psutil
import shared_capacity_fixture as fixture
from pilot_tests.test_service_policy import ADMIN
from shared_capacity_workload import Workload


@contextmanager
def qualification_root():
    owner = tempfile.TemporaryDirectory(prefix="companion-refresh-", delete=False)
    root = Path(owner.name).resolve()
    try:
        yield root
    except BaseException:
        print(f"Private qualification evidence retained at {root}", file=sys.stderr)
        raise
    else:
        owner.cleanup()


def checkpoint(directory, phase):
    (directory / (phase + ".ready")).touch(exist_ok=False)
    deadline = monotonic() + 90
    while monotonic() < deadline:
        if (directory / (phase + ".resume")).exists():
            return
        sleep(0.05)
    raise TimeoutError("Private controller did not resume the worker")


async def run_worker(directory, payload, phase):
    original_tls, original_pg = fixture.tls, fixture._owned_postgres
    generations = directory / "service"
    generations.mkdir()

    def staged_tls(root):
        value = original_tls(root)
        if phase == "setup":
            # Real source generations and private TLS exist, before native startup.
            checkpoint(directory, "setup")
        return value

    @contextmanager
    def staged_pg(*args, **kwargs):
        with original_pg(*args, **kwargs) as cluster:
            yield cluster
        if phase == "teardown":
            # The verified owned PostgreSQL has stopped. Interrupt before the
            # fixture's outer teardown completes, leaving its private files.
            checkpoint(directory, "teardown")

    config = SimpleNamespace(first=None, policy=None, vary_items=False, payload=payload, iis=False)
    with (
        patch.object(fixture, "tls", staged_tls),
        patch.object(fixture, "_owned_postgres", staged_pg),
        patch.object(
            fixture, "iis_gateway", side_effect=AssertionError("Private-backend rehearsal invoked machine IIS")
        ),
    ):
        async with fixture.detached(generations, config) as bundle:
            ops, key, port, parts = bundle[:4]
            native = {p.pid: p.create_time() for p in psutil.Process().children(recursive=True)}
            if not native:
                raise RuntimeError("Expected native PostgreSQL and inventory workers")
            (directory / "native.json").write_text(json.dumps(native), encoding="utf-8")
            client = Workload(ops, key, port, generations, parts)
            for idx in range(2):
                status, body = await client.call(
                    ADMIN.sid,
                    "inventory",
                    "/inventory/assemblies",
                    {"query": parts["assembly"], "limit": 1},
                    phase="isolation",
                )
                if status != 200 or len(body["result"]["items"]) != 1 or body["context"]["actor_sid"] != ADMIN.sid:
                    raise RuntimeError("Authenticated detached assembly query failed")
                (directory / f"read-{idx}.ok").touch(exist_ok=False)
                if idx == 0:
                    await asyncio.to_thread(checkpoint, directory, "active")


def wait_checkpoint(process, directory, phase):
    deadline = monotonic() + 150
    marker = directory / (phase + ".ready")
    while monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Private worker exited before {phase} ({process.returncode})")
        if marker.is_file():
            return
        sleep(0.1)
    raise TimeoutError("Private worker phase timed out")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--payload", type=Path, required=True)
    parser.add_argument("--worker", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--phase", choices=["setup", "normal", "teardown"])
    args = parser.parse_args()
    payload = args.payload.resolve(strict=True)
    if os.name != "nt" or payload.drive.startswith("\\\\") or payload.drive.upper() == "L:":
        parser.error("Use an extracted, detached local Windows payload.")
    if args.worker:
        worker = args.worker.resolve(strict=True)
        if (
            worker != args.worker
            or not args.phase
            or worker.parent.parent != Path(tempfile.gettempdir()).resolve()
            or not re.fullmatch(r"companion-refresh-[a-zA-Z0-9_-]+", worker.parent.name)
            or not re.fullmatch(r"rehearsal-\d+", worker.name)
            or any(worker.iterdir())
        ):
            parser.error("Worker requires the new private directory created by this qualification.")
        asyncio.run(run_worker(worker, payload, args.phase))
        return
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    controller = Path(__file__).with_name("Test-DetachedRefreshIsolation.ps1")
    with qualification_root() as root:

        def tick(action):
            result = subprocess.run(
                [
                    powershell,
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "RemoteSigned",
                    "-File",
                    controller,
                    "-Directory",
                    root,
                    "-Action",
                    action,
                ],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=45,
            )
            if result.returncode:
                with (root / "private-controller-error.txt").open("a", encoding="utf-8") as error:
                    error.write(f"{action}: {result.returncode}\n{result.stdout}\n{result.stderr}\n")
                raise RuntimeError(f"Detached {action} failed; see retained private-controller-error.txt")
            return json.loads(result.stdout.strip())

        tick("Initialize")
        results = []
        for number, phase in enumerate(("setup", "teardown", "normal", "normal", "setup")):
            directory = root / f"rehearsal-{number}"
            directory.mkdir()
            process = subprocess.Popen(
                [sys.executable, __file__, "--payload", payload, "--worker", directory, "--phase", phase],
                stdin=subprocess.DEVNULL,
            )
            try:
                observed = []
                if phase != "setup":
                    wait_checkpoint(process, directory, "active")
                    if not (directory / "read-0.ok").is_file():
                        raise RuntimeError("First real Inventory read is missing")
                    observed.append(tick("Tick"))
                    (directory / "active.resume").touch()
                if phase != "normal":
                    wait_checkpoint(process, directory, phase)
                    working = psutil.Process(process.pid).children(recursive=True)
                    if working:
                        raise RuntimeError("Refuse to interrupt a worker with live native children")
                    observed.append(tick("Tick"))
                    process.kill()
                    process.wait(timeout=15)
                elif process.wait(timeout=75) != 0:
                    raise RuntimeError("Normal detached teardown failed")
                if phase != "setup" and not (directory / "read-1.ok").is_file():
                    raise RuntimeError("Second real Inventory read is missing")
                if phase != "setup":
                    identities = json.loads((directory / "native.json").read_text(encoding="utf-8"))
                    for pid, started in identities.items():
                        try:
                            if psutil.Process(int(pid)).create_time() == started:
                                raise RuntimeError("Owned native process survived detached teardown")
                        except psutil.NoSuchProcess:
                            pass
                observed.append(tick("Tick"))
                results.append({"phase": phase, "read_count": 0 if phase == "setup" else 2, "ticks": observed})
                if number == 2:
                    tick("Disable")
            finally:
                if process.poll() is None:
                    for name in ("setup", "teardown", "active"):
                        (directory / (name + ".resume")).touch(exist_ok=True)
                    process.wait(timeout=180)
        for case in results[:3]:
            if any(not obs["enabled"] or obs["outcome"] != "unchanged" for obs in case["ticks"]):
                raise RuntimeError("Enabled schedule failed to complete a check")
        if any(
            obs["enabled"] or obs["outcome"] != "schedule-disabled" for case in results[3:] for obs in case["ticks"]
        ):
            raise RuntimeError("Disabled schedule changed")
        for change in ("Site", "Pool", "Binding", "Owner"):
            r = tick("Drift" + change)
            if r["enabled"] or r["outcome"] != "failed-closed":
                raise RuntimeError(f"Foreign {change} was accepted")
        print(json.dumps({"cases": results, "drift_refusals": 4}))


if __name__ == "__main__":
    main()

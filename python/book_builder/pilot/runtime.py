"""One enrolled API and Report owner; the Windows supervisor owns this process."""

import asyncio
import json
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from cryptography.hazmat.primitives import serialization

from book_builder.bridge_runtime import BootPublication, loopback_https

from .admission import PilotAdmission
from .api import PolicyOperations
from .http import PolicyBackend
from .policy import PolicyService
from .report_execution import ReportExecution
from .report_jobs import ReportJobs
from .schema import RuntimeDatabase


@dataclass(frozen=True)
class RuntimeConfig:
    database: RuntimeDatabase
    enrollment: Path
    runtime: Path
    execution: ReportExecution
    boot_id: UUID
    port: int = 18446
    lease_seconds: int = 1800

    def __post_init__(self):
        if (
            not isinstance(self.boot_id, UUID)
            or not self.boot_id.int
            or type(self.port) is not int
            or self.port not in (0, 18446)
            or type(self.lease_seconds) is not int
            or self.lease_seconds not in (60, 1800)
            or not isinstance(self.database, RuntimeDatabase)
            or not isinstance(self.execution, ReportExecution)
        ):
            raise ValueError("Invalid pilot runtime enrollment")


class _ReportOwner:
    """One dedicated DB lease/thread, with no detached restart or retry queue."""

    def __init__(self, config: RuntimeConfig, jobs: ReportJobs):
        self.stop = threading.Event()
        self.begin = threading.Event()
        self.ready = threading.Event()
        self.done = threading.Event()
        self.failed = False
        self._thread = threading.Thread(target=self._run, args=(config, jobs), name="pilot-report-loop", daemon=True)

    def _run(self, config, jobs):
        try:
            with jobs.worker(boot_id=config.boot_id) as worker:
                self.ready.set()
                while not self.stop.is_set():
                    # Acquiring the lease is readiness; rendering waits until
                    # the API listener and publication have also succeeded.
                    if not self.begin.is_set() or not worker.execute_next(config.execution):
                        self.stop.wait(0.1)
        except Exception:
            self.failed = True  # Never publish DB credentials/exception strings.
        finally:
            self.done.set()

    def start(self):
        self._thread.start()

    def check_running(self):
        if self.done.is_set():
            raise RuntimeError("Pilot Report owner stopped")

    async def wait_ready(self):
        async with asyncio.timeout(8):
            while not self.ready.is_set():
                self.check_running()
                await asyncio.sleep(0.02)
        self.check_running()

    async def finish(self):
        self.stop.set()
        # Includes the existing 28-second render supervision and DB settlement.
        # The installed supervisor must still bound/verify the whole process
        # Job. Expiration here never means a native child is cleaned up.
        async with asyncio.timeout(35):
            while self._thread.is_alive():
                await asyncio.sleep(0.02)
        if self.failed:
            raise RuntimeError("Pilot Report owner failed")


async def serve(config: RuntimeConfig):
    jobs = ReportJobs(config.database)
    applications = []
    with BootPublication(config.runtime) as publication:
        public_key = serialization.load_pem_public_key((config.enrollment / "signer-public.pem").read_bytes())
        admission = PilotAdmission(public_key, config.database)
        reports = _ReportOwner(config, jobs)
        reports.start()
        try:
            await reports.wait_ready()

            def create(authority):
                app = PolicyBackend(PolicyOperations(admission, PolicyService(config.database), jobs), authority)
                applications.append(app)
                return app

            async with loopback_https(create, config.enrollment, config.port) as listener:
                try:
                    publication.publish(
                        audience=admission.audience,
                        ready=json.dumps(
                            {
                                "schema": "pilot-runtime-1",
                                "synthetic": True,
                                "process_id": os.getpid(),
                                "instance_id": str(config.database.instance_id),
                                "boot_id": str(config.boot_id),
                                "endpoint": listener.endpoint,
                                "certificate_sha256": listener.certificate_sha256,
                                "audience": admission.audience,
                            }
                        ),
                    )
                    reports.begin.set()
                    until = asyncio.get_running_loop().time() + config.lease_seconds
                    while not (config.runtime / "stop.request").exists() and asyncio.get_running_loop().time() < until:
                        listener.check_running()
                        reports.check_running()
                        await asyncio.sleep(0.05)
                finally:
                    publication.invalidate()
                    reports.stop.set()
        finally:
            reports.stop.set()
            outcomes = await asyncio.gather(
                *(app.finish() for app in applications), reports.finish(), return_exceptions=True
            )
            if any(isinstance(outcome, BaseException) for outcome in outcomes):
                raise RuntimeError("Pilot runtime owner cleanup incomplete") from None

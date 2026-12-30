"""Enrolled Inventory lifetime; installation and Windows Job ownership are external."""

import asyncio
import json
import os
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from cryptography.hazmat.primitives import serialization

from book_builder.bridge_runtime import BootPublication, loopback_https
from book_builder.pilot.enrollment_files import ordinary, read_bytes

from .account_profile_mail import ProfileOutbox
from .admission import CONTRACT
from .api import InventoryOperations
from .database import ServiceRuntimeDatabase
from .document_execution import DocumentExecution
from .host_library import HostLibraryAcquisition, LibraryAcquisitionConfig
from .host_refresh import HostRefresh
from .http import InventoryBackend
from .identity_auth import bind_identity
from .identity_config import IdentityConfig
from .isolated_views import IsolatedInventoryViews
from .kanban_reorder_mail import SupplierRelay
from .lean_task_delivery import PrivateRelay
from .lean_task_delivery import run_delivery as run_task_alerts
from .library_publication import LibraryPublications
from .private_mail_transport import MailRoute
from .report_service import ReportService
from .runtime_documents import HostReports, ReportRuntimeConfig
from .user_schema import verify_users_extension


@dataclass(frozen=True)
class RuntimeConfig:
    database: ServiceRuntimeDatabase
    enrollment: Path
    runtime: Path
    generations: Path
    view_host: Path
    view_executable: Path
    view_workspace: Path
    boot_id: UUID
    port: int
    library_publications: LibraryPublications | None = None
    library_acquisition: LibraryAcquisitionConfig | None = None
    reports: ReportRuntimeConfig | None = None
    task_alert_relay: PrivateRelay | None = None
    profile_outbox: ProfileOutbox | None = None
    company_mail: MailRoute | None = None
    company_identity: IdentityConfig | None = None
    supplier_relay: SupplierRelay | None = None

    def __post_init__(self):
        if (
            not isinstance(self.database, ServiceRuntimeDatabase)
            or not isinstance(self.boot_id, UUID)
            or not self.boot_id.int
            or type(self.port) is not int
            or not 0 <= self.port <= 65535
        ):
            raise ValueError("Invalid service runtime enrollment")
        # Validate the complete target before a pool can start connecting.
        self.database.connection_options()
        if self.company_identity is not None and (
            not isinstance(self.company_identity, IdentityConfig)
            or self.company_identity.instance_id != self.database.instance_id
        ):
            raise ValueError("Company identity must use this service enrollment")
        if self.supplier_relay is not None and (
            not isinstance(self.supplier_relay, SupplierRelay)
            or self.supplier_relay.instance_id != self.database.instance_id
        ):
            raise ValueError("Supplier relay differs from service enrollment")
        if self.company_mail is not None and (
            not isinstance(self.company_mail, MailRoute)
            or self.company_mail.instance_id != self.database.instance_id
            or self.task_alert_relay is not None
            or self.profile_outbox is not None
        ):
            raise ValueError("Company mail must use one enrolled private relay")
        if self.task_alert_relay is not None and (
            not isinstance(self.task_alert_relay, PrivateRelay)
            or self.task_alert_relay.instance_id != self.database.instance_id
        ):
            raise ValueError("Private task relay differs from service enrollment")
        if self.profile_outbox is not None and (
            not isinstance(self.profile_outbox, ProfileOutbox)
            or self.profile_outbox.instance_id != self.database.instance_id
            or not callable(self.profile_outbox.stage_private)
        ):
            raise ValueError("Profile mailbox differs from service enrollment")
        if self.reports is not None and (
            not isinstance(self.reports, ReportRuntimeConfig) or self.reports.instance_id != self.database.instance_id
        ):
            raise ValueError("Report enrollment differs from service runtime")
        if self.library_publications is not None and (
            not isinstance(self.library_publications, LibraryPublications)
            or self.library_publications.instance_id != self.database.instance_id
        ):
            raise ValueError("Library read enrollment differs from service runtime")
        for directory in (self.enrollment, self.runtime, self.generations, self.view_workspace):
            ordinary(directory)
            if not directory.is_dir():
                raise ValueError("Missing service runtime directory")
        for executable in (self.view_host, self.view_executable):
            ordinary(executable)
            if not executable.is_file() or executable.stat().st_nlink != 1:
                raise ValueError("Invalid service view payload")
        if self.library_acquisition is not None and (
            not isinstance(self.library_acquisition, LibraryAcquisitionConfig)
            or self.library_publications is None
            or self.library_acquisition.instance_id != self.database.instance_id
            or self.library_acquisition.resource != self.library_publications.resource
            or self.library_acquisition.root / "library" != self.library_publications.root
            or self.library_acquisition.root / "backend" != self.enrollment
            or self.library_acquisition.root / "runtime" != self.runtime
        ):
            raise ValueError("Library acquisition differs from service read enrollment")


async def serve(config: RuntimeConfig):
    """Serve until an explicit stop or failure, without a synthetic trial timer.

    The host must protect enrollment, generations, workspace and their ancestors
    from untrusted mutation. Its creation-time Job bounds this entire process.
    A failed cleanup raises; it never claims that surviving native work stopped.
    """
    applications = []
    refresh_stop = asyncio.Event()
    refresh_task = None
    delivery_task = None
    task_alerts = None
    mail_task = None
    library_task = None
    library = HostLibraryAcquisition(config.library_acquisition, config.boot_id) if config.library_acquisition else None
    documents = None
    with BootPublication(config.runtime) as publication:
        public_key = serialization.load_pem_public_key(read_bytes(config.enrollment / "signer-public.pem", 8192))
        with ExitStack() as resources:
            database = resources.enter_context(config.database.pooled())
            views = IsolatedInventoryViews(config.view_host, config.view_executable, config.view_workspace)
            operations = None
            try:
                if (config.runtime / "stop.request").exists():
                    return
                with database.connect() as connection:
                    verify_users_extension(connection)
                if config.reports is not None:
                    # The lifetime SQL coordinator lease and document requests
                    # never reserve a session from Inventory's four-slot pool.
                    document_database = resources.enter_context(config.database.pooled())
                    execution = DocumentExecution(
                        config.reports.host,
                        config.reports.executable,
                        config.reports.workspace,
                        checklist=config.reports.checklist,
                    )
                    documents = HostReports(
                        ReportService(
                            document_database,
                            source_instance=config.database.source_instance,
                            generations=config.generations,
                            execution=execution,
                            boot_id=config.boot_id,
                            libraries=config.library_publications,
                            work_order_systems=True,
                            book_planner=lambda query: operations.inventory.book_plan(query) if operations else None,
                        ),
                        config.runtime / "stop.request",
                    )
                    documents.start(prewarm=execution.enable_document_standby)
                    if (config.runtime / "stop.request").exists():
                        return
                from .bom_production_transport import SharedReleaseWriter

                operations = InventoryOperations(
                    public_key,
                    database,
                    generations=config.generations,
                    source_instance=config.database.source_instance,
                    views=views,
                    library_publications=config.library_publications,
                    reports=documents.service if documents is not None else None,
                    source_check_file=config.enrollment / "source-check-status.json",
                    recovery_directory=config.enrollment / "recovery-evidence",
                    bom_writer=SharedReleaseWriter(
                        config.enrollment, database.instance_id, config.database.source_instance
                    ),
                )
                bind_identity(operations, config.company_identity)
                if config.supplier_relay is not None:
                    operations.users.store.supplier_relay = config.supplier_relay
                relay = config.task_alert_relay
                company = None
                if config.company_mail is not None:
                    from .private_mail import CompanyMail

                    company = CompanyMail(operations.users.store, config.company_mail)
                    operations.users.store.profile_outbox = company.outbox
                    operations.users.store.task_recipient = company.task_recipient
                    relay = company.tasks
                elif config.profile_outbox is not None:
                    operations.users.store.profile_outbox = config.profile_outbox
                # This occurs before listener creation. Its owned calculation
                # process has a startup deadline and never borrows an actor SID.
                operations.inventory.policy.upgrade_sub_assembly()
                selected = operations.inventory.prepare_current()
                if (config.runtime / "stop.request").exists():
                    return
                if documents is not None:
                    documents.check_running()

                def create(authority):
                    app = InventoryBackend(operations, authority)
                    applications.append(app)
                    return app

                async with loopback_https(create, config.enrollment, config.port, companion=True) as listener:
                    try:
                        if (config.runtime / "stop.request").exists():
                            return
                        operations.inventory.confirm_prepared(selected)
                        if documents is not None:
                            documents.check_running()
                        publication.publish(
                            audience=operations.admission.audience,
                            ready=json.dumps(
                                {
                                    "schema": "companion-runtime-1",
                                    "contract": CONTRACT,
                                    "process_id": os.getpid(),
                                    "instance_id": str(config.database.instance_id),
                                    "source_instance_id": str(config.database.source_instance),
                                    "boot_id": str(config.boot_id),
                                    "endpoint": listener.endpoint,
                                    "certificate_sha256": listener.certificate_sha256,
                                    "audience": operations.admission.audience,
                                    **selected,
                                }
                            ),
                        )
                        refresh = HostRefresh(
                            operations.inventory,
                            enrollment=config.enrollment,
                            runtime=config.runtime,
                            generations=config.generations,
                            instance_id=config.database.instance_id,
                            source_instance_id=config.database.source_instance,
                            boot_id=config.boot_id,
                        )
                        refresh_task = asyncio.create_task(refresh.run(refresh_stop))
                        from .bom_routine_delivery import run_delivery

                        delivery_task = asyncio.create_task(run_delivery(operations.bom_editor, refresh_stop))
                        if company is not None:
                            mail_task = asyncio.create_task(company.run(refresh_stop))
                        if relay is not None:
                            operations.users.store.task_alerts_bound = True
                            task_alerts = asyncio.create_task(
                                run_task_alerts(operations.users.store, relay, refresh_stop)
                            )
                        if library is not None:
                            library_task = asyncio.create_task(library.run(refresh_stop))
                        while not (config.runtime / "stop.request").exists():
                            listener.check_running()
                            if delivery_task.done():
                                delivery_task.result()
                            if task_alerts is not None and task_alerts.done():
                                task_alerts.result()
                            if mail_task is not None and mail_task.done():
                                mail_task.result()
                            if documents is not None:
                                documents.check_running()
                            await asyncio.sleep(0.05)
                    finally:
                        # The gateway loses readiness before request draining.
                        publication.invalidate()
            finally:
                refresh_stop.set()
                if task_alerts is not None:
                    operations.users.store.task_alerts_bound = False
                if library is not None:
                    library.stop()
                try:
                    outcomes = await asyncio.gather(*(app.finish() for app in applications), return_exceptions=True)
                    if any(isinstance(value, BaseException) for value in outcomes):
                        raise RuntimeError("Service request cleanup incomplete") from None
                finally:
                    try:
                        try:
                            if documents is not None:
                                await asyncio.to_thread(documents.close)
                        finally:
                            if operations is not None:
                                try:
                                    try:
                                        if task_alerts is not None:
                                            await task_alerts
                                    finally:
                                        try:
                                            if mail_task is not None:
                                                await mail_task
                                        finally:
                                            if delivery_task is not None:
                                                await delivery_task
                                finally:
                                    operations.close()
                    finally:
                        try:
                            views.close()
                        finally:
                            # close() fences publication before owned view work
                            # is interrupted. Wait for the refresh borrower
                            # before leaving the database pool's lifetime.
                            tasks = [task for task in (refresh_task, library_task) if task is not None]
                            results = await asyncio.gather(*tasks, return_exceptions=True)
                            if library is not None:
                                library.verify_stopped()
                            if any(isinstance(result, BaseException) for result in results):
                                raise RuntimeError("Host background cleanup incomplete") from None

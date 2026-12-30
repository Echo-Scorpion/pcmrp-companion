"""One enrolled coordinator for bounded Report tables, preparation and generation."""

import base64
import json
import os
import threading
from contextlib import contextmanager
from uuid import UUID, uuid4

from book_builder.pilot.enrollment_files import read_bytes, write_new

from .binder_checks import BinderLedger
from .book_components import BookComponentPage, BookComponentQuery, component_page
from .book_plan import MAX_PACKED_BOOK, unpack_book_plan
from .document_execution import CLEANUP_SECONDS, DocumentExecution, DocumentExecutionError
from .library_publication import LibraryPublications
from .policy import PolicyService
from .report_artifacts import ReportContentQuery, ReportOriginalUnavailable, read_report_chunk
from .report_jobs import ReportCapacity, ReportConflict, ReportJobs
from .report_results import GenerationResult
from .report_work import CAPTURED_ORIGIN_COMMANDS, GenerateReport, PrepareBook, PrepareIndividual
from .source_publication import SourcePublications
from .store import ServiceStore, StoreConflict
from .work_order_evidence import WorkOrderDispatch, WorkOrderPickLists
from .work_order_status import inspect_packet
from .work_order_systems import packet_reader


class ReportCoordinatorBusy(RuntimeError):
    """Another session still owns this service's document coordinator."""


class ReportService:
    def __init__(
        self,
        database,
        *,
        source_instance: UUID,
        generations,
        execution: DocumentExecution,
        boot_id: UUID,
        libraries: LibraryPublications | None = None,
        book_planner=None,
        dispatch: WorkOrderDispatch | None = None,
        pick_lists: WorkOrderPickLists | None = None,
        work_order_systems: bool = False,
    ):
        if not isinstance(boot_id, UUID) or not boot_id.int or not isinstance(execution, DocumentExecution):
            raise ValueError("Explicit Report coordinator enrollment required")
        if libraries is not None and (
            not isinstance(libraries, LibraryPublications) or libraries.instance_id != database.instance_id
        ):
            raise ValueError("Library enrollment instance differs from the document coordinator")
        self._database, self._boot = database, boot_id
        self._source_instance = source_instance
        self._jobs = ReportJobs(database, source_instance=source_instance)
        self._sources = SourcePublications(database, generations=generations, source_instance=source_instance)
        self._policies = PolicyService(database, source_instance=source_instance)
        self._libraries = libraries
        self._book_planner = book_planner
        if work_order_systems and (dispatch is not None or pick_lists is not None):
            raise ValueError("Work Order evidence requires one consistent source")
        self._work_order_store = ServiceStore(database, source_instance=source_instance) if work_order_systems else None
        self._dispatch = dispatch
        self._pick_lists = pick_lists
        self._execution = execution
        self._downloads = threading.BoundedSemaphore(2)
        self._book_wait_lock = threading.Lock()
        self._book_waiter = None
        self._running_book = None
        self._book_browsers = threading.BoundedSemaphore(2)
        self._step = threading.Lock()
        self._admitted = threading.Event()
        self._closing = threading.Event()
        self._session = None

    @property
    def instance_id(self):
        return self._database.instance_id

    @property
    def source_instance(self):
        return self._source_instance

    def admit(self, actor, command, *, check_current_library=False):
        if self._closing.is_set():
            raise ReportCapacity("Report preparation is draining")
        if check_current_library and not isinstance(command, PrepareBook):
            raise ValueError("Only a Book can guard its drawing library")
        accepted = self._jobs.admit(
            actor, command, check_library=self._check_book_library if check_current_library else None
        )
        if accepted.state == "queued":
            self._admitted.set()
        return accepted

    def _check_book_library(self, proposed):
        # Read only the small, atomically replaced local selection marker while the source/policy
        # row is locked. The worker verifies the distinct retained generation and its originals.
        try:
            current = self._libraries.current_selection() if self._libraries is not None else None
        except (OSError, ValueError, RuntimeError):
            raise ReportConflict("stale_basis") from None
        if proposed != current:
            raise ReportConflict("stale_basis")

    def wait_for_admission(self):
        # External admissions, recovery and stop markers are still discovered by the periodic scan.
        self._admitted.wait(0.5)
        self._admitted.clear()

    def read(self, actor, preparation_id, *, document_kind=None):
        return self._jobs.read(actor, preparation_id, document_kind=document_kind)

    def wait_for_book(self, actor, job_id, wait_ms, *, until_components=False):
        """Let one Book status reader sleep without holding a database connection."""
        if type(wait_ms) is not int or not 1 <= wait_ms <= 750:
            raise ValueError("Invalid Book completion wait")
        # Register before the first read so completion between the read and wait cannot be missed.
        event = None
        with self._book_wait_lock:
            if self._book_waiter is None and not self._closing.is_set():
                event = threading.Event()
                self._book_waiter = (job_id, event, until_components)
                if until_components and self._running_book is not None and self._running_book[0].job_id == job_id:
                    event.set()
        try:
            job = self.read(actor, job_id, document_kind="book")
            if event is None or job.operation != "prepare" or job.state not in ("queued", "running"):
                return job
            event.wait(wait_ms / 1000)
            return self.read(actor, job_id, document_kind="book")
        finally:
            if event is not None:
                with self._book_wait_lock:
                    self._book_waiter = None

    def _wake_book_reader(self, job_id=None, *, components_ready=False):
        with self._book_wait_lock:
            if self._book_waiter:
                waiting_for, event, until_components = self._book_waiter
                if (job_id is None or job_id == waiting_for) and (not components_ready or until_components):
                    event.set()

    def reviewed(self, actor, preparation_id):
        # Managed preparation bytes remain private. The public adapter gets
        # only the existing warning/source view, never its resource envelope.
        return self._jobs.result(actor, preparation_id)["view"]

    def result(self, actor, job_id):
        return self._jobs.result(actor, job_id)

    def report_with_snapshot(self, actor, job_id):
        return self._jobs.report_with_snapshot(actor, job_id)

    def book_overlap(self, actor, job_id, reviewed):
        return self._jobs.book_overlap(actor, job_id, reviewed)

    def individual_original(self, actor, job_id):
        return self._jobs.individual_original(actor, job_id)

    def inspect_packet(self, actor, job, pdf, preparation, packet_number):
        dispatch, pick_lists = self._dispatch, self._pick_lists
        if self._work_order_store is not None:
            dispatch = pick_lists = packet_reader(self._work_order_store, job, pdf, preparation)
        return inspect_packet(
            actor,
            self.instance_id,
            job.job_id,
            pdf,
            preparation,
            packet_number,
            dispatch=dispatch,
            pick_lists=pick_lists,
        )

    def book_review(self, actor, job_id, components):
        return self._jobs.book_review(actor, job_id, components)

    def planned_book_components(self, actor, job_id, components):
        """Read-only browse of the same immutable input supplied to the document worker."""
        if not isinstance(components, BookComponentQuery):
            raise ValueError("A bounded Book page is required")
        with self._book_wait_lock:
            running = self._running_book
        if running is None or running[0].job_id != job_id or self._closing.is_set():
            return None
        attempt, query, packed = running
        if not self._jobs.owns_running_book(actor, attempt):
            return None
        if not self._book_browsers.acquire(blocking=False):
            raise ReportCapacity("Book component read capacity occupied")
        try:
            content = unpack_book_plan(packed, query)
            # This is the same capture format capture_book_resources writes before rendering.
            page = component_page(content | {"version": 1}, components)
            result = BookComponentPage.model_validate_json(json.dumps(page))
        finally:
            self._book_browsers.release()
        # No database transaction was held during decode or projection.
        return result if self._jobs.owns_running_book(actor, attempt) and not self._closing.is_set() else None

    def preparation_basis(self, actor, preparation_id):
        return self._jobs.preparation_basis(actor, preparation_id)

    def individual_preparation_basis(self, actor, preparation_id):
        return self._jobs.individual_preparation_basis(actor, preparation_id)

    def book_preparation_basis(self, actor, preparation_id):
        return self._jobs.book_preparation_basis(actor, preparation_id)

    def individual_reviewed(self, actor, preparation_id):
        from .individual_review import individual_preparation_view

        self._jobs.read(actor, preparation_id, document_kind="individual")
        return individual_preparation_view(self._jobs.result(actor, preparation_id))

    def content(self, actor, query: ReportContentQuery):
        def select(retained, selected):
            original = GenerationResult.model_validate_json(json.dumps(retained))
            if original.artifact.artifact_id != selected.artifact_id or original.artifact.sha256 != selected.sha256:
                raise ReportOriginalUnavailable("Report original unavailable")
            return original

        return self._content(actor, query, document_kind="report", select_original=select)

    def individual_content(self, actor, query: ReportContentQuery):
        from .individual_generation import IndividualGenerationResult

        def select(retained, selected):
            group = IndividualGenerationResult.model_validate_json(json.dumps(retained))
            original = next(
                (
                    row
                    for row in (group, *group.packets)
                    if row.artifact.artifact_id == selected.artifact_id and row.artifact.sha256 == selected.sha256
                ),
                None,
            )
            if original is None:
                raise ReportOriginalUnavailable("Individual original unavailable")
            return original

        return self._content(actor, query, document_kind="individual", select_original=select)

    def book_content(self, actor, query: ReportContentQuery):
        from .book_results import BookGenerationResult

        def select(retained, selected):
            book = BookGenerationResult.model_validate_json(json.dumps(retained))
            for original in book.originals:
                if (
                    original.artifact.artifact_id == selected.artifact_id
                    and original.artifact.sha256 == selected.sha256
                ):
                    return original
            raise ReportOriginalUnavailable("Book original unavailable")

        return self._content(actor, query, document_kind="book", select_original=select)

    @contextmanager
    def binder_ledger(self, actor, target):
        """Observations are private to the original owner and never grant delivery authority."""
        if not self._downloads.acquire(blocking=False):
            raise ReportCapacity("Document read capacity occupied")
        try:
            job_id = UUID(hex=target.job_id)
            attempt, retained = self._jobs.generated(actor, job_id, document_kind=target.kind)
            directory = self._execution.directory(attempt)
            if target.kind == "book":
                if retained["delivery_mode"] != "print":
                    raise ReportOriginalUnavailable("Book was not generated for print")
                claim = target.model_dump(mode="json", exclude={"kind"}) | {"version": 1, "actor_sid": actor.sid}
                expected = json.dumps(claim, separators=(",", ":"), sort_keys=True).encode()
                if read_bytes(directory / "print-claim.json", 4096) != expected:
                    raise ReportOriginalUnavailable("Different Book dispatch")
                packets = tuple(row["artifact"] for row in retained["originals"])
                original = packets[0]
            else:
                original = retained["artifact"]
                packets = (original,)
                if target.kind == "individual":
                    packets = tuple(row["artifact"] for row in retained["packets"])
            if original["artifact_id"] != target.artifact_id or original["sha256"] != target.sha256:
                raise ReportOriginalUnavailable("Different original")
            self._jobs.read(actor, job_id, document_kind=target.kind)
            yield BinderLedger(directory, target, tuple(row["page_count"] for row in packets))
            self._jobs.read(actor, job_id, document_kind=target.kind)
        finally:
            self._downloads.release()

    def claim_book_print(self, actor, claim, group_id):
        """Bind one completed Book to one device and dispatch, across service restarts."""
        from .book_results import BookGenerationResult

        if os.name != "nt":
            raise StoreConflict("Book print admission requires Windows")
        attempt, retained = self._jobs.generated(actor, UUID(hex=claim.job_id), document_kind="book")
        book = BookGenerationResult.model_validate_json(json.dumps(retained))
        first = book.originals[0].artifact
        if book.delivery_mode != "print" or first.artifact_id != claim.artifact_id or first.sha256 != claim.sha256:
            raise ReportOriginalUnavailable("Book print group unavailable")
        directory = self._execution.directory(attempt)
        target = directory / "print-claim.json"
        payload = json.dumps(
            {"version": 1, "actor_sid": actor.sid, "group_id": str(group_id), **claim.model_dump(mode="json")},
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
        if not target.exists():
            stage = directory / f"print-claim-{uuid4().hex}.pending"
            write_new(stage, payload)
            try:
                # Windows rename refuses an existing target. A lost acknowledgement
                # can replay only the exact same device and native group.
                stage.rename(target)
            except FileExistsError:
                stage.unlink()
        if read_bytes(target, 4096) != payload:
            raise StoreConflict("Book print group is claimed by a different dispatch")
        self._jobs.read(actor, attempt.job_id, document_kind="book")

    def _content(self, actor, query, *, document_kind, select_original):
        query = ReportContentQuery.model_validate_json(query.model_dump_json())
        if not self._downloads.acquire(blocking=False):
            raise ReportCapacity("Document read capacity occupied")
        try:
            attempt, retained = self._jobs.generated(actor, UUID(hex=query.job_id), document_kind=document_kind)
            original = select_original(retained, query)
            try:
                directory = self._execution.directory(attempt)
            except (OSError, ValueError) as error:
                raise ReportOriginalUnavailable("Document original unavailable") from error
            chunk = read_report_chunk(directory, original, query.offset)
            value = {
                "job_id": query.job_id,
                "artifact_id": query.artifact_id,
                "sha256": query.sha256,
                "byte_length": original.artifact.byte_length,
                "offset": chunk.offset,
                "next_offset": chunk.next_offset,
                "data_base64": base64.b64encode(chunk.data).decode("ascii"),
            }
            # File/hash work owns no SQL lease. Recheck authorization before
            # releasing any original bytes, including after revocation.
            self._jobs.read(actor, attempt.job_id, document_kind=document_kind)
            return value
        finally:
            self._downloads.release()

    def cancel(self, actor, preparation_id, *, expected_revision):
        return self._jobs.cancel(actor, preparation_id, expected_revision=expected_revision)

    @contextmanager
    def worker(self):
        if self._session is not None or self._closing.is_set():
            raise ReportCoordinatorBusy("Report coordinator is already active or closed")
        with self._database.connect() as session:
            session.autocommit = True
            acquired = False
            try:
                row = session.execute(
                    "SELECT pg_try_advisory_lock(177,2) AS acquired,pg_backend_pid() AS pid"
                ).fetchone()
                acquired = row["acquired"]
                if not acquired:
                    raise ReportCoordinatorBusy("Report coordinator is owned by another session")
                self._session = session
                self._session_pid = row["pid"]
                yield self
            finally:
                try:
                    if acquired:
                        self.close()
                finally:
                    if acquired:
                        if self._session is session:
                            self._session = None
                        if not session.closed:
                            try:
                                if not session.execute("SELECT pg_advisory_unlock(177,2) AS released").fetchone()[
                                    "released"
                                ]:
                                    raise StoreConflict("Report coordinator session ownership changed")
                            except BaseException:
                                session.close()  # Never return a possibly locked session to a pool.
                                raise
                    if not session.closed:
                        session.autocommit = False

    def _confirm_owner(self):
        if self._session is None:
            raise StoreConflict("Report coordinator requires its original owned session")
        current = self._session.execute(
            "SELECT pg_backend_pid() AS pid,EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' "
            "AND pid=pg_backend_pid() AND classid=177 AND objid=2 AND objsubid=2 AND granted) AS owned"
        ).fetchone()
        if current["pid"] != self._session_pid or current["owned"] is not True:
            raise StoreConflict("Report coordinator requires its original owned session")

    def _finish(self, attempt, **outcome):
        self._confirm_owner()
        try:
            return self._jobs.finish(attempt, **outcome)
        except (ReportConflict, ValueError):
            raise
        except Exception:
            # One exact-command reconciliation after a possibly lost commit
            # response. finish compares all attempt identities and bytes; no
            # native process or calculation is repeated by this operation.
            self._confirm_owner()
            return self._jobs.finish(attempt, **outcome)
        finally:
            self._wake_book_reader(attempt.job_id)

    def step(self) -> bool:
        if not self._step.acquire(blocking=False):
            return False
        try:
            self._confirm_owner()
            if self._closing.is_set():
                return False
            queue = self._jobs.scan()
            previous = queue.outstanding
            if previous is not None:
                if self._execution.cleanup_verified(previous):
                    self._jobs.interrupt(boot_id=previous.boot_id)
                    self._jobs.reconcile(previous, cleanup_verified=True)
                return False  # Never publish orphan output or implicitly retry.
            if not queue.ready_to_claim:
                # A local admission wakes the wait even if it raced this
                # snapshot. The periodic scan also sees external arrivals.
                return False
            try:
                attempt = self._jobs.claim(boot_id=self._boot)
            except Exception:
                # No native call has occurred in this step. While the original
                # exclusive coordinator is still owned, recognize only its
                # exact committed claim after an acknowledgement loss.
                self._confirm_owner()
                unconfirmed = self._jobs.outstanding()
                if unconfirmed is None or unconfirmed.boot_id != self._boot:
                    raise
                self._finish(unconfirmed, error="worker_lost", cleanup_verified=True)
                return True
            if attempt is None:
                return False
            if self._closing.is_set():
                self._finish(attempt, error="worker_lost", cleanup_verified=True)
                return True  # No process creation has been attempted.
            retained, generation, values, library, origin = None, None, None, None, None
            book_plan = None
            fallback = {"table": "table_failed", "prepare": "preparation_failed", "generate": "generation_failed"}[
                attempt.operation
            ]
            try:
                if isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
                    retained, origin = self._jobs.retained_origin_preparation(attempt)
                elif isinstance(attempt.command, GenerateReport):
                    retained = self._jobs.retained_preparation(attempt)
                else:
                    publication = self._sources.retained(attempt.command.generation_id)
                    if publication is None:
                        raise StoreConflict("Retained Report source unavailable")
                    generation = publication.generation
                    values = self._policies.retained_values(attempt.command.policy_revision)
                    selected = None
                    if isinstance(attempt.command, (PrepareIndividual, PrepareBook)) and attempt.command.library:
                        selected = attempt.command.library
                        if self._libraries is None or selected.resource_id != self._libraries.resource.resource_id:
                            raise StoreConflict("Retained Individual library unavailable")
                    if isinstance(attempt.command, PrepareBook) and self._book_planner is not None:
                        from .book_queries import BookPreparationQuery

                        query = BookPreparationQuery.model_validate_json(
                            attempt.command.model_dump_json(exclude={"document_kind", "command_id"})
                        )
                        if selected is not None:
                            from concurrent.futures import ThreadPoolExecutor

                            # Both identities are already fixed. Verify the library while the
                            # Inventory worker calculates the BOM without holding either SQL lease.
                            with ThreadPoolExecutor(max_workers=1) as pool:
                                pending_library = pool.submit(self._libraries.retained, selected.generation_id)
                                book_plan = self._book_planner(query)
                                library = pending_library.result()
                        else:
                            book_plan = self._book_planner(query)
                    elif selected is not None:
                        library = self._libraries.retained(selected.generation_id)
            except Exception:
                self._finish(attempt, error=fallback, cleanup_verified=True)
                return True  # No native execution was attempted.
            if self._closing.is_set():
                self._finish(attempt, error="worker_lost", cleanup_verified=True)
                return True
            prepared, error, no_launch = None, None, False
            try:
                resources = (
                    {"library": library} if isinstance(attempt.command, (PrepareIndividual, PrepareBook)) else {}
                )
                if book_plan is not None:
                    resources["book_plan"] = book_plan
                    if isinstance(book_plan, str) and 0 < len(book_plan) <= MAX_PACKED_BOOK:
                        with self._book_wait_lock:
                            self._running_book = (attempt, query, book_plan)
                        self._wake_book_reader(attempt.job_id, components_ready=True)
                if isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
                    resources = {"preparation_attempt": origin}
                prepared = self._execution.execute(
                    attempt,
                    generation,
                    values,
                    policy_revision=attempt.command.policy_revision,
                    retained_preparation=retained,
                    **resources,
                )
            except DocumentExecutionError as failure:
                error = failure.reason
                no_launch = failure.no_launch
            except Exception:
                error = "cleanup_unverified"
            cleanup = no_launch or self._execution.cleanup_verified(attempt)
            if not cleanup:
                prepared, error = None, "cleanup_unverified"
            outcome = (
                {"result": json.dumps(prepared, separators=(",", ":"), allow_nan=False).encode()}
                if prepared is not None
                else {"error": error or fallback}
            )
            self._finish(attempt, **outcome, cleanup_verified=cleanup)
            return True
        finally:
            with self._book_wait_lock:
                self._running_book = None
            self._step.release()

    def close(self):
        self._closing.set()
        self._admitted.set()
        self._wake_book_reader()
        self._execution.close()  # Signals the pipe before waiting for the step.
        if not self._step.acquire(timeout=CLEANUP_SECONDS + 5):
            raise DocumentExecutionError("cleanup_unverified")
        self._step.release()

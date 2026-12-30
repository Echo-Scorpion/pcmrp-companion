"""One durable bounded queue for Report tables, preparations and generation."""

from dataclasses import dataclass
from hashlib import sha256
from threading import Lock
from uuid import UUID, uuid4

from book_builder.contract_json import read_object
from pcmrp.production_planning import planning_as_of_date

from .book_components import BookComponentQuery, book_review_json
from .book_inspection import BookInspectionQuery
from .report_results import confirmed_book_preparation, report_snapshot, validate_result
from .report_work import (
    ATTEMPT_SECONDS,
    CAPTURED_ORIGIN_COMMANDS,
    GENERATE_COMMANDS,
    OPERATION_ERRORS,
    QUEUE_CAPACITY,
    GenerateBook,
    GenerateIndividual,
    GenerateReport,
    PrepareBook,
    PrepareIndividual,
    PrepareReport,
    ReportAttempt,
    ReportJob,
    decode_command,
    operation,
)
from .store import ServiceStore, StoreConflict, authorize

FIRST_BOOK_PAGE = BookComponentQuery()
MAX_CACHED_BOOK_PAGE = 256 * 1024
_ELIGIBLE_QUEUE = (
    "FROM companion_service.report_jobs r JOIN companion_service.principals p ON p.sid=r.actor_sid AND p.enabled "
    "WHERE r.state='queued'"
)
_EXECUTION_GUARD = "SELECT singleton FROM companion_service.report_execution_guard WHERE singleton"


@dataclass(frozen=True, slots=True)
class ReportQueueScan:
    outstanding: ReportAttempt | None
    ready_to_claim: bool


class ReportCapacity(RuntimeError):
    """Eight queued/running/uncertain Report operations already occupy admission."""


class ReportConflict(StoreConflict):
    def __init__(self, code):
        if code not in {
            "changed_command",
            "stale_basis",
            "stale_attempt",
            "invalid_result",
            "stale_revision",
            "preparation_unavailable",
        }:
            raise ValueError("Invalid Report conflict")
        self.code = code
        super().__init__(code)


def _identity(value):
    if not isinstance(value, UUID) or not value.int:
        raise ValueError("A nonzero Report identity is required")


def _job(row):
    if row is None:
        raise KeyError("Report work unavailable")
    return ReportJob(*(row[name] for name in ReportJob.__dataclass_fields__))


def _request(row):
    payload = bytes(row["request"])
    if sha256(payload).digest() != bytes(row["request_sha256"]):
        raise StoreConflict("Retained Report request integrity differs")
    command = decode_command(row["operation"], payload)
    if any(
        row[name] != getattr(command, name)
        for name in ("command_id", "generation_id", "policy_revision", "business_date")
    ) or row["related_preparation_id"] != (command.preparation_id if isinstance(command, GENERATE_COMMANDS) else None):
        raise StoreConflict("Retained Report basis differs from its command")
    return command


def _matching_preparation(row, command):
    if row is None:
        return False
    prepared = _request(row)
    if isinstance(command, GenerateIndividual):
        return isinstance(prepared, PrepareIndividual) and prepared.items == command.items
    if isinstance(command, GenerateBook):
        return isinstance(prepared, PrepareBook)
    return isinstance(command, GenerateReport) and isinstance(prepared, PrepareReport)


@dataclass(frozen=True)
class _FirstBookPage:
    job_id: UUID
    identity: tuple
    content: bytes

    @classmethod
    def from_completed(cls, row, content):
        fields = ("actor_sid", "attempt_id", "boot_id", "deadline", "state_revision", "request_sha256", "result_sha256")
        return cls(row["job_id"], tuple(row[field] for field in fields), content)


def _document_kind(command):
    return getattr(command, "document_kind", "report")


def pending_document_jobs(connection, actor):
    """Use the existing admission bound. Read no result bytes and never claim a job."""
    authorize(connection, actor)
    rows = connection.execute(
        """SELECT job_id,operation,command_id,generation_id,policy_revision,business_date,
                  related_preparation_id,request,request_sha256,state
           FROM companion_service.report_jobs
           WHERE actor_sid=%s AND state IN ('queued','running','uncertain')
           ORDER BY created_at,job_id LIMIT %s""",
        (actor.sid, QUEUE_CAPACITY),
    ).fetchall()
    return tuple(
        {
            "job_id": row["job_id"].hex,
            "kind": _document_kind(_request(row)),
            "operation": row["operation"],
            "state": row["state"],
        }
        for row in rows
    )


def _book_review_capture(payload, job_id, command):
    prepared, _, captured = confirmed_book_preparation(payload, job_id, command)
    return prepared["view"] | {"library": prepared["basis"]["library"]}, captured


def _history(connection, row):
    connection.execute(
        "INSERT INTO companion_service.report_job_history "
        "(job_id,state_revision,state,attempt_id,boot_id,error,result_sha256) VALUES (%s,%s,%s,%s,%s,%s,%s)",
        tuple(
            row[name]
            for name in ("job_id", "state_revision", "state", "attempt_id", "boot_id", "error", "result_sha256")
        ),
    )


class ReportJobs:
    def __init__(self, database, *, source_instance: UUID):
        self._store = ServiceStore(database, source_instance=source_instance)
        self._book_page_lock = Lock()
        self._book_page = None

    def _guard(self, connection, *, skip_busy=False):
        self._store.state(connection)
        lock = " FOR UPDATE SKIP LOCKED" if skip_busy else " FOR UPDATE"
        if connection.execute(_EXECUTION_GUARD + lock).fetchone():
            return True
        # Only a new claim may yield to a concurrent admission. A missing
        # guard is an integrity error, never permission to proceed unlocked.
        if skip_busy and connection.execute(_EXECUTION_GUARD).fetchone():
            return False
        raise StoreConflict("Report execution guard unavailable")

    def admit(self, actor, command, *, check_library=None) -> ReportJob:
        kind = operation(command)
        payload = command.model_dump_json().encode()
        command = decode_command(kind, payload)
        if not 1 <= len(payload) <= 2097152:
            raise ValueError("Report command exceeds request capacity")
        with self._store.transaction(write=True) as connection:
            authorize(connection, actor)
            self._guard(connection)
            previous = connection.execute(
                "SELECT * FROM companion_service.report_jobs WHERE actor_sid=%s AND command_id=%s",
                (actor.sid, command.command_id),
            ).fetchone()
            if previous:
                if previous["operation"] != kind or _request(previous) != command:
                    raise ReportConflict("changed_command")
                return _job(previous)
            if isinstance(command, GENERATE_COMMANDS):
                prepared = connection.execute(
                    "SELECT operation,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
                    "request,request_sha256,result_sha256 FROM companion_service.report_jobs "
                    "WHERE job_id=%s AND actor_sid=%s AND operation='prepare' AND state='completed'",
                    (command.preparation_id, actor.sid),
                ).fetchone()
                if (
                    not _matching_preparation(prepared, command)
                    or bytes(prepared["result_sha256"]).hex() != command.preparation_result_sha256
                    or any(
                        prepared[name] != getattr(command, name)
                        for name in ("generation_id", "policy_revision", "business_date")
                    )
                ):
                    raise ReportConflict("preparation_unavailable")
            else:
                state = self._store.state(connection, lock=True)
                if (
                    state["active_generation"] != command.generation_id
                    or state["policy_revision"] != command.policy_revision
                    or planning_as_of_date() != command.business_date.isoformat()
                ):
                    raise ReportConflict("stale_basis")
                if check_library is not None:
                    check_library(command.library)
            occupied = connection.execute(
                "SELECT count(*) AS count FROM companion_service.report_jobs WHERE state IN ('queued','running','uncertain')"
            ).fetchone()["count"]
            if occupied >= QUEUE_CAPACITY:
                raise ReportCapacity("Report work queue is full")
            row = connection.execute(
                "INSERT INTO companion_service.report_jobs "
                "(job_id,operation,actor_sid,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
                "request,request_sha256,state,state_revision) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'queued',1) RETURNING *",
                (
                    uuid4(),
                    kind,
                    actor.sid,
                    command.command_id,
                    command.generation_id,
                    command.policy_revision,
                    command.business_date,
                    command.preparation_id if isinstance(command, GENERATE_COMMANDS) else None,
                    payload,
                    sha256(payload).digest(),
                ),
            ).fetchone()
            _history(connection, row)
            return _job(row)

    def read(self, actor, job_id: UUID, *, document_kind=None) -> ReportJob:
        _identity(job_id)
        if document_kind not in {None, "report", "individual", "book"}:
            raise ValueError("Unknown document kind")
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)
            row = connection.execute(
                "SELECT job_id,operation,generation_id,policy_revision,business_date,state,state_revision,error,"
                "command_id,related_preparation_id,request,request_sha256 "
                "FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s",
                (job_id, actor.sid),
            ).fetchone()
        if row is None or (document_kind is not None and _document_kind(_request(row)) != document_kind):
            raise KeyError("Document work unavailable")
        return _job(row)

    def owns_running_book(self, actor, attempt):
        """Authorize browsing only while this exact admitted claim is current."""
        self._validate_attempt(attempt)
        if not isinstance(attempt.command, PrepareBook):
            return False
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)
            row = connection.execute(
                "SELECT operation,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
                "request,request_sha256 FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s "
                "AND state='running' AND operation='prepare' AND attempt_id=%s AND boot_id=%s AND deadline=%s "
                "AND deadline>=clock_timestamp()",
                (attempt.job_id, actor.sid, attempt.attempt_id, attempt.boot_id, attempt.deadline),
            ).fetchone()
            return row is not None and _request(row) == attempt.command

    def _completed_result(self, actor, job_id: UUID, *, book_page_key=None):
        _identity(job_id)
        columns, params = "*", ()
        if book_page_key is not None:
            # Return the full bytes on every miss. Only an exact row and an
            # independently hashed result can use the already validated page.
            columns = (
                "operation,command_id,generation_id,policy_revision,business_date,related_preparation_id,"
                "request,request_sha256,result_sha256,CASE WHEN "
                "(actor_sid,attempt_id,boot_id,deadline,state_revision,request_sha256,result_sha256)="
                "(%s,%s,%s,%s,%s,%s,%s) AND result_sha256=sha256(result) "
                "THEN NULL ELSE coalesce(result,''::bytea) END AS result"
            )
            params = book_page_key
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)
            row = connection.execute(
                f"SELECT {columns} FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s AND state='completed'",
                (*params, job_id, actor.sid),
            ).fetchone()
            if row is None:
                raise KeyError("Report result unavailable")
            if row["result"] is None and book_page_key is None:
                raise StoreConflict("Retained Report result unavailable")
            payload = bytes(row["result"]) if row["result"] is not None else None
        # Large JSON validation does not keep an idle SQL transaction open.
        return row, payload

    def result(self, actor, job_id: UUID) -> dict:
        row, payload = self._completed_result(actor, job_id)
        return self._result(row, payload)

    def report_with_snapshot(self, actor, job_id: UUID):
        row, payload = self._completed_result(actor, job_id)
        command = _request(row)
        if _document_kind(command) != "report":
            raise KeyError("Report unavailable")
        result = self._result(row, payload)
        if isinstance(command, GenerateReport):
            # Resolve the verified original's own preparation, including its captured filters.
            original, source = self._retained_preparation(self._attempt(row, command), require_running=False)
            return result, report_snapshot(_request(source), read_object(original))
        return result, report_snapshot(command, result)

    def book_overlap(self, actor, job_id: UUID, reviewed):
        from .work_order_overlap import book_overlap

        row, payload = self._completed_result(actor, job_id)
        command = self._result_command(row, payload)
        preparation_id = job_id
        if isinstance(command, GenerateBook):
            prepared, origin = self._retained_preparation(self._attempt(row, command), require_running=False)
            validate_result(payload, job_id, command, retained_preparation=prepared)
            command = _request(origin)
            payload = prepared
            preparation_id = origin["job_id"]
        if not isinstance(command, PrepareBook):
            raise KeyError("Book unavailable")
        _, _, captured = confirmed_book_preparation(payload, preparation_id, command)
        return book_overlap(job_id.hex, captured, reviewed)

    def individual_original(self, actor, job_id: UUID):
        row, payload = self._completed_result(actor, job_id)
        command = _request(row)
        if not isinstance(command, GenerateIndividual):
            raise KeyError("Work Order unavailable")
        return self._result(row, payload), command.separate_request

    def book_review(self, actor, job_id: UUID, components):
        page = None
        if components == FIRST_BOOK_PAGE:
            with self._book_page_lock:
                page = self._book_page
        key = page.identity if page is not None and page.job_id == job_id else None
        row, payload = self._completed_result(actor, job_id, book_page_key=key)
        command = _request(row) if payload is None else self._result_command(row, payload)
        if not isinstance(command, PrepareBook):
            raise KeyError("Book preparation unavailable")
        if payload is None and key is not None:
            return page.content
        view, captured = _book_review_capture(payload, job_id, command)
        if isinstance(components, BookInspectionQuery) and components.compare_to:
            other = UUID(hex=components.compare_to)
            # Recheck ownership, result digest and admitted selection for both
            # preparations. Never compare against a newly scanned library.
            other_row, other_payload = self._completed_result(actor, other)
            other_command = self._result_command(other_row, other_payload)
            if not isinstance(other_command, PrepareBook):
                raise KeyError("Book preparation unavailable")
            _, comparison = _book_review_capture(other_payload, other, other_command)
            return book_review_json(view, captured, components, comparison=comparison)
        return book_review_json(view, captured, components)

    def generated(self, actor, job_id: UUID, *, document_kind=None):
        """Private attempt identity and receipt for this person's completed PDF."""
        _identity(job_id)
        if document_kind not in {None, "report", "individual", "book"}:
            raise ValueError("Unknown document kind")
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)
            row = connection.execute(
                "SELECT * FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s "
                "AND operation='generate' AND state='completed'",
                (job_id, actor.sid),
            ).fetchone()
            if row is None:
                raise KeyError("Report original unavailable")
            payload = bytes(row["result"])
        command = _request(row)
        if document_kind is not None and _document_kind(command) != document_kind:
            raise KeyError("Document original unavailable")
        return self._attempt(row, command), self._result(row, payload)

    @staticmethod
    def _result_command(row, payload):
        if sha256(payload).digest() != bytes(row["result_sha256"]):
            raise StoreConflict("Retained Report result integrity differs")
        return _request(row)

    def _result(self, row, payload):
        command = self._result_command(row, payload)
        retained = (
            self._retained_preparation(self._attempt(row, command), require_running=False)[0]
            if isinstance(command, CAPTURED_ORIGIN_COMMANDS)
            else None
        )
        return validate_result(payload, row["job_id"], command, retained_preparation=retained)

    def preparation_basis(self, actor, preparation_id: UUID):
        """Admission reads only immutable metadata; the worker later reads bytes."""
        row = self._preparation_basis(actor, preparation_id)
        if not isinstance(_request(row), PrepareReport):
            raise KeyError("Report preparation unavailable")
        return _job(row), bytes(row["result_sha256"]).hex()

    def individual_preparation_basis(self, actor, preparation_id: UUID):
        row = self._preparation_basis(actor, preparation_id)
        command = _request(row)
        if not isinstance(command, PrepareIndividual):
            raise KeyError("Individual preparation unavailable")
        return _job(row), bytes(row["result_sha256"]).hex(), command.items

    def book_preparation_basis(self, actor, preparation_id: UUID):
        row = self._preparation_basis(actor, preparation_id)
        if not isinstance(_request(row), PrepareBook):
            raise KeyError("Book preparation unavailable")
        return _job(row), bytes(row["result_sha256"]).hex()

    def _preparation_basis(self, actor, preparation_id):
        _identity(preparation_id)
        with self._store.transaction() as connection:
            self._store.state(connection)
            authorize(connection, actor)
            row = connection.execute(
                "SELECT job_id,operation,command_id,generation_id,policy_revision,business_date,state,state_revision,error,"
                "related_preparation_id,request,request_sha256,result_sha256 "
                "FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s AND operation='prepare' AND state='completed'",
                (preparation_id, actor.sid),
            ).fetchone()
            if row is None:
                raise KeyError("Report preparation unavailable")
        return row

    def retained_preparation(self, attempt: ReportAttempt) -> bytes:
        """Host-only exact completed preparation belonging to the claimed person."""
        self._validate_attempt(attempt)
        if not isinstance(attempt.command, GenerateReport):
            raise ValueError("Report generation claim required")
        return self._retained_preparation(attempt)[0]

    def retained_origin_preparation(self, attempt: ReportAttempt):
        self._validate_attempt(attempt)
        if not isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
            raise ValueError("An owned preparation generation claim is required")
        payload, row = self._retained_preparation(attempt)
        return payload, self._attempt(row, _request(row))

    def _retained_preparation(self, attempt, *, require_running=True):
        self._validate_attempt(attempt)
        if not isinstance(attempt.command, GENERATE_COMMANDS):
            raise ValueError("Generation claim required")
        with self._store.transaction() as connection:
            self._store.state(connection)
            claimed = self._attempt_row(connection, attempt)
            if require_running and claimed["state"] != "running":
                raise ReportConflict("stale_attempt")
            row = connection.execute(
                "SELECT * FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s "
                "AND operation='prepare' AND state='completed'",
                (attempt.command.preparation_id, claimed["actor_sid"]),
            ).fetchone()
            if (
                not _matching_preparation(row, attempt.command)
                or bytes(row["result_sha256"]).hex() != attempt.command.preparation_result_sha256
            ):
                raise ReportConflict("preparation_unavailable")
            payload = bytes(row["result"])
        self._result(row, payload)
        return payload, row

    def cancel(self, actor, job_id: UUID, *, expected_revision: int) -> ReportJob:
        _identity(job_id)
        if type(expected_revision) is not int or not 1 <= expected_revision <= 0x7FFFFFFFFFFFFFFF:
            raise ValueError("Invalid Report revision")
        with self._store.transaction(write=True) as connection:
            authorize(connection, actor)
            self._guard(connection)
            row = connection.execute(
                "SELECT * FROM companion_service.report_jobs WHERE job_id=%s AND actor_sid=%s", (job_id, actor.sid)
            ).fetchone()
            if row is None:
                raise KeyError("Report work unavailable")
            if row["state"] == "cancelled" and row["state_revision"] == expected_revision + 1:
                return _job(row)
            if row["state"] != "queued" or row["state_revision"] != expected_revision:
                raise ReportConflict("stale_revision")
            row = connection.execute(
                "UPDATE companion_service.report_jobs SET state='cancelled',state_revision=state_revision+1 WHERE job_id=%s RETURNING *",
                (job_id,),
            ).fetchone()
            _history(connection, row)
            return _job(row)

    def claim(self, *, boot_id: UUID) -> ReportAttempt | None:
        _identity(boot_id)
        with self._store.transaction(write=True) as connection:
            if not self._guard(connection, skip_busy=True):
                return None
            if connection.execute(
                "SELECT 1 FROM companion_service.report_jobs WHERE state IN ('running','uncertain') LIMIT 1"
            ).fetchone():
                return None
            row = connection.execute(
                f"SELECT r.* {_ELIGIBLE_QUEUE} ORDER BY r.created_at,r.job_id LIMIT 1 FOR UPDATE OF r"
            ).fetchone()
            if row is None:
                return None
            command = _request(row)
            row = connection.execute(
                "UPDATE companion_service.report_jobs SET state='running',state_revision=state_revision+1,attempt_id=%s,boot_id=%s,"
                "deadline=clock_timestamp()+(%s * interval '1 second') WHERE job_id=%s RETURNING *",
                (uuid4(), boot_id, ATTEMPT_SECONDS, row["job_id"]),
            ).fetchone()
            _history(connection, row)
            return self._attempt(row, command)

    def outstanding(self) -> ReportAttempt | None:
        return self.scan().outstanding

    def scan(self) -> ReportQueueScan:
        """One read snapshot. Only the locked claim can authorize execution."""
        with self._store.transaction() as connection:
            self._store.state(connection)
            rows = connection.execute(
                "SELECT * FROM companion_service.report_jobs WHERE state IN ('running','uncertain') ORDER BY created_at,job_id LIMIT 2"
            ).fetchall()
            if len(rows) > 1:
                raise StoreConflict("Report work has competing retained claims")
            if rows:
                return ReportQueueScan(self._attempt(rows[0], _request(rows[0])), ready_to_claim=False)
            ready = connection.execute(
                f"SELECT EXISTS (SELECT 1 {_ELIGIBLE_QUEUE}) AS ready FROM ({_EXECUTION_GUARD}) AS guard"
            ).fetchone()
            if not ready:
                raise StoreConflict("Report execution guard unavailable")
            return ReportQueueScan(None, ready_to_claim=ready["ready"])

    def _attempt(self, row, command):
        attempt = ReportAttempt(
            self._store.database.instance_id, row["job_id"], row["attempt_id"], row["boot_id"], row["deadline"], command
        )
        self._validate_attempt(attempt)
        return attempt

    def finish(
        self, attempt: ReportAttempt, *, result: bytes | None = None, error: str | None = None, cleanup_verified: bool
    ):
        self._validate_attempt(attempt)
        if type(cleanup_verified) is not bool or (
            error is not None and error not in OPERATION_ERRORS[attempt.operation]
        ):
            raise ValueError("Invalid Report termination evidence")
        if (result is None) == (error is None):
            raise ValueError("Exactly one Report result or finite error required")
        book_capture = None
        if result is not None:
            try:
                if isinstance(attempt.command, PrepareBook):
                    book_view, book_capture = _book_review_capture(result, attempt.job_id, attempt.command)
                else:
                    retained = (
                        self._retained_preparation(attempt, require_running=False)[0]
                        if isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS)
                        else None
                    )
                    validate_result(result, attempt.job_id, attempt.command, retained_preparation=retained)
            except (ValueError, UnicodeError) as failure:
                raise ReportConflict("invalid_result") from failure
        with self._store.transaction(write=True) as connection:
            self._guard(connection)
            row = self._attempt_row(connection, attempt)
            if row["state"] != "running":
                if (
                    row["state"] == ("completed" if result is not None else "failed")
                    and cleanup_verified
                    and row["error"] == error
                    and (bytes(row["result"]) if row["result"] is not None else None) == result
                ):
                    return _job(row)
                raise ReportConflict("stale_attempt")
            if connection.execute("SELECT clock_timestamp() > %s AS expired", (attempt.deadline,)).fetchone()[
                "expired"
            ]:
                result, error = None, "deadline_exceeded"
            state = ("completed" if result is not None else "failed") if cleanup_verified else "uncertain"
            if not cleanup_verified:
                result, error = None, "cleanup_unverified"
            row = connection.execute(
                "UPDATE companion_service.report_jobs SET state=%s,state_revision=state_revision+1,result=%s,result_sha256=%s,error=%s "
                "WHERE job_id=%s RETURNING job_id,operation,generation_id,policy_revision,business_date,state,"
                "state_revision,error,actor_sid,attempt_id,boot_id,deadline,request_sha256,result_sha256",
                (state, result, sha256(result).digest() if result is not None else None, error, attempt.job_id),
            ).fetchone()
            _history(connection, row)
        if book_capture is not None and row["state"] == "completed":
            # The row is durably committed. A missing/legacy component page must
            # not change its completion or prevent reopening the saved review.
            try:
                page = book_review_json(book_view, book_capture, FIRST_BOOK_PAGE)
            except (LookupError, TypeError, ValueError, AttributeError):
                page = None
            if page is not None and len(page) <= MAX_CACHED_BOOK_PAGE:
                with self._book_page_lock:
                    self._book_page = _FirstBookPage.from_completed(row, page)
        return _job(row)

    def interrupt(self, *, boot_id: UUID) -> int:
        _identity(boot_id)
        with self._store.transaction(write=True) as connection:
            self._guard(connection)
            rows = connection.execute(
                "UPDATE companion_service.report_jobs SET state='uncertain',state_revision=state_revision+1,error='worker_lost' "
                "WHERE state='running' AND boot_id=%s RETURNING *",
                (boot_id,),
            ).fetchall()
            for row in rows:
                _history(connection, row)
            return len(rows)

    def reconcile(self, attempt: ReportAttempt, *, cleanup_verified: bool) -> bool:
        self._validate_attempt(attempt)
        if type(cleanup_verified) is not bool:
            raise ValueError("Invalid Report cleanup evidence")
        if not cleanup_verified:
            return False
        with self._store.transaction(write=True) as connection:
            self._guard(connection)
            row = self._attempt_row(connection, attempt)
            if row["state"] != "uncertain":
                return False
            row = connection.execute(
                "UPDATE companion_service.report_jobs SET state='failed',state_revision=state_revision+1 WHERE job_id=%s RETURNING *",
                (attempt.job_id,),
            ).fetchone()
            _history(connection, row)
            return True

    def _validate_attempt(self, attempt):
        if not isinstance(attempt, ReportAttempt) or attempt.instance_id != self._store.database.instance_id:
            raise ReportConflict("stale_attempt")
        for value in (attempt.job_id, attempt.attempt_id, attempt.boot_id):
            _identity(value)

    @staticmethod
    def _attempt_row(connection, attempt):
        row = connection.execute(
            "SELECT * FROM companion_service.report_jobs WHERE job_id=%s AND attempt_id=%s AND boot_id=%s AND deadline=%s",
            (attempt.job_id, attempt.attempt_id, attempt.boot_id, attempt.deadline),
        ).fetchone()
        if row is None or _request(row) != attempt.command:
            raise ReportConflict("stale_attempt")
        return row

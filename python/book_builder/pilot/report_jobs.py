"""One durable synthetic Report at a time, with retained capture and artifacts."""

import json
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from hashlib import sha256
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from .planning import PilotPlanning
from .policy import Actor, InvalidRequest, PolicyService, _authorize, _validate_actor
from .report import RenderedReport
from .report_attempt import CleanupEvidence, ReportAttempt
from .report_execution import ReportExecution, ReportExecutionError
from .schema import RuntimeDatabase


class ReportBusy(RuntimeError):
    pass


class ReportConflict(ValueError):
    def __init__(self, code: str):
        if code not in ("changed_command", "stale_revision", "cleanup_required"):
            raise ValueError("Invalid Report conflict category")
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class ReportJob:
    report_id: UUID
    policy_revision: int
    state: str
    state_revision: int
    attempt_id: UUID | None
    error: str | None


def _digest(value) -> str:
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def _view(row):
    if not row:
        raise KeyError("Report not found")
    return ReportJob(
        *(row[name] for name in ("report_id", "policy_revision", "state", "state_revision", "attempt_id", "error"))
    )


def _validate_id(report_id):
    if not isinstance(report_id, UUID):
        raise InvalidRequest("Invalid Report identifier")


def _record(connection, row):
    connection.execute(
        "INSERT INTO pilot.report_history (report_id, state_revision, state, attempt_id, error) VALUES (%s, %s, %s, %s, %s)",
        (row["report_id"], row["state_revision"], row["state"], row["attempt_id"], row["error"]),
    )


def _check_preparation(connection, actor, command_id, revision):
    _authorize(connection, actor)
    existing = connection.execute(
        "SELECT * FROM pilot.reports WHERE actor_sid = %s AND command_id = %s", (actor.sid, command_id)
    ).fetchone()
    if existing:
        if existing["policy_revision"] != revision:
            raise ReportConflict("changed_command")
        return _view(existing)
    if connection.execute(
        "SELECT 1 FROM pilot.reports WHERE state IN ('queued', 'running', 'uncertain') LIMIT 1"
    ).fetchone():
        raise ReportBusy("Report capacity occupied")
    return None


class ReportJobs:
    @property
    def instance_id(self) -> UUID:
        return self._database.instance_id

    def __init__(self, database: RuntimeDatabase):
        self._database = database

    def prepare(self, actor: Actor, *, command_id: UUID, revision: int) -> ReportJob:
        _validate_actor(actor)
        if not isinstance(command_id, UUID) or type(revision) is not int or not 1 <= revision <= 0x7FFFFFFFFFFFFFFF:
            raise InvalidRequest("Invalid Report command or policy revision")
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            existing = _check_preparation(connection, actor, command_id, revision)
            if existing:
                return existing
        # Capture an immutable policy revision without occupying the queue or
        # policy locks. Admission is checked again under both locks before save.
        capture = PilotPlanning(PolicyService(self._database)).capture(actor, revision=revision)
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.state WHERE singleton FOR UPDATE")
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            existing = _check_preparation(connection, actor, command_id, revision)
            if existing:
                return existing
            row = connection.execute(
                "INSERT INTO pilot.reports (report_id, actor_sid, command_id, policy_revision, capture, capture_sha256, state, state_revision) "
                "VALUES (%s, %s, %s, %s, %s, %s, 'queued', 1) RETURNING *",
                (uuid4(), actor.sid, command_id, revision, Jsonb(capture), _digest(capture)),
            ).fetchone()
            _record(connection, row)
            return _view(row)

    def read(self, actor: Actor, report_id: UUID) -> ReportJob:
        _validate_actor(actor)
        _validate_id(report_id)
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor)
            return _view(
                connection.execute("SELECT * FROM pilot.reports WHERE report_id = %s", (report_id,)).fetchone()
            )

    def download(self, actor: Actor, report_id: UUID) -> RenderedReport:
        _validate_actor(actor)
        _validate_id(report_id)
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor)
            row = connection.execute(
                "SELECT a.* FROM pilot.report_artifacts a JOIN pilot.reports r USING (report_id) "
                "WHERE r.report_id = %s AND r.state = 'completed' AND r.attempt_id = a.attempt_id",
                (report_id,),
            ).fetchone()
            if not row:
                raise KeyError("Report artifact unavailable")
            content = bytes(row["content"])
            if len(content) != row["size"] or sha256(content).hexdigest() != row["sha256"]:
                raise ValueError("Report artifact integrity failed")
            return RenderedReport(content, row["sha256"], row["size"], row["pages"])

    def history(self, actor: Actor, report_id: UUID, *, after: int = 0) -> tuple[dict, ...]:
        _validate_actor(actor)
        _validate_id(report_id)
        if type(after) is not int or not 0 <= after <= 0x7FFFFFFFFFFFFFFF:
            raise InvalidRequest("Invalid Report history cursor")
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            _authorize(connection, actor)
            return tuple(
                connection.execute(
                    "SELECT * FROM pilot.report_history WHERE report_id = %s AND state_revision > %s ORDER BY state_revision LIMIT 128",
                    (report_id, after),
                ).fetchall()
            )

    def retry(self, actor: Actor, report_id: UUID, *, command_id: UUID, expected_revision: int) -> ReportJob:
        """Explicitly retry retained inputs; repeated commands cannot rerun work."""
        _validate_actor(actor)
        _validate_id(report_id)
        if (
            not isinstance(command_id, UUID)
            or type(expected_revision) is not int
            or not 1 <= expected_revision <= 0x7FFFFFFFFFFFFFFF
        ):
            raise InvalidRequest("Invalid Report retry command")
        with self._database.connect() as connection:
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.state WHERE singleton FOR UPDATE")
            _authorize(connection, actor)
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            previous = connection.execute(
                "SELECT * FROM pilot.report_retries WHERE actor_sid = %s AND command_id = %s", (actor.sid, command_id)
            ).fetchone()
            if previous:
                if previous["report_id"] != report_id or previous["expected_revision"] != expected_revision:
                    raise ReportConflict("changed_command")
                value = previous["outcome"]
                return ReportJob(**{**value, "report_id": UUID(value["report_id"])})
            current = connection.execute("SELECT * FROM pilot.reports WHERE report_id = %s", (report_id,)).fetchone()
            if not current:
                raise KeyError("Report not found")
            if current["state_revision"] != expected_revision or current["state"] not in ("failed", "uncertain"):
                raise ReportConflict("stale_revision")
            if current["state"] == "uncertain":
                raise ReportConflict("cleanup_required")
            if connection.execute(
                "SELECT 1 FROM pilot.reports WHERE report_id <> %s AND state IN ('queued', 'running', 'uncertain') LIMIT 1",
                (report_id,),
            ).fetchone():
                raise ReportBusy("Report capacity occupied")
            row = connection.execute(
                "UPDATE pilot.reports SET state = 'queued', state_revision = state_revision + 1, "
                "attempt_id = NULL, boot_id = NULL, error = NULL WHERE report_id = %s RETURNING *",
                (report_id,),
            ).fetchone()
            result = _view(row)
            connection.execute(
                "INSERT INTO pilot.report_retries VALUES (%s, %s, %s, %s, %s)",
                (
                    actor.sid,
                    command_id,
                    report_id,
                    expected_revision,
                    Jsonb({**asdict(result), "report_id": str(report_id)}),
                ),
            )
            _record(connection, row)
            return result

    @contextmanager
    def worker(self, *, boot_id: UUID | None = None):
        if boot_id is not None and (not isinstance(boot_id, UUID) or not boot_id.int):
            raise ValueError("Invalid Report worker boot")
        connection = self._database.connect()
        connection.autocommit = True
        try:
            if not connection.execute("SELECT pg_try_advisory_lock(170, 2) AS acquired").fetchone()["acquired"]:
                raise ReportBusy("Report worker already owns this instance")
            worker = _ReportWorker(connection, self.instance_id, boot_id or uuid4())
            yield worker
        finally:
            connection.close()  # Releases only this connection's session lock.


class _ReportWorker:
    def __init__(self, connection, instance_id: UUID, boot_id: UUID):
        self._connection = connection
        self._instance = instance_id
        self._boot = boot_id
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            lost = connection.execute(
                "UPDATE pilot.reports SET state = 'uncertain', state_revision = state_revision + 1, "
                "error = 'worker_lost' WHERE state = 'running' RETURNING *"
            ).fetchall()
            for row in lost:
                _record(connection, row)

    def execute_next(self, execution: ReportExecution) -> bool:
        self.reconcile(execution)
        attempt = self.claim()
        if attempt is None:
            return False
        try:
            artifact = execution.render(attempt)
        except ReportExecutionError as error:
            self.fail(attempt, error.reason)
        else:
            self.complete(attempt, artifact)
        return True

    def claim(self) -> ReportAttempt | None:
        connection = self._connection
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            if connection.execute(
                "SELECT 1 FROM pilot.reports WHERE state IN ('running', 'uncertain') LIMIT 1"
            ).fetchone():
                return None
            row = connection.execute(
                "SELECT * FROM pilot.reports WHERE state = 'queued' ORDER BY created_at, report_id LIMIT 1 FOR UPDATE"
            ).fetchone()
            if not row:
                return None
            if _digest(row["capture"]) != row["capture_sha256"]:
                raise ValueError("Retained Report capture integrity failed")
            row = connection.execute(
                "UPDATE pilot.reports SET state = 'running', state_revision = state_revision + 1, "
                "attempt_id = %s, boot_id = %s WHERE report_id = %s RETURNING *",
                (uuid4(), self._boot, row["report_id"]),
            ).fetchone()
            _record(connection, row)
            return ReportAttempt(self._instance, row["report_id"], row["attempt_id"], self._boot, row["capture"])

    @property
    def cleanup_required(self) -> bool:
        return (
            self._connection.execute("SELECT 1 FROM pilot.reports WHERE state = 'uncertain' LIMIT 1").fetchone()
            is not None
        )

    def reconcile(self, execution: CleanupEvidence) -> bool:
        """Recognize terminal cleanup, but never publish orphan output or retry.

        Only this instance's coordinator can call this; it is not an HTTP
        operation accepting cleanup claims from a client.
        """
        connection = self._connection
        row = connection.execute("SELECT * FROM pilot.reports WHERE state = 'uncertain' LIMIT 1").fetchone()
        if not row or _digest(row["capture"]) != row["capture_sha256"]:
            return False
        attempt = ReportAttempt(self._instance, row["report_id"], row["attempt_id"], row["boot_id"], row["capture"])
        # Local evidence is read outside a transaction; compare all durable
        # identities/revisions again under the guard before releasing capacity.
        if not execution.cleanup_verified(attempt):
            return False
        with connection.transaction():
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            reconciled = connection.execute(
                "UPDATE pilot.reports SET state = 'failed', state_revision = state_revision + 1 "
                "WHERE report_id = %s AND attempt_id = %s AND boot_id = %s "
                "AND state = 'uncertain' AND state_revision = %s AND capture_sha256 = %s RETURNING *",
                (attempt.report_id, attempt.attempt_id, attempt.boot_id, row["state_revision"], row["capture_sha256"]),
            ).fetchone()
            if not reconciled:
                return False
            _record(connection, reconciled)
            return True

    def complete(self, attempt: ReportAttempt, artifact: RenderedReport):
        if (
            attempt.instance_id != self._instance
            or attempt.boot_id != self._boot
            or sha256(artifact.content).hexdigest() != artifact.sha256
            or len(artifact.content) != artifact.size
            or not 1 <= artifact.size <= 1048576
            or not 1 <= artifact.pages <= 4
        ):
            raise ValueError("Invalid Report completion")
        connection = self._connection
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            row = connection.execute(
                "UPDATE pilot.reports SET state = 'completed', state_revision = state_revision + 1 "
                "WHERE report_id = %s AND attempt_id = %s AND boot_id = %s AND state = 'running' "
                "AND capture_sha256 = %s RETURNING *",
                (attempt.report_id, attempt.attempt_id, self._boot, _digest(attempt.capture)),
            ).fetchone()
            if not row:
                raise ReportConflict("stale_revision")
            connection.execute(
                "INSERT INTO pilot.report_artifacts VALUES (%s, %s, %s, %s, %s, %s)",
                (
                    attempt.report_id,
                    attempt.attempt_id,
                    artifact.content,
                    artifact.sha256,
                    artifact.size,
                    artifact.pages,
                ),
            )
            _record(connection, row)

    def fail(self, attempt: ReportAttempt, reason: str):
        # Only finite categories, never exception strings, paths or credentials.
        if (
            attempt.instance_id != self._instance
            or attempt.boot_id != self._boot
            or reason
            not in (
                "deadline_exceeded",
                "render_failed",
                "invalid_artifact",
                "cleanup_unverified",
            )
        ):
            raise ValueError("Invalid Report failure")
        connection = self._connection
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            connection.execute("SELECT singleton FROM pilot.report_guard WHERE singleton FOR UPDATE")
            state = "uncertain" if reason == "cleanup_unverified" else "failed"
            row = connection.execute(
                "UPDATE pilot.reports SET state = %s, state_revision = state_revision + 1, error = %s "
                "WHERE report_id = %s AND attempt_id = %s AND boot_id = %s AND state = 'running' RETURNING *",
                (state, reason, attempt.report_id, attempt.attempt_id, self._boot),
            ).fetchone()
            if not row:
                raise ReportConflict("stale_revision")
            _record(connection, row)

"""Authenticated pick routes. Paper instructions never authorize a stock movement."""

import json
from contextlib import ExitStack
from datetime import date
from hashlib import sha256
from threading import Lock
from uuid import UUID

from . import picking_repository as journal
from .admission import CONTRACT
from .api_contract import ContextChanged, parse_body
from .history_names import history_names
from .picking_domain import PickConflict, PickLedger, job_digest
from .picking_source import manual_jobs, stock_items
from .picking_values import (
    PickCommand,
    PickHeader,
    PickJob,
    PickJobsQuery,
    PickJobsResponse,
    PickReceipt,
    PickSheetQuery,
    PickSheetResponse,
)
from .source_check import read_source_check
from .source_publication import SourcePublications
from .store import Forbidden, ServiceStore, StoreConflict
from .systems import employee_systems, require_system

MAX_SHEET_BYTES = 12 * 1024 * 1024


def _dispatch(connection, actor):
    try:
        require_system(connection, actor, "dispatch")
    except Forbidden:
        return None
    # Dispatch owns releases. Never substitute printed packets, unapproved drafts or demo jobs.
    try:
        from .dispatch_links import released_jobs_for_system
    except ModuleNotFoundError as error:
        if error.name != __package__ + ".dispatch_links":
            raise
        return None
    return released_jobs_for_system(connection)


def _header(raw):
    # Dispatch also supplies routing, demand links and evolving labor progress.
    # None of them form part of this release's material identity or public wire data.
    return {key: raw[key] for key in PickHeader.model_fields}


def _released(connection, actor, keys):
    available = _dispatch(connection, actor)
    if available is None:
        raise PickConflict("pick_missing")
    jobs = []
    for raw in available:
        if raw["job_id"] in keys and raw["released_at"]:
            jobs.append(PickJob(**_header(raw), released_unit=raw.get("unit"), components=tuple(raw["components"])))
    if len(keys) != len(jobs) or set(keys) != {job.job_id for job in jobs}:
        raise PickConflict("pick_missing")
    return jobs


def _list_jobs(connection, actor, context, query):
    available = _dispatch(connection, actor)
    headers = []
    term = query.search.strip().casefold()
    for raw in available or ():
        if not raw["released_at"] or term and not any(term in raw[k].casefold() for k in ("job_id", "part_number")):
            continue
        headers.append(PickHeader.model_validate(_header(raw)))
    headers.sort(key=lambda row: (bool(row.completed_at), row.required_on or "9999-12-31", row.job_id))
    return PickJobsResponse(
        contract=CONTRACT,
        context=context,
        dispatch_available=available is not None,
        jobs=tuple(headers[:200]),
        total=len(headers),
    )


def _open_work_ids(connection, actor, released):
    """Mirror My Work detail access in the same read transaction as the sheet."""
    try:
        role = require_system(connection, actor, "dispatch")
    except Forbidden:
        return set()
    access = employee_systems(connection, actor, role)
    if "dispatch" not in access.enabled:
        return set()
    supervisor = "dispatch" in access.supervised
    # The system release list is intentionally broader than the employee's
    # assignments. Check only the selected jobs without returning the roster.
    rows = connection.execute(
        "SELECT job_id,%s=ANY(assigned_sids) AS assigned FROM companion_service.dispatch_current WHERE job_id=ANY(%s)",
        (actor.sid, released),
    )
    return {row["job_id"] for row in rows if supervisor or row["assigned"]}


def _work_links(connection, actor, plan):
    released = [job.job_id for job in plan.jobs if job.released_at]
    visible = _open_work_ids(connection, actor, released) if released else set()
    jobs = tuple(job.model_copy(update={"can_open_work": job.job_id in visible}) for job in plan.jobs)
    return plan.model_copy(update={"jobs": jobs})


def _employee_view(plan):
    """Keep supervisor estimates and charge notes off the ordinary worker's wire response."""
    jobs = tuple(
        job.model_copy(
            update={
                "wip_value": None,
                "output_value": None,
                "scrap_value": None,
            }
        )
        for job in plan.jobs
    )
    history = []
    for event in plan.history:
        movement = event.movement
        public = movement.model_copy(
            update={
                "value": None,
                "unit_cost": None,
                "reason": None if movement.charge_type else movement.reason,
                "uses": tuple(use.model_copy(update={"value": None}) for use in movement.uses),
            }
        )
        history.append(
            event.model_copy(
                update={
                    "movement": public,
                    "open_quantity": "0" if movement.charge_type else event.open_quantity,
                    "reversible": False,
                }
            )
        )
    return plan.model_copy(update={"jobs": jobs, "history": tuple(history)})


def _receipt(context, revision):
    return PickReceipt(contract=CONTRACT, context=context, revision=revision)


def _sheet_response(*, plan, can_supervise, names=None, **metadata):
    visible = plan if can_supervise else _employee_view(plan)
    if names:
        entries = tuple(
            event.model_copy(update={"actor_name": names[event.actor]}) if event.actor in names else event
            for event in visible.history
        )
        visible = visible.model_copy(update={"history": entries})
    result = PickSheetResponse(**metadata, can_supervise=can_supervise, plan=visible)
    # Match bounded_http's escaped ASCII wire bytes, including non-ASCII
    # lot labels, without allocating another complete serialized sheet.
    remaining = MAX_SHEET_BYTES
    for chunk in json.JSONEncoder(separators=(",", ":"), allow_nan=False).iterencode(result.model_dump(mode="json")):
        remaining -= len(chunk)
        if remaining < 0:
            # Display labels can grow after a posting. Leave room for every journal entry first.
            if names:
                return _sheet_response(plan=plan, can_supervise=can_supervise, **metadata)
            raise PickConflict("pick_limit")
    return result


class ServicePicking:
    def __init__(self, database, *, source_instance, generations, source_check_file):
        self.store = ServiceStore(database, source_instance=source_instance)
        self.sources = SourcePublications(database, generations=generations, source_instance=source_instance)
        self.source_check_file = source_check_file
        self._lock = Lock()
        self._resources = ExitStack()
        self._reader = None
        self._generation = None

    def close(self):
        with self._lock:
            self._resources.close()
            self._reader = self._generation = None

    def _source(self, generation):
        if generation is None:
            raise StoreConflict("Inventory has no published source")
        if self._generation != generation:
            retained = self.sources.retained(generation)
            with ExitStack() as lease:
                reader, _ = lease.enter_context(retained.generation.open_reader())
                self._resources.close()
                self._resources = lease.pop_all()
                self._reader = reader
                self._generation = generation
        return self._reader

    def execute(self, actor, context, request):
        body = parse_body(
            request.body,
            {
                "/picking/jobs": PickJobsQuery,
                "/picking/sheet": PickSheetQuery,
                "/picking/command": PickCommand,
            }[request.path],
        )
        if context != body.expected_context:
            raise ContextChanged
        try:
            if isinstance(body, PickJobsQuery):
                with self.store.transaction() as connection:
                    self.store.state(connection)
                    require_system(connection, actor, "picking")
                    result = _list_jobs(connection, actor, context, body)
            else:
                with self._lock:
                    result = self._execute(actor, context, body, request.command_id)
        except PickConflict as conflict:
            return 409, {"error": str(conflict)}
        return 200, result.model_dump(mode="json")

    def _execute(self, actor, context, body, command_id):
        write = isinstance(body, PickCommand)
        supervisor = write and (
            body.move.action in {"scrap", "charge", "final", "reverse"} or bool(body.move.unit_cost)
        )
        key = UUID(command_id) if write else None
        digest = sha256(body.model_dump_json().encode()).hexdigest() if write else None
        # Open and verify the sealed source outside the service-wide mutation lock.
        with self.store.transaction() as connection:
            generation = self.store.state(connection)["active_generation"]
            require_system(connection, actor, "picking", supervise=supervisor)
            if write:
                require_system(connection, actor, "dispatch")
                if previous := journal.replay(connection, actor, key, digest):
                    return _receipt(context, previous)
        reader = self._source(generation)
        with self.store.transaction(write=write) as connection:
            state = self.store.state(connection, lock=write)
            require_system(connection, actor, "picking", supervise=supervisor)
            if write:
                require_system(connection, actor, "dispatch")
                if previous := journal.replay(connection, actor, key, digest):
                    return _receipt(context, previous)
            revision = journal.current_revision(connection)
            window = None if write else body.journal
            if (
                generation != state["active_generation"]
                or (window and window.revision != revision)
                or (write and (body.expected_generation != generation or body.expected_revision != revision))
            ):
                raise PickConflict("stale_pick")
            check = read_source_check(
                self.source_check_file,
                state["instance_id"],
                state["source_instance_id"],
                generation,
                str(state["cursor"]),
            )
            verified = check.outcome in {"published", "unchanged"} and not check.overdue
            if write and not verified:
                raise PickConflict("pick_unverified")
            paper = not write and bool(body.work_orders)
            business_date = date.today()
            if paper:
                jobs = manual_jobs(reader, body.work_orders, business_date)
            else:
                jobs = _released(connection, actor, (body.job_id,) if write else body.job_ids)
            if sum(len(job.components) for job in jobs) > 2000:
                raise PickConflict("pick_limit")
            ledger = journal.read_ledger(connection, jobs, stock_items(reader, jobs), paper=paper)
            metadata = dict(
                contract=CONTRACT,
                context=context,
                generation_id=generation,
                source_check=check,
                business_date=business_date.isoformat(),
                can_record=verified and not paper,
            )
            if write:
                if job_digest(jobs[0]) != body.job_digest:
                    raise PickConflict("stale_pick")
                journal.check_scan(connection, body.move.scan_id)
                movement = ledger.propose(body.job_id, body.move)
                next_revision = str(int(revision) + 1)
                saved = journal.append(connection, actor, key, digest, generation, next_revision, movement)
                # Validate both projections while the append is still reversible by rollback.
                # Reuse the locked stock snapshot and the actual stored timestamp. Nothing
                # is committed, including the command key, if the new sheet would not fit.
                plan = PickLedger(jobs, ledger.items, [*ledger.history, saved]).sheet()
                for privileged in (True, False):
                    _sheet_response(plan=plan, revision=next_revision, can_supervise=privileged, **metadata)
                return _receipt(context, next_revision)
            try:
                require_system(connection, actor, "picking", supervise=True)
                can_supervise = True
            except Forbidden:
                if window and window.view == "reversible":
                    raise
                can_supervise = False
            page = window.model_dump(exclude={"revision"}) if window else {}
            plan = _work_links(connection, actor, ledger.sheet(**page))
            return _sheet_response(
                plan=plan,
                names=history_names(connection, (event.actor for event in plan.history)),
                revision=revision,
                can_supervise=can_supervise,
                **metadata,
            )

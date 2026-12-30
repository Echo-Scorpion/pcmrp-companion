"""Authenticated scenario decisions. No writes to the planner, a source, a PO or a job."""

import json

from pcmrp.production_planning import planning_as_of_date

from . import schedule_repository as repository
from .api_contract import ContextChanged, parse_body
from .schedule_api import (
    SCHEDULE_ROUTES,
    ScheduleCommand,
    ScheduleConflict,
    ScheduleList,
    ScheduleListResult,
    ScheduleOpen,
    SchedulePreview,
    SchedulePreviewResult,
    ScheduleRecord,
    ScheduleRun,
    ScheduleSourcePage,
    ScheduleSources,
)
from .schedule_links import read_inputs
from .schedule_values import ScheduleProjection, ScheduleRequest
from .source_check import read_source_check
from .store import Forbidden
from .systems import require_system
from .users import authorize_permission
from .view_protocol import MAX_REQUEST

_MODELS = {path: body for path, _, body, _ in SCHEDULE_ROUTES}


def _check(file, state):
    return read_source_check(
        file, state["instance_id"], state["source_instance_id"], state["active_generation"], str(state["cursor"])
    )


def _selection(state):
    return state["active_generation"], str(state["policy_revision"])


def _access_for(run):
    required = set()
    if any(s.kind == "sales" for s in run.projection.sources):
        required.add("sales")
    if any(s.kind == "job" for s in run.projection.sources):
        required.add("dispatch")
    # Suggestions are saved evidence even when the planner retained policy.
    required.update("approved-" + lead.kind for row in run.projection.lines for lead in row.approved)
    if run.draft.deliveries or any(rule.supplier_id for rule in run.draft.rules):
        required.add("purchasing")
    return required


def _size(request):
    # Account for escaped strings and the host's private transport wrapper.
    return len(json.dumps(request.model_dump(mode="json"), separators=(",", ":"))) + 256


def _request(connection, actor, draft, find=None, *, exclude=None, supervise=False):
    if draft:
        if any(key.startswith("sales:") for key in draft.demand_ids):
            require_system(connection, actor, "sales")
        if any(key.startswith("job:") for key in draft.demand_ids):
            require_system(connection, actor, "dispatch")
        approved = any(rule.use_approved for rule in draft.rules)
        if approved:
            require_system(connection, actor, "lead-times")
        if approved or draft.deliveries or any(rule.supplier_id for rule in draft.rules):
            authorize_permission(connection, actor, "purchasing")
    inputs = read_inputs(connection, actor, supervise=supervise)
    if draft:
        # A native run does not take a dependency on the pilot order book.
        sales = any(k.startswith("sales:") for k in draft.demand_ids)
        jobs = tuple(j for j in inputs.jobs if "job:" + j.job_id in draft.demand_ids)
        relevant = (
            inputs.sales
            if sales
            else tuple(s for s in inputs.sales if any(s.part_number == j.part_number for j in jobs))
        )
        inputs = inputs.model_copy(update={"jobs": jobs, "sales": relevant})
        reserved, differing = repository.reserve_load(connection, draft, exclude=exclude)
        query = ScheduleRequest(draft=draft, links=inputs, reserved=reserved)
    else:
        inputs = inputs.model_copy(update={"leads": ()})
        query = ScheduleRequest(find=find, links=inputs)
        differing = False

    if _size(query) > MAX_REQUEST:
        # Keep the sealed scope available when an optional provider cannot fit.
        for group in ("jobs", "leads", "sales"):
            rows = getattr(query.links, group)
            if not rows or (draft and (group != "leads" or any(r.use_approved for r in draft.rules))):
                continue
            limited = query.links.model_copy(update={group: (), group + "_state": "too_large"})
            query = query.model_copy(update={"links": limited})
            if _size(query) <= MAX_REQUEST:
                break
        else:
            raise ScheduleConflict("schedule_limit")
    return query, differing


def _fingerprint(query, projection, differing):
    """Pin only relevant optional facts. A new receipt-check timestamp alone is not a change."""
    links = query.links.model_dump(mode="json")
    numbers = {row.part_number for row in projection.lines}
    return repository.digest(
        {
            "algorithm": 2,
            "sales": links["sales"],
            "jobs": links["jobs"],
            "leads": [row for row in links["leads"] if row["part_number"] in numbers],
            "reserved": query.reserved,
            "calendar_conflict": differing,
        }
    )


def prepare_run(generation_id, policy_revision, check, request, projection, differing):
    draft = request.draft
    restrictions = set()
    if len(projection.sources) != 1 or projection.sources[0].kind not in {"sales", "job"}:
        restrictions.add("captured_only")
    if draft.deliveries or draft.required_on or any(rule.minimum is not None for rule in draft.rules):
        restrictions.add("simulated_commitment")
    if differing:
        restrictions.add("center_capacity_changed")
    if not any(row.timing.booked for row in projection.lines):
        restrictions.add("no_work")
    if any(
        row.timing.finite_finish is None or row.timing.days_late for row in projection.lines if row.parent_id is None
    ):
        restrictions.add("finish_unconfirmed")
    if projection.blockers:
        restrictions.add("unresolved_inputs")
    pinned = _fingerprint(request, projection, differing)
    preview_id = repository.digest(
        [generation_id, policy_revision, pinned, draft.model_dump(mode="json"), projection.model_dump(mode="json")]
    )
    return ScheduleRun(
        generation_id=generation_id,
        policy_revision=policy_revision,
        check=check,
        inputs=request.links.status(),
        draft=draft,
        projection=projection,
        inputs_id=pinned,
        preview_id=preview_id,
        firm_restrictions=tuple(sorted(restrictions)),
    )


def validate_decision(change, run):
    if change.action == "save":
        if change.preview_id != run.preview_id:
            raise ScheduleConflict("schedule_inputs_changed")
        return
    if run.check.overdue or run.check.outcome not in {"published", "unchanged"}:
        raise ScheduleConflict("schedule_unverified")
    if run.projection.blockers:
        raise ScheduleConflict("schedule_blocked")
    if change.action == "firm" and run.firm_restrictions:
        raise ScheduleConflict("schedule_not_linked")


def _open(connection, actor, context, query, state, check_file):
    row = repository.selected(connection, actor, query.scenario_id, query.revision)
    entry, run = repository.read_record(row)
    current = _check(check_file, state)
    stale = (
        _selection(state) != (run.generation_id, run.policy_revision)
        or run.projection.business_date != planning_as_of_date()
    )
    if not stale:
        try:
            request, different = _request(connection, actor, run.draft, exclude=query.scenario_id)
            stale = _fingerprint(request, run.projection, different) != run.inputs_id
        except ScheduleConflict:
            stale = True
    history, more = repository.history(connection, query.scenario_id, query.history_offset)
    displayed = repository.display_entries(connection, (entry, *history))
    # A saved snapshot describes its author's authority at the time of the
    # preview. It never delegates purchasing to a new reader.
    if run.inputs.purchasing:
        try:
            authorize_permission(connection, actor, "purchasing")
        except Forbidden:
            run = run.model_copy(update={"inputs": run.inputs.model_copy(update={"purchasing": False})})
    return ScheduleRecord(
        contract="companion-v1",
        context=context,
        run=run,
        entry=displayed[0],
        latest_revision=str(row["latest_revision"]),
        current_check=current,
        stale=stale,
        history=displayed[1:],
        more=more,
    )


def _authorize(store, connection, actor, context, change, command_id, *, lock):
    state = store.state(connection, lock=lock)
    role = require_system(connection, actor, "planning", supervise=bool(change and change.action != "save"))
    previous = repository.replay(connection, actor, context, command_id, change) if change else None
    return state, role, previous


def _execute(store, inventory, check_file, actor, context, request, body):
    if body.expected_context != context:
        raise ContextChanged
    change = body if isinstance(body, ScheduleCommand) else None
    withdraw = bool(change and change.action == "withdraw")
    # Recalculate outside the write lock. Never ask a database lease to wait for the shared worker.
    with store.transaction(write=withdraw) as connection:
        state, role, previous = _authorize(store, connection, actor, context, change, request.command_id, lock=withdraw)
        if previous:
            return previous
        if isinstance(body, ScheduleList):
            entries, restricted, more = repository.current_plans(connection, actor, role, body.offset)
            return ScheduleListResult(
                contract="companion-v1", context=context, entries=entries, restricted=restricted, more=more
            )
        if isinstance(body, ScheduleOpen):
            return _open(connection, actor, context, body, state, check_file)
        if isinstance(body, SchedulePreview) and _selection(state) != (body.generation_id, body.policy_revision):
            raise ScheduleConflict("schedule_inputs_changed")
        original = None
        if change:
            if withdraw:
                return repository.withdraw(connection, actor, context, request.command_id, change)
            row = repository.target(connection, actor, change)
            if change.action != "save":
                _, original = repository.read_record(row)
                if _selection(state) != (original.generation_id, original.policy_revision):
                    raise ScheduleConflict("schedule_inputs_changed")
        browse = isinstance(body, ScheduleSources)
        draft = None if browse else original.draft if original else body.draft
        query, different = _request(connection, actor, draft, body.find if browse else None, supervise=bool(original))
        if not state["active_generation"]:
            raise ScheduleConflict("schedule_unverified")

    page = inventory.schedule(actor, query)
    identity = (page["generation_id"], page["policy_revision"])
    if identity != _selection(state):
        raise ScheduleConflict("schedule_inputs_changed")
    value = page["result"]
    if "error" in value:
        if original:
            raise ScheduleConflict("schedule_inputs_changed")
        raise ScheduleConflict(value["error"], value.get("message"))
    projection = ScheduleProjection.model_validate_json(json.dumps(value))
    with store.transaction(write=bool(change)) as connection:
        latest, _, previous = _authorize(
            store, connection, actor, context, change, request.command_id, lock=bool(change)
        )
        if previous:
            return previous
        if (
            identity != _selection(latest)
            or projection.business_date != planning_as_of_date()
            or page["freshness"]["offline"]
        ):
            raise ScheduleConflict("schedule_inputs_changed")
        current, capacity_changed = _request(
            connection, actor, draft, body.find if browse else None, supervise=bool(original)
        )
        if current != query or capacity_changed != different:
            raise ScheduleConflict("schedule_inputs_changed")
        check = _check(check_file, latest)
        if browse:
            return ScheduleSourcePage(
                contract="companion-v1",
                context=context,
                generation_id=identity[0],
                policy_revision=identity[1],
                check=check,
                inputs=query.links.status(),
                projection=projection,
            )
        run = prepare_run(*identity, check, query, projection, different)
        if not change:
            return SchedulePreviewResult(contract="companion-v1", context=context, run=run)
        row = repository.target(connection, actor, change)
        if original and run.preview_id != original.preview_id:
            raise ScheduleConflict("schedule_inputs_changed")
        validate_decision(change, run)
        return repository.record(connection, actor, context, request.command_id, change, row, run, _access_for(run))


def execute_schedule(store, inventory, check_file, actor, context, request):
    body = parse_body(request.body, _MODELS[request.path])
    try:
        value = _execute(store, inventory, check_file, actor, context, request, body)
        return 200, value.model_dump(mode="json")
    except ScheduleConflict as conflict:
        return 409, conflict.problem.model_dump(mode="json")

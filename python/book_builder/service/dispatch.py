"""Authenticated My Work routes over the existing service sign-in and retained source lease."""

from uuid import UUID

from book_builder.bridge_assertions import Rejected

from . import dispatch_repository as journal
from .api_contract import ContextChanged, DocumentNotFound, parse_body
from .dispatch_read import detail, queue
from .dispatch_source import capture_source, link_packet, source_options
from .dispatch_values import (
    DISPATCH_ROUTES,
    DispatchChange,
    DispatchConflict,
    DispatchJobQuery,
    DispatchQueueQuery,
    DispatchReceiptQuery,
    DispatchRelease,
    DispatchSelection,
    DispatchSources,
    DispatchSourcesQuery,
    fingerprint,
)
from .systems import employee_systems, require_system

_MODELS = {path: model for path, _, model, _ in DISPATCH_ROUTES}
_SUPERVISOR = {"assign", "approve", "replace", "accept", "reject"}


def _options(reader, query):
    search = query.query.strip().casefold()
    total, items = 0, []
    for row in source_options(reader, query.origin):
        if search and not any(
            search in (value or "").casefold()
            for value in (row.part_number, row.sales_order, row.serial, row.description)
        ):
            continue
        if query.offset <= total < query.offset + 50:
            items.append(row)
        total += 1
    return total, tuple(items)


def _source_request(editor, reports, actor, context, command, identity):
    selection = command.selection if identity else command
    with editor.store.transaction() as db:
        state = editor.store.state(db)
        require_system(db, actor, "dispatch", supervise=True)
        if identity:
            previous = journal.receipt(db, context, identity.command_id, True, identity.digest)
            if previous:
                return previous
        generation = state["active_generation"]
        revision = str(state["policy_revision"])
        if (
            not generation
            or isinstance(selection, DispatchSelection)
            and (selection.generation_id != generation or selection.policy_revision != revision)
        ):
            raise DispatchConflict("dispatch_source")
        captured = db.execute(
            "SELECT captured_at FROM companion_service.source_generations WHERE generation_id=%s", (generation,)
        ).fetchone()["captured_at"]
    # Match Engineering's reader ownership. No document or source I/O under the service state lock.
    with editor._lock:
        reader = editor._load_reader(generation)
        if isinstance(selection, DispatchSourcesQuery):
            total, items = _options(reader, selection)
        else:
            source = capture_source(reader, selection, captured)
    if isinstance(selection, DispatchSelection):
        source = link_packet(reports, actor, selection.packet_id, source)
    with editor.store.transaction(write=bool(identity)) as db:
        state = editor.store.state(db, lock=bool(identity))
        require_system(db, actor, "dispatch", supervise=True)
        if identity:
            previous = journal.receipt(db, context, identity.command_id, True, identity.digest)
            if previous:
                return previous
        if state["active_generation"] != generation or str(state["policy_revision"]) != revision:
            raise DispatchConflict("dispatch_source")
        if isinstance(selection, DispatchSourcesQuery):
            return DispatchSources(
                context=context,
                generation_id=generation,
                policy_revision=revision,
                captured_at=captured,
                employees=journal.employees(db),
                items=items,
                total=total,
            )
        if identity:
            return journal.release(db, context, identity, command, source)
        return journal.preview(db, context, source)


def _work_request(store, actor, context, command, identity):
    team = isinstance(command, DispatchQueueQuery) and (command.scope == "team" or command.packet_id is not None)
    managing = isinstance(command, DispatchChange) and command.action.kind in _SUPERVISOR
    with store.transaction(write=bool(identity)) as db:
        store.state(db, lock=bool(identity))
        role = require_system(db, actor, "dispatch", supervise=team or managing)
        supervisor = team or managing or "dispatch" in employee_systems(db, actor, role).supervised
        if isinstance(command, DispatchQueueQuery):
            return queue(db, context, command, supervisor)
        if isinstance(command, DispatchJobQuery):
            return detail(db, context, command, supervisor)
        if isinstance(command, DispatchReceiptQuery):
            receipt = journal.receipt(db, context, command.command_id, supervisor)
            if not receipt:
                raise DocumentNotFound
            return receipt
        previous = journal.receipt(db, context, identity.command_id, supervisor, identity.digest)
        return previous or journal.change(db, context, identity, command, supervisor)


def execute_dispatch(editor, reports, actor, context, request):
    command = parse_body(request.body, _MODELS[request.path])
    identity = None
    if isinstance(command, (DispatchRelease, DispatchChange)):
        if command.expected_context != context:
            raise ContextChanged
        key = UUID(request.command_id)
        if not key.int:
            raise Rejected("request_command")
        payload = command.model_dump(mode="json")
        # Preserve replay of releases made before shipment confirmations existed.
        if isinstance(command, DispatchRelease) and not command.confirmed_shipments:
            del payload["confirmed_shipments"]
        identity = journal.WriteIdentity(actor, key, fingerprint([request.path, payload]))
    try:
        if isinstance(command, (DispatchSourcesQuery, DispatchSelection, DispatchRelease)):
            reply = _source_request(editor, reports, actor, context, command, identity)
        else:
            reply = _work_request(editor.store, actor, context, command, identity)
        return 200, reply.model_dump(mode="json")
    except DispatchConflict as conflict:
        return 409, {"error": conflict.code}
    except DocumentNotFound:
        return 404, {"error": "not_found"}

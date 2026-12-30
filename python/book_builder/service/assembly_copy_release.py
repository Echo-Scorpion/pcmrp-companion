"""One reviewed family, one immutable practice intent, one verified outcome."""

import subprocess
from uuid import UUID, uuid5

from psycopg.types.json import Jsonb

from .assembly_copy_native import matches_copy, native_plan
from .assembly_copy_workspace import _record, _reserve, load_copy, validate_plan
from .bom_design import with_design_parts
from .bom_direct_release import locked_native_session
from .bom_direct_transport import PracticeWriter
from .bom_editor import _digest
from .bom_workspace import receipt, reject
from .part_ecn import actor_time, publish_category
from .store import Forbidden
from .users import authorize_permission

_NATIVE_ERRORS = (OSError, ValueError, TypeError, subprocess.SubprocessError)
_CHECKABLE = ("not_confirmed", "readback_mismatch")


def practice_target(writer):
    if not isinstance(writer, PracticeWriter):
        return None
    try:
        return writer.copy_target()
    except _NATIVE_ERRORS:
        return None


def _permissions(db, actor, branches):
    authorize_permission(db, actor, "release_boms")
    if any(branch["part_type"] for branch in branches):
        authorize_permission(db, actor, "assign_part_types")


def display_target(db, actor, result, target):
    proposal = result["proposal"]
    delivery = proposal.get("delivery")
    if proposal["status"] not in ("submitted", "approved") or (delivery and delivery["target_id"] != target):
        return
    try:
        _permissions(db, actor, proposal["branches"])
    except Forbidden:
        return
    result["practice_target"] = target


def _approved(db, actor, q):
    record = load_copy(db, q.proposal_id)
    summary = record["summary"]
    _permissions(db, actor, record["plan"]["branches"])
    if (
        summary["status"] != "approved"
        or summary["revision"] != q.expected_revision
        or summary["submission_id"] != q.submission_id
        or summary["content_hash"] != q.content_hash
    ):
        reject()
    return record


def _receipt(q, record):
    delivery = record["summary"]["delivery"]
    return receipt(
        q.action,
        delivery["status"],
        record["numbers"],
        revision=q.expected_revision,
        operation_id=delivery["operation_id"],
        proposal_id=q.proposal_id,
    )


def _record_delivery(db, actor, q, record, delivery):
    name, now = actor_time(db, actor)
    record["summary"]["delivery"] = delivery | {"recorded_by": name, "recorded_at": now}
    record["sequence"] += 1
    _record(db, actor, q.action, {k: v for k, v in record.items() if k != "plan"})
    return _receipt(q, record)


def _sealed_payload(db, operation):
    row = db.execute(
        """SELECT details->'native_payload' AS payload FROM companion_service.bom_workspace_events
           WHERE action='copy_release' AND details ? 'native_payload'
             AND details->'summary'->'delivery'->>'operation_id' = %s""",
        (str(operation),),
    ).fetchone()
    if not row:
        reject()
    return row["payload"]


def _new_payload(db, actor, editor, state, record, operation, target):
    generation = state["active_generation"]
    reader = editor._load_reader(generation) if generation else None
    if reader is None:
        reject()
    reader.select_policy(editor.policy._read_values(db, state["policy_revision"]))
    reader = with_design_parts(reader, db)
    summary = record["summary"]
    validate_plan(db, reader, actor, summary, record["plan"])
    _reserve(db, reader, record["numbers"], summary["proposal_id"])
    return native_plan(reader, record, operation, target)


def _accept(db, editor, actor, q, record, operation, state):
    delivery = record["summary"].get("delivery")
    previous = None
    if delivery:
        if (
            delivery["operation_id"] != str(operation)
            or delivery["target_id"] != q.target_id
            or delivery["attempt"] != q.expected_attempt
        ):
            reject()
        previous = _sealed_payload(db, operation)
    elif q.expected_attempt:
        reject()
    record.pop("native_payload", None)
    if q.action == "verify_copy":
        if not delivery or delivery["status"] not in _CHECKABLE:
            reject()
        # Read the approved intent even after a new source capture or a missing reply.
        return previous, _receipt(q, record)
    if delivery and delivery["status"] != "rolled_back":
        reject()
    payload = _new_payload(db, actor, editor, state, record, operation, q.target_id)
    if previous is None:
        record["native_payload"] = payload
        record["assigned_types"] = {
            b["new_part_number"]: b["part_type"] for b in record["plan"]["branches"] if b["part_type"]
        }
    elif _digest(previous) != _digest(payload):
        reject()
    pending = dict(
        operation_id=str(operation), target_id=q.target_id, attempt=q.expected_attempt + 1, status="not_confirmed"
    )
    return payload, _record_delivery(db, actor, q, record, pending)


def _operate(writer, action, operation, root, payload):
    try:
        if action == "release_copy":
            reply = writer.run_copy("create_design_set", operation, root, payload)
            if reply.get("status") in ("rejected", "conflict"):
                return "conflict"
            if reply.get("status") not in ("applied", "already_applied"):
                return "not_confirmed"
        # Start a second provider process even for a clean native result. Never
        # turn a check into an automatic retry, including after an interrupted send.
        check = writer.run_copy("recover_design_set", operation, root, payload)
        if check.get("status") == "already_applied":
            return "verified" if matches_copy(payload, check.get("observed")) else "readback_mismatch"
        if check.get("status") == "observed" and check.get("code") in ("not_started", "rolled_back"):
            return "rolled_back" if action == "verify_copy" else "readback_mismatch"
        if (
            action == "verify_copy"
            and check.get("status") == "conflict"
            and check.get("code") == "native_state_changed"
        ):
            # This exact recovery result requires an occupied target with no
            # journal intent. A started write returns recovery_required instead.
            return "conflict"
        if check.get("status") in ("conflict", "recovery_required"):
            return "readback_mismatch"
    except _NATIVE_ERRORS:
        pass
    return "not_confirmed"


def _publish_types(db, editor, actor, record, operation):
    for branch in record["plan"]["branches"]:
        if branch["part_type"]:
            number = branch["new_part_number"]
            state = editor.store.state(db, lock=True)
            publish_category(db, state, actor, uuid5(operation, number), number, None, branch)


def _replay(db, actor, key, digest, record, q):
    row = db.execute(
        "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, key),
    ).fetchone()
    if not row:
        return None
    if row["input_sha256"] != digest:
        reject(409, "changed_command")
    return _receipt(q, record)


def release_copy(editor, actor, context, q, key, digest):
    with editor.store.transaction() as db:
        record = _approved(db, actor, q)
        if replay := _replay(db, actor, key, digest, record, q):
            return replay
        root = record["summary"]["root_part_number"]

    writer = editor.release_writer
    if practice_target(writer) != q.target_id:
        reject(409, "bom_release_unavailable")
    operation = uuid5(UUID(context.instance_id), f"copy:{q.target_id}:{q.proposal_id}:{q.submission_id}")
    with locked_native_session(editor.store.database, root) as db:
        if db is None:
            reject()
        with editor._lock, db.transaction():
            db.execute("SET LOCAL synchronous_commit=on")
            state = editor.store.state(db, lock=True)
            record = _approved(db, actor, q)
            if replay := _replay(db, actor, key, digest, record, q):
                return replay
            payload, result = _accept(db, editor, actor, q, record, operation, state)
            db.execute(
                "INSERT INTO companion_service.bom_workspace_commands(actor_sid,command_id,input_sha256,receipt) "
                "VALUES(%s,%s,%s,%s)",
                (actor.sid, key, digest, Jsonb(result)),
            )

        outcome = _operate(writer, q.action, operation, root, payload)
        with db.transaction():
            db.execute("SET LOCAL synchronous_commit=on")
            editor.store.state(db, lock=True)
            record = _approved(db, actor, q)
            record.pop("native_payload", None)
            delivery = record["summary"]["delivery"]
            if delivery["operation_id"] != str(operation) or delivery["status"] not in _CHECKABLE:
                reject()
            # Retire this group's reservations inside the same state-locked
            # transaction as publication. A failed publication rolls both back.
            result = _record_delivery(db, actor, q, record, delivery | {"status": outcome})
            if outcome == "verified":
                _publish_types(db, editor, actor, record, operation)
            return result

"""Release one approved item-master ECN through the selected company writer."""

import subprocess
from uuid import UUID, uuid5

from psycopg.types.json import Jsonb

from .bom_direct_release import has_unresolved, locked_native_session, parent_lock
from .bom_production_transport import ReleaseUnavailable
from .bom_workspace import reject
from .part_ecn import (
    actor_time,
    category_change,
    check_category,
    check_part_base,
    latest_part_ecn,
    master_session,
    official_fields,
    part_receipt,
    publish_category,
    record,
    resolve_master_spelling,
)
from .users import authorize_permission


def _operate(session, operation, number, before, desired, recover):
    fields = dict(expected=before, desired=desired)
    if recover:
        result = session.run("recover_master", operation, number, **fields)
        if result.get("status") == "observed" and result.get("code") in ("not_started", "rolled_back"):
            if result.get("observed") != (before if before is not None else {"missing": True}):
                return "conflict"
            recover = False
            result = session.run("apply_master", operation, number, **fields)
    else:
        result = session.run("apply_master", operation, number, **fields)
    status = result.get("status")
    if status in ("applied", "already_applied"):
        observed = session.run("inspect_master", operation, number)
        if observed.get("status") != "observed":
            return "not_confirmed"
        return "verified" if observed.get("observed") == desired else "readback_mismatch"
    if recover or result.get("code") == "changed_operation":
        return "not_confirmed"
    if status == "conflict":
        return "conflict"
    if status in ("busy", "rejected"):
        return "retryable"
    return "not_confirmed"


def release_part(editor, actor, context, q, key, digest):
    number = q.part_number
    writer = editor.release_writer
    with editor.store.transaction() as db:
        authorize_permission(db, actor, "release_boms")
        seen = latest_part_ecn(db, number, q.proposal_id)
        if not seen or seen["proposal_id"] != q.proposal_id or seen["revision"] != q.expected_revision:
            reject()
        if seen["status"] not in ("approved", "verified"):
            reject(409, "invalid_bom_transition")
        if category_change(seen["before"], seen["proposed"]):
            authorize_permission(db, actor, "assign_part_types")
        generation = editor.store.state(db)["active_generation"]
    # Native enrollment probes can take several seconds on a busy workstation.
    # Never occupy the shared state row or keep a PostgreSQL transaction idle while probing.
    session = None
    observed = None
    if seen["status"] == "approved":
        try:
            session = master_session(writer, number, seen)
        except ReleaseUnavailable:
            reject(409, "bom_release_unavailable")
        if seen["before"] and not seen["operation_id"]:
            with editor._lock:
                legacy = number in editor._load_reader(generation).normalized_master_units
            if legacy:
                operation = uuid5(UUID(context.instance_id), f"{session.target_id}:master:{q.proposal_id}")
                try:
                    inspection = session.run("inspect_master", operation, number)
                except (OSError, ValueError, TimeoutError, RuntimeError, subprocess.SubprocessError):
                    reject(409, "bom_release_unavailable")
                if inspection.get("status") != "observed":
                    reject(409, "bom_release_unavailable")
                observed = inspection.get("observed")
    with editor._lock, editor.store.transaction(write=True) as db:
        authorize_permission(db, actor, "release_boms")
        state = editor.store.state(db, lock=True)
        prior = db.execute(
            "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, key),
        ).fetchone()
        if prior and prior["input_sha256"] != digest:
            reject(409, "changed_command")
        proposal = latest_part_ecn(db, number, q.proposal_id)
        if not proposal or proposal["proposal_id"] != q.proposal_id or proposal["revision"] != q.expected_revision:
            reject()
        if proposal["status"] == "verified":
            receipt = part_receipt(q.action, proposal)
            if not prior:
                remember_command(db, actor, key, digest, receipt)
            return receipt
        if proposal["status"] != "approved" or latest_part_ecn(db, number)["proposal_id"] != q.proposal_id:
            reject(409, "invalid_bom_transition")
        if session is None:
            reject(409, "invalid_bom_transition")
        operation = uuid5(UUID(context.instance_id), f"{session.target_id}:master:{q.proposal_id}")
        recover = bool(proposal["operation_id"])
        if recover and proposal["operation_id"] != str(operation):
            reject(409, "bom_release_unavailable")
        if not parent_lock(db, number) or has_unresolved(db, number, include_part=False):
            reject(409, "bom_capture_pending")
        reader = editor._load_reader(state["active_generation"])
        reader.select_policy(editor.policy._read_values(db, state["policy_revision"]))
        check_category(db, reader, actor, proposal["before"], proposal["proposed"])
        before, desired = official_fields(proposal["before"]), official_fields(proposal["proposed"])
        if not recover:
            check_part_base(reader, proposal)
            from .part_review import require_resolved

            require_resolved(db, reader, proposal)
            if before and number in reader.normalized_master_units:
                exact = resolve_master_spelling(before, observed)
                if exact is None:
                    reject()
                if desired["unit"] == before["unit"]:
                    desired = desired | {"unit": exact["unit"]}
                before = exact
        else:
            intent = db.execute(
                "SELECT details->'native_intent' AS intent FROM companion_service.bom_workspace_events "
                "WHERE action='part_ecn_queue' AND parent_part_number=%s AND details->'ecn'->>'operation_id'=%s "
                "AND details ? 'native_intent' ORDER BY saved_at LIMIT 1",
                (number, str(operation)),
            ).fetchone()
            if intent:
                before, desired = intent["intent"]["before"], intent["intent"]["desired"]
        if not recover or proposal["release_outcome"] in ("conflict", "retryable"):
            proposal = proposal | dict(operation_id=str(operation), release_outcome="queued")
            record(db, actor, "part_ecn_queue", proposal, native_intent={"before": before, "desired": desired})
        if not prior:
            remember_command(db, actor, key, digest, part_receipt(q.action, proposal))

    with locked_native_session(editor.store.database, number) as db:
        if db is None:
            return part_receipt(q.action, proposal | dict(release_outcome="not_confirmed"))
        with db.transaction():
            authorize_permission(db, actor, "release_boms")
            if category_change(proposal["before"], proposal["proposed"]):
                authorize_permission(db, actor, "assign_part_types")
            current = latest_part_ecn(db, number, q.proposal_id)
            if current["status"] == "verified":
                return part_receipt(q.action, current)
            if current["status"] != "approved" or current["operation_id"] != str(operation):
                reject(409, "invalid_bom_transition")
        try:
            outcome = _operate(session, operation, number, before, desired, recover)
        except (OSError, ValueError, TimeoutError, RuntimeError, subprocess.SubprocessError):
            outcome = "not_confirmed"
        with db.transaction():
            db.execute("SET LOCAL synchronous_commit=on")
            updated = proposal | dict(release_outcome=outcome)
            if outcome == "verified":
                state = editor.store.state(db, lock=True)
                publish_category(db, state, actor, operation, number, proposal["before"], proposal["proposed"])
                _, at = actor_time(db, actor)
                updated |= dict(status="verified", verified_at=at)
            record(db, actor, "part_ecn_verify" if outcome == "verified" else "part_ecn_result", updated)
        with db.transaction():
            authorize_permission(db, actor, "release_boms")
        return part_receipt(q.action, updated)


def remember_command(db, actor, key, digest, receipt):
    db.execute(
        "INSERT INTO companion_service.bom_workspace_commands(actor_sid,command_id,input_sha256,receipt) "
        "VALUES(%s,%s,%s,%s)",
        (actor.sid, key, digest, Jsonb(receipt)),
    )

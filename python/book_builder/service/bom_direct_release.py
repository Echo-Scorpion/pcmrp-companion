"""Prepare a reviewed design durably, dispatch to the enrolled company writer, then verify a separate native read."""

import json
import subprocess
from contextlib import contextmanager
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid5

from psycopg.types.json import Jsonb

from .assembly_copy_reservations import copy_in_flight
from .bom_editor import _digest
from .bom_production_transport import ReleaseUnavailable
from .bom_release_file import _native_records, _source_occurrences, approved_design
from .bom_routing import routing_discrepancies, saved_edit
from .bom_workspace import REVIEW, BomProblem, event, is_superseded, last_event
from .source_check import read_source_check
from .users import authorize_permission


class ReleaseContention(BomProblem):
    """The checked basis can be retried when publication or another sender settles."""


def parent_lock(db, number):
    locked = db.execute("SELECT pg_try_advisory_xact_lock(319,hashtext(%s)) AS acquired", (number,)).fetchone()
    return locked["acquired"]


@contextmanager
def locked_native_session(database, number):
    """Serialize this parent across native processes without holding an idle database transaction."""
    with database.connect() as db:
        db.autocommit = True
        acquired = False
        try:
            acquired = db.execute("SELECT pg_try_advisory_lock(319,hashtext(%s)) AS acquired", (number,)).fetchone()[
                "acquired"
            ]
            yield db if acquired else None
        finally:
            if acquired and not db.closed:
                try:
                    unlocked = db.execute(
                        "SELECT pg_advisory_unlock(319,hashtext(%s)) AS released", (number,)
                    ).fetchone()
                    if not unlocked["released"]:
                        raise RuntimeError("Native BOM parent ownership changed")
                except BaseException:
                    db.close()
                    raise
            if not db.closed:
                db.autocommit = False


def has_unresolved(db, number, *, include_part=True):
    if copy_in_flight(db, [number]):
        return True
    if include_part:
        from .part_ecn import latest_part_ecn

        part = latest_part_ecn(db, number)
        if part and part["release_outcome"] in ("queued", "not_confirmed", "readback_mismatch"):
            return True
    row = db.execute(
        """
        SELECT 1 FROM companion_service.bom_workspace_events AS queued
        LEFT JOIN LATERAL (
            SELECT evt.details->>'outcome' AS outcome FROM companion_service.bom_workspace_events AS evt
            WHERE evt.parent_part_number=queued.parent_part_number AND evt.action='release_result'
                AND evt.details->>'operation_id'=queued.details->>'operation_id'
            ORDER BY evt.saved_at DESC,evt.event_id DESC LIMIT 1
        ) result ON true
        WHERE queued.parent_part_number=%s AND queued.action='release_queued'
            AND (result.outcome IS NULL OR result.outcome IN ('not_confirmed','readback_mismatch')) LIMIT 1
        """,
        (number,),
    ).fetchone()
    return row is not None


def _row(fields, row):
    values = {}
    for name in fields:
        val = row.get(name)
        if name == "ITEMNO":
            values[name] = int(val)
        elif name == "QTY":
            values[name] = format(Decimal(str(val)), ".4f")
        elif name in ("SDATE", "EDATE"):
            if val and isinstance(val, str):
                val = datetime.strptime(val, "%m/%d/%Y").date() if "/" in val else datetime.fromisoformat(val).date()
            values[name] = val.isoformat() if val else None
        elif name == "REFDESMEMO":
            values[name] = str(val or "")
        else:
            values[name] = str(val or "").rstrip(" ")
    return values


def plan(reader, db, q):
    from .bom_design import first_bom_intent
    from .part_ecn import official_fields, source_master

    header, approval, design = approved_design(reader, db, q)
    if (
        q.serial_scope != approval["details"]["serial_scope"]
        or q.effective_date.isoformat() != approval["details"]["effective_date"]
    ):
        raise BomProblem(409, "invalid_bom_transition")
    routing = header["source_routing"]
    if routing["state"] != "available" or "KEYID" not in design.fields:
        raise BomProblem(409, "bom_release_unavailable")
    proposal = saved_edit(db, q.parent_part_number, q.source_revision, q.expected_revision)
    if proposal and proposal["expected_fingerprint"] != routing["fingerprint"]:
        raise BomProblem(409, "stale_bom")
    expected_header = routing["records"][0] if routing["records"] else None
    desired_header = proposal["slots"] if proposal else expected_header
    intended = {"state": "available", "records": [] if desired_header is None else [desired_header]}
    if routing_discrepancies(approval["details"].get("routing_expected"), intended):
        raise BomProblem(409, "stale_bom")
    original = [_row(design.fields, row) for row in design.originals]
    keys = {row["KEYID"] for row in original}
    if "" in keys or len(keys) != len(original):
        raise BomProblem(400, "bom_native_export_unsupported")
    rows = [_row(design.fields, row) for row in design.proposed]
    master = {}
    first = first_bom_intent(db, q.parent_part_number, q.source_revision, q.expected_revision)
    if first:
        if original or source_master(reader, q.parent_part_number)[1] != first["fingerprint"]:
            raise BomProblem(409, "stale_bom")
        if first["before"]["part_kind"] == "P":
            master = {"convert_master": official_fields(first["before"])}
    if header.get("new_design"):
        if q.serial_scope:
            raise BomProblem(409, "stale_bom")
        master = {"new_master": {"description": header["description"], "unit": header["unit"]}}
    return {
        **master,
        "expected": {
            "kind": header["part_kind"],
            "revision": header["source_revision"],
            "rows": original,
            "header": expected_header,
        },
        "desired": {"rows": rows, "header": desired_header},
    }


def _matches(target, observed):
    if (
        not isinstance(observed, dict)
        or observed.get("kind") != ("A" if "convert_master" in target else target["expected"]["kind"])
        or observed.get("revision") != target["expected"]["revision"]
    ):
        return False
    if target.get("new_master") and observed.get("new_master") != target["new_master"]:
        return False
    desired = target["desired"]
    if (
        observed.get("header") != desired["header"]
        or not isinstance(observed.get("rows"), list)
        or len(observed["rows"]) != len(desired["rows"])
    ):
        return False
    keys = set()
    original_keys = {r["KEYID"] for r in target["expected"]["rows"]}
    for row, actual in zip(desired["rows"], observed["rows"], strict=True):
        if not isinstance(actual, dict) or set(actual) != set(row):
            return False
        actual_key = actual.get("KEYID")
        if not isinstance(actual_key, str) or not actual_key or actual_key in keys:
            return False
        if not row["KEYID"] and (
            actual_key in original_keys
            or len(actual_key) != 32
            or any(c not in "0123456789abcdefABCDEF" for c in actual_key)
        ):
            return False
        if actual != (row | {"KEYID": row["KEYID"] or actual_key}):
            return False
        keys.add(actual_key)
    return True


def capture_status(db, reader, number, header, source_lines):
    receipt = db.execute(
        """
        SELECT evt.revision,evt.details,evt.saved_at,gen.captured_at,st.instance_id,st.source_instance_id,
            st.active_generation,st.cursor
        FROM companion_service.bom_workspace_events evt
        CROSS JOIN companion_service.state st
        LEFT JOIN companion_service.source_generations gen ON gen.generation_id=st.active_generation
        WHERE evt.parent_part_number=%s AND evt.source_revision=%s AND evt.action='verify'
            AND evt.details ? 'native_readback_sha256'
        ORDER BY evt.saved_at DESC,evt.event_id DESC LIMIT 1
        """,
        (number, header["source_revision"]),
    ).fetchone()
    if not receipt:
        return None
    if header.get("new_design"):
        return dict(
            revision=receipt["revision"], operation_id=receipt["details"]["operation_id"], state="awaiting_capture"
        )
    when = receipt["captured_at"]
    captured = datetime.fromisoformat(when) if isinstance(when, str) else when
    state = "awaiting_capture"
    observed_at = datetime.fromisoformat(receipt["details"]["native_observed_at"])
    fresh_generation = captured and observed_at < captured <= datetime.now(UTC)
    unchanged = False
    if not fresh_generation:
        check = read_source_check(
            getattr(reader, "source_check_file", None),
            receipt["instance_id"],
            receipt["source_instance_id"],
            receipt["active_generation"],
            str(receipt["cursor"]),
        )
        unchanged = (
            check.outcome == "unchanged"
            and check.last_success_at
            and datetime.fromisoformat(check.last_success_at) > observed_at
        )
    if fresh_generation or unchanged:
        cache = getattr(reader, "release_comparisons", {})
        readback_hash = receipt["details"]["native_readback_sha256"]
        key = (number, readback_hash)
        if key not in cache:
            fields, rows = _native_records(reader, number)
            matched = _source_occurrences(source_lines, rows)
            routing = header["source_routing"]
            snapshot = {
                "kind": header["part_kind"],
                "revision": header["source_revision"],
                "rows": [_row(fields, matched[line.line_id]) for line in source_lines],
                "header": routing["records"][0] if routing["records"] else None,
            }
            cache[key] = routing["state"] == "available" and _digest(snapshot) == readback_hash
            reader.release_comparisons = cache
        if cache[key]:
            state = "captured"
        elif fresh_generation:
            state = "changed_after_release"
    return dict(revision=receipt["revision"], operation_id=receipt["details"]["operation_id"], state=state)


def _result(q, operation, status, label, warnings=()):
    return dict(
        action="release",
        status=status,
        parents=[q.parent_part_number],
        warnings=list(warnings),
        operation_id=str(operation),
        revision=q.expected_revision,
        revision_label=label,
    )


def operate(writer, operation, parent, payload, *, recover):
    if recover:
        answer = writer.run("recover", operation, parent, **payload)
        if answer.get("status") == "observed" and answer.get("code") in ("not_started", "rolled_back"):
            if answer.get("observed") != payload["expected"] and not (
                payload.get("new_master") and answer.get("observed") == {"missing": True}
            ):
                # The journal proves no write, but the shop has since changed the approved base.
                return "conflict", (), None
            recover = False
            answer = writer.run("apply", operation, parent, **payload)
    else:
        answer = writer.run("apply", operation, parent, **payload)
    status = answer.get("status")
    if status in ("applied", "already_applied"):
        observed = writer.run("inspect_design" if "new_master" in payload else "inspect", operation, parent)
        if observed.get("status") != "observed":
            return "not_confirmed", (), None
        if "convert_master" in payload:
            master_readback = writer.run("inspect_master", operation, parent)
            if master_readback.get("status") != "observed":
                return "not_confirmed", (), None
            if master_readback.get("observed") != payload["convert_master"] | {"kind": "A"}:
                return "readback_mismatch", (), None
        if _matches(payload, observed.get("observed")):
            return "verified", (), _digest({k: v for k, v in observed["observed"].items() if k != "new_master"})
        return "readback_mismatch", (), None
    if status in ("conflict", "rejected") and answer.get("code") in ("duplicate_part", "duplicate_item"):
        return "conflict", (answer["code"],), None
    if status == "conflict":
        if getattr(writer, "routine_company", None):
            return "conflict", (), None
        return ("not_confirmed" if recover else "conflict"), (), None
    if getattr(writer, "routine_company", None):
        if status == "busy":
            return "retryable", (), None
        if status == "recovery_required" and answer.get("code") in {"native_state_changed", "native_readback_mismatch"}:
            return "readback_mismatch", (), None
        if status == "rejected":
            return "conflict", (), None
    if status in ("busy", "rejected"):
        return ("not_confirmed" if recover else "retryable"), (), None
    return "not_confirmed", (), None


def bom_window_scope(new_master, existing_rows, convert=False):
    if convert:
        return "convert_first_bom"
    if new_master:
        return "new_bom"
    return "existing_bom" if existing_rows else "first_bom"


def admitted_payload(scope, payload):
    return bool(payload["desired"]["rows"]) and scope == bom_window_scope(
        "new_master" in payload, payload["expected"]["rows"], "convert_master" in payload
    )


def production_scope_notice(db, number, series, version, serial_scope, scope):
    from .bom_design import first_bom_intent

    if scope not in ("new_bom", "existing_bom", "first_bom", "convert_first_bom"):
        return "This maintenance window covers part master changes. Open a BOM release window for this assembly."
    if serial_scope:
        return "Serial-specific changes are outside the existing-BOM release."
    if version is None:
        return None
    # A save after cloning or applying a multi-parent change still depends on that operation.
    # Only a verified baseline starts a new independent chain of working saves.
    row = db.execute(
        """
        SELECT EXISTS (
            SELECT 1 FROM companion_service.bom_workspace_events e
            WHERE e.parent_part_number=r.parent_part_number AND e.source_revision=r.source_revision
              AND e.revision<=r.revision
              AND e.revision>COALESCE((
                SELECT max(v.revision) FROM companion_service.bom_workspace_events v
                WHERE v.parent_part_number=r.parent_part_number AND v.source_revision=r.source_revision
                AND v.revision<r.revision AND v.action='verify'
              ),0)
              AND (e.action IN ('clone','link_variant') OR (
                e.action IN ('apply','reverse') AND EXISTS (
                  SELECT 1 FROM companion_service.bom_proposal_events p
                  WHERE p.proposal_id::text=e.details->>'proposal_id'
                    AND jsonb_array_length(p.proposal->'parents')>1
                )
              ))
        ) AS shared_change,
        r.source->>'new_design' AS new_design, r.source->>'part_kind' AS kind,
        jsonb_array_length(r.source->'source_lines') AS components,
        jsonb_array_length(r.lines) AS proposed_components
        FROM companion_service.preliminary_bom_revisions r
        WHERE (r.parent_part_number,r.source_revision,r.revision)=(%s,%s,%s)
        """,
        (number, series, version),
    ).fetchone()
    if not row:
        return "The saved BOM proposal is unavailable."
    first = first_bom_intent(db, number, series, version)
    convert = bool(first and first["before"]["part_kind"] == "P" and not row["components"])
    if scope != bom_window_scope(row["new_design"] == "true", row["components"], convert):
        return "The maintenance window does not cover this BOM action."
    if scope == "first_bom" and row["kind"] != "A":
        return "The first BOM requires an existing assembly in pc/MRP."
    if not row["proposed_components"]:
        return "The proposal removes every component. Production Release requires at least one component."
    if row["shared_change"]:
        return (
            "This proposal depends on a branch copy or a multi-BOM change. Release one independent BOM in this window."
        )
    return None


def probe_workspace_destination(writer, q, proposal):
    """Probe native enrollment outside the database lease."""
    from .part_ecn import master_session

    part = q.action == "part_detail"
    try:
        if part:
            return proposal["proposal_id"], master_session(writer, q.part_number, proposal)
        if hasattr(writer, "for_parent"):
            return None, writer.for_parent(q.parent_part_number)
        return None, writer if writer and writer.admitted() else None
    except ReleaseUnavailable as exc:
        return proposal["proposal_id"] if part else None, exc


def workspace_destination(editor, db, actor, q, result, destination):
    from .bom_design import assigned_design_type, first_bom_intent
    from .store import Forbidden

    writer = editor.release_writer
    try:
        authorize_permission(db, actor, "release_boms")
        entry = result.get("entry") or result.get("active_approval") or {}
        first = first_bom_intent(db, q.parent_part_number, q.source_revision, entry.get("revision"))
        if first and first["assigned_type"]:
            authorize_permission(db, actor, "assign_part_types")
        if (
            assigned_design_type(db, q.parent_part_number)
            and db.execute(
                "SELECT 1 FROM companion_service.preliminary_bom_revisions WHERE parent_part_number=%s "
                "AND source_revision=%s AND revision=%s AND source->>'new_design'='true'",
                (q.parent_part_number, q.source_revision, entry.get("revision")),
            ).fetchone()
        ):
            authorize_permission(db, actor, "assign_part_types")
    except Forbidden:
        return dict(direct_release_available=False, direct_release_target=None)
    delivery = result.get("routine_delivery")
    if delivery in ("waiting", "attention"):
        # Installed desktops already show this notice for an approved revision.
        notice = "Automatic delivery needs attention. Open the BOM and review its release history before continuing."
        if delivery == "waiting":
            notice = "Approved and queued. Companion will send this BOM automatically when pc/MRP is available."
            if entry.get("release_due") is False:
                notice = f"Approved and queued for {entry['effective_date']}. Companion will send this BOM on its effective date."
        return dict(
            direct_release_available=False,
            direct_release_target=getattr(destination, "label", None),
            direct_release_notice=notice,
        )
    if not hasattr(writer, "for_parent"):
        ready = destination is not None
        return dict(direct_release_available=ready, direct_release_target=writer.label if ready else None)
    try:
        if isinstance(destination, ReleaseUnavailable):
            raise destination
        if destination is None:
            return dict(direct_release_available=False, direct_release_target=None)
        session = destination
        notice = production_scope_notice(
            db,
            q.parent_part_number,
            q.source_revision,
            entry.get("revision"),
            entry.get("serial_scope"),
            getattr(session, "scope", "existing_bom"),
        )
        if notice:
            raise ReleaseUnavailable(notice, session.label)
    except ReleaseUnavailable as exc:
        return dict(direct_release_available=False, direct_release_target=exc.label, direct_release_notice=str(exc))
    return dict(direct_release_available=True, direct_release_target=session.label)


def inspect_conversion_base(editor, actor, context, q, writer):
    """Read the original native spelling before the first conversion intent, outside SQL locks."""
    from .bom_design import first_bom_intent

    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision
    with editor.store.transaction() as db:
        authorize_permission(db, actor, "release_boms")
        first = first_bom_intent(db, number, series, version)
        if not first or first["before"]["part_kind"] != "P":
            return None
        approval = last_event(db, number, series, version, ("approve",))
        if not approval:
            return None
        operation = uuid5(UUID(context.instance_id), f"{writer.target_id}:{approval['event_id']}")
        queued = db.execute(
            "SELECT 1 FROM companion_service.bom_workspace_events WHERE parent_part_number=%s "
            "AND action='release_queued' AND details->>'operation_id'=%s",
            (number, str(operation)),
        ).fetchone()
        if queued:
            return None
    try:
        answer = writer.run("inspect_master", operation, number)
    except (OSError, ValueError, TimeoutError, RuntimeError, subprocess.SubprocessError):
        return None
    return (operation, answer.get("observed")) if answer.get("status") == "observed" else None


def release(editor, actor, context, q, key, digest, *, routine=None):
    writer = editor.release_writer
    number, series, version = q.parent_part_number, q.source_revision, q.expected_revision

    def validate(db):
        authorize_permission(db, actor, "release_boms")

    with editor.store.transaction() as db:
        validate(db)
        generation = editor.store.state(db)["active_generation"]
    production = hasattr(writer, "for_parent")
    if production:
        try:
            writer = writer.for_parent(number)
        except ReleaseUnavailable as exc:
            raise BomProblem(409, "bom_release_unavailable") from exc
    if routine and getattr(writer, "routine_company", None) != routine[0]:
        raise BomProblem(409, "bom_release_unavailable")
    if not production and (not writer or not writer.admitted()):
        raise BomProblem(409, "bom_release_unavailable")
    target = writer.target_id
    scope = getattr(writer, "scope", "existing_bom")
    conversion_base = None
    if not production or scope == "convert_first_bom":
        conversion_base = inspect_conversion_base(editor, actor, context, q, writer)
    with editor._lock, editor.store.transaction(write=True) as db:
        validate(db)
        state = editor.store.state(db, lock=True)
        if state["active_generation"] != generation:
            raise ReleaseContention(409, "stale_bom")
        if not parent_lock(db, number):
            raise ReleaseContention(409, "stale_bom")
        approval = last_event(db, number, series, version, ("approve",))
        if not approval:
            raise BomProblem(409, "invalid_bom_transition")
        if routine and str(approval["event_id"]) != routine[1]:
            raise BomProblem(409, "stale_bom")
        if production and production_scope_notice(
            db, number, series, version, approval["details"].get("serial_scope"), scope
        ):
            raise BomProblem(409, "bom_release_unavailable")
        if q.submission_id is not None:
            submitted = last_event(db, number, series, version, ("submit",))
            if not submitted or str(submitted["event_id"]) != q.submission_id:
                raise BomProblem(409, "stale_bom")
        from .bom_revision_history import RevisionLabels

        label = RevisionLabels(db, [number]).at(number, series, version, approval["saved_at"])
        operation = uuid5(UUID(context.instance_id), f"{target}:{approval['event_id']}")
        prior_command = db.execute(
            "SELECT input_sha256,receipt FROM companion_service.bom_workspace_commands WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, key),
        ).fetchone()
        if prior_command and (
            prior_command["input_sha256"] != digest or prior_command["receipt"].get("operation_id") != str(operation)
        ):
            raise BomProblem(409, "changed_command")
        queued = db.execute(
            "SELECT details FROM companion_service.bom_workspace_events WHERE parent_part_number=%s AND action='release_queued' AND details->>'operation_id'=%s",
            (number, str(operation)),
        ).fetchone()
        from .bom_design import assigned_design_type, first_bom_intent
        from .part_ecn import check_category

        first = not queued
        if first:
            if has_unresolved(db, number):
                raise BomProblem(409, "invalid_bom_transition")
            reader = editor._load_reader(generation)
            reader.select_policy(editor.policy._read_values(db, state["policy_revision"]))
            from .bom_design import with_design_parts

            reader = with_design_parts(reader, db)
            payload = plan(reader, db, q)
            assigned_type = assigned_design_type(db, number) if "new_master" in payload else None
            first_design = first_bom_intent(db, number, series, version)
            if first_design:
                assigned_type = first_design["assigned_type"]
            if assigned_type:
                check_category(db, reader, actor, None, {"part_type": assigned_type})
            # Validate before recording an intent, including legacy saved rows with no native BOM.
            if production and not admitted_payload(scope, payload):
                raise BomProblem(409, "bom_release_unavailable")
            if "convert_master" in payload:
                from .part_ecn import resolve_master_spelling

                if conversion_base is None or conversion_base[0] != operation:
                    raise BomProblem(409, "bom_release_unavailable")
                expected, observed = payload["convert_master"], conversion_base[1]
                if number in reader.normalized_master_units:
                    expected = resolve_master_spelling(expected, observed)
                if expected is None or expected != observed:
                    raise BomProblem(409, "stale_bom")
                payload["convert_master"] = expected
            if len(json.dumps(payload).encode()) > 3500000:
                raise BomProblem(400, "bom_native_export_unsupported")
            event(
                db,
                actor,
                number,
                series,
                version,
                "release_queued",
                "approved",
                dict(
                    operation_id=str(operation),
                    target=target,
                    source_fingerprint=q.source_fingerprint,
                    reason=q.reason,
                    payload=payload,
                    assigned_type=assigned_type,
                ),
            )
        else:
            if (
                queued["details"]["source_fingerprint"] != q.source_fingerprint
                or q.serial_scope != approval["details"]["serial_scope"]
                or q.effective_date.isoformat() != approval["details"]["effective_date"]
            ):
                raise BomProblem(409, "stale_bom")
            payload = queued["details"]["payload"]
            assigned_type = queued["details"].get("assigned_type")
            if assigned_type:
                authorize_permission(db, actor, "assign_part_types")
            if production and not admitted_payload(scope, payload):
                raise BomProblem(409, "bom_release_unavailable")
        if not prior_command:
            db.execute(
                "INSERT INTO companion_service.bom_workspace_commands(actor_sid,command_id,input_sha256,receipt) VALUES(%s,%s,%s,%s)",
                (actor.sid, key, digest, Jsonb(_result(q, operation, "queued", label))),
            )
    with locked_native_session(editor.store.database, number) as db:
        if db is None:
            return _result(q, operation, "not_confirmed", label)
        with db.transaction():
            validate(db)
            prior = db.execute(
                "SELECT details FROM companion_service.bom_workspace_events WHERE parent_part_number=%s AND action='release_result' AND details->>'operation_id'=%s ORDER BY saved_at DESC LIMIT 1",
                (number, str(operation)),
            ).fetchone()
            if prior:
                outcome = prior["details"]["outcome"]
                if outcome == "verified" or (
                    getattr(writer, "routine_company", None) and outcome in {"conflict", "readback_mismatch"}
                ):
                    return _result(q, operation, outcome, label, prior["details"].get("warnings", []))
                # A different sender may have run after this caller committed its intent.
                # Reconcile the same native operation before considering another write.
                first = False
            last = last_event(db, number, series, version, REVIEW)
            if is_superseded(db, number, series, version) or not last or last["status"] != "approved":
                raise BomProblem(409, "invalid_bom_transition")
        try:
            status, warnings, observed_hash = operate(writer, operation, number, payload, recover=not first)
        except (OSError, ValueError, TimeoutError, RuntimeError, subprocess.SubprocessError):
            status, warnings, observed_hash = "not_confirmed", (), None
        with db.transaction():
            db.execute("SET LOCAL synchronous_commit=on")
            event(
                db,
                actor,
                number,
                series,
                version,
                "release_result",
                "approved",
                dict(operation_id=str(operation), outcome=status, reason=q.reason, warnings=list(warnings)),
            )
            if status == "verified":
                if assigned_type:
                    from .part_ecn import publish_category

                    state = editor.store.state(db, lock=True)
                    publish_category(db, state, actor, operation, number, None, {"part_type": assigned_type})
                event(
                    db,
                    actor,
                    number,
                    series,
                    version,
                    "verify",
                    "verified",
                    dict(
                        operation_id=str(operation),
                        reason=q.reason,
                        kind="A" if "convert_master" in payload else approval["details"]["kind"],
                        effective_date=q.effective_date.isoformat(),
                        serial_scope=q.serial_scope,
                        target=target,
                        native_readback_sha256=observed_hash,
                        native_observed_at=db.execute("SELECT clock_timestamp() AS observed")
                        .fetchone()["observed"]
                        .isoformat(),
                    ),
                )
        # Record the result of the previously authorized write even if the actor lost
        # permissions mid-flight. Check current access again before returning the receipt.
        with db.transaction():
            validate(db)
        return _result(q, operation, status, label, warnings)

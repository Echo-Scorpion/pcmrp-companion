"""Contract check against both optional production modules. Only the persisted rows are synthetic."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace as Obj

import pytest

from tests.test_work_order_systems import ACTOR, DATE, DOCUMENT, JOB, PREPARATION, RELEASED, SOURCE, WHEN, Records


def test_linked_sheet_replays_real_dispatch_and_pick_movements():
    dispatch = pytest.importorskip("book_builder.service.dispatch_values")
    source = pytest.importorskip("book_builder.service.dispatch_source")
    picking = pytest.importorskip("book_builder.service.picking")
    domain = pytest.importorskip("book_builder.service.picking_domain")
    values = pytest.importorskip("book_builder.service.picking_values")

    records = Records()
    employee = dispatch.DispatchEmployee(sid=ACTOR.sid, name="Private supervisor")
    demand = dispatch.DispatchDemand(
        demand_id="SO1-01",
        sales_order="SO1",
        serial=None,
        requested_on=DATE,
        part_number="BRKT",
        description="Bracket",
        quantity="8",
    )
    line = dispatch.DispatchComponent(
        **vars(records.component), description="Clip", instruction="", effective_from=None, effective_to=None
    )
    selected = dispatch.DispatchSource(
        generation_id=SOURCE,
        captured_at=RELEASED.isoformat(),
        policy_revision="3",
        demand=demand,
        part_number="BRKT",
        description="Bracket",
        revision="R1",
        quantity="8",
        unit="EA",
        build_on=DATE,
        required_on=DATE,
        bom_fingerprint="a" * 64,
        components=(line,),
        native_comments=None,
    )
    original = records.pdf.packets[0]
    reports = Obj(
        read=lambda actor, job_id, document_kind: records.document,
        result=lambda actor, job_id: {
            "preparation_id": PREPARATION,
            "packets": [
                {"part_number": original.part_number, "qty": original.qty, "artifact": vars(original.artifact)}
            ],
        },
        individual_reviewed=lambda actor, job_id: {
            "packets": [
                {
                    "part_number": "BRKT",
                    "qty": 8,
                    "root": {"rev_level": "R1", "children": [{"part_number": "CLIP", "qty_per": 1.25}]},
                }
            ]
        },
    )
    bound = source.link_packet(reports, ACTOR, DOCUMENT.hex, selected)
    route = dispatch.DispatchRoute(
        revision="R-7",
        operations=(
            dispatch.DispatchOperation(name="Cut", work_center="SAW", worker_sids=(ACTOR.sid,)),
            dispatch.DispatchOperation(name="Weld", work_center="CELL-2", worker_sids=(ACTOR.sid,), depends_on=(1,)),
        ),
    )
    snapshot = dispatch.DispatchSnapshot(source=bound, route=route, released_by=employee, employees=(employee,))
    events = [
        {
            "version": version,
            "actor_sid": ACTOR.sid,
            "actor_name": employee.name,
            "occurred_at": RELEASED + timedelta(seconds=version),
            "action": action,
        }
        for version, action in enumerate(
            (
                {"kind": "start", "operation_id": 1},
                {"kind": "finish", "operation_id": 1, "good": "8"},
                {"kind": "start", "operation_id": 2},
                {"kind": "report", "operation_id": 2, "good": "5", "scrap": "1", "reason": "Bent"},
            ),
            2,
        )
    ]
    current = {
        "job_id": JOB,
        "snapshot": snapshot.model_dump(mode="json"),
        "released_at": RELEASED,
        "version": 5,
        "assigned_sids": [ACTOR.sid],
        "active_sids": [ACTOR.sid],
    }
    db = records.db
    execute = db.execute

    def read(query, params=()):
        if "FROM companion_service.principals" in query:
            assert params == (ACTOR.sid,)
            return Obj(fetchone=lambda: {"enabled": True, "role": "Operator"})
        if "FROM companion_service.system_changes" in query:
            [name] = params
            rule = {
                "system_id": name,
                "mode": "pilot",
                "members": [ACTOR.sid],
                "supervisors": [ACTOR.sid] if name == "dispatch" else [],
            }
            return Obj(fetchone=lambda: rule if name in records.access else None)
        if "clock_timestamp()" in query:
            return Obj(fetchone=lambda: {"at": datetime.now(UTC)})
        if "FROM companion_service.dispatch_current" in query:
            if "WHERE job_id=" in query:
                assert params == (JOB,)
                return Obj(fetchone=lambda: current)
            return [current]
        if "FROM companion_service.dispatch_events" in query:
            if "job_id=ANY" in query:
                assert params == ([JOB],)
                return [dict(event, job_id=JOB) for event in events]
            assert params == (JOB, current["version"])
            return [event for event in events if 1 < event["version"] <= params[1]]
        return execute(query, params)

    db.execute = read
    journal = pytest.importorskip("book_builder.service.dispatch_repository")
    _, replay = journal.load_job(db, JOB, ACTOR.sid, True)
    current["progress"] = replay.progress(datetime.now(UTC)).model_dump(mode="json")
    [job] = picking._released(db, ACTOR, (JOB,))
    stock = {key: domain.Item(key, "EA", "A", Decimal(10), Decimal(0)) for key in ("CLIP", "BRKT")}
    history = []

    def post(action, **fields):
        ledger = domain.PickLedger([job], stock, history)
        movement = ledger.propose(job.job_id, values.PickAction(action=action, **fields))
        revision = len(history) + 1
        db.history.append({"revision": revision, "recorded_at": WHEN, "movement": movement.model_dump(mode="json")})
        history.append(
            values.PickRecord(
                revision=str(revision),
                actor=ACTOR.sid,
                generation_id=SOURCE,
                recorded_at=WHEN.isoformat(),
                movement=movement,
            )
        )

    post("gather", line_id=line.line_id, area="STORES", quantity="6")
    post("stage", reference="1", quantity="6")
    post("issue", reference="2", quantity="6", unit_cost="2.5")
    post("return", reference="3", quantity="1", reason="Unused")
    status = records.inspect()
    assert status.state == "verified" and status.release.routing_revision == "R-7"
    assert status.progress.operation_id == "2"
    assert (status.progress.good, status.progress.scrap, status.progress.in_process) == ("5", "1", "2")
    assert status.progress.remaining_good == "3" and status.progress.replacement_decision == "pending"
    [balance] = status.materials.lines
    assert (balance.required, balance.issued, balance.returned, balance.outstanding) == ("10", "6", "1", "5")
    assert balance.movements[1].original_issue_id == "#3"
    assert "Private supervisor" not in status.model_dump_json() and "unit_cost" not in status.model_dump_json()
    post("scrap", reference="3", quantity="2", reason="Damaged")
    assert records.inspect().materials.lines[0].outstanding == "7"
    post("reverse", reference="5", reason="Incorrect scrap")
    assert records.inspect().materials.lines[0].outstanding == "5"
    records.access.remove("picking")
    assert records.inspect().materials is None
    records.access.remove("dispatch")
    assert records.inspect().state == "unverified"

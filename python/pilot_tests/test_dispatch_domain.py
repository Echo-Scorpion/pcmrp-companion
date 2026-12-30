"""Detached shop-floor examples, no database server or operational data required."""

from datetime import date

import pytest

from book_builder.service.bom_source import EngineeringSource
from book_builder.service.dispatch_source import capture_source, source_options
from book_builder.service.dispatch_values import DispatchConflict, DispatchSelection
from tests.test_source_generation import prepare, source_files, write_table


def test_release_pins_the_native_revision_each_occurrence_and_only_effective_stock_quantities(tmp_path):
    data = source_files(tmp_path / "raw", sales_quantity=8)
    projection = tmp_path / "projection"
    projection.mkdir()
    write_table(
        projection,
        "PARTMAST",
        "PARTNO C(20); DESCRIPT C(30); PART_ASSY C(1); ONHAND N(10,2); ONORDER N(10,2); AREA2QTY N(10,2); PORATIO N(10,2); REVLEVEL C(4); UNIT C(6); POUNIT C(6)",
        [
            dict(PARTNO="UTLN-TEST", DESCRIPT="Assembly", PART_ASSY="A", REVLEVEL="B", UNIT="EA"),
            dict(PARTNO="COMP", PART_ASSY="P", UNIT="FT", POUNIT="ROLL", PORATIO=10),
        ],
    )
    write_table(
        projection,
        "BOM",
        "BOMNO C(20); PARTNO C(20); ITEMNO C(4); QTY N(10,3); EFFDTE C(10); EFFENDDTE C(10)",
        [
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="010", QTY=0.125, EFFENDDTE="10/16/2026"),
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="010", QTY=0.25),
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="030", QTY=3, EFFDTE="10/17/2026"),
        ],
    )
    write_table(
        projection,
        "PURCHASE",
        "PONO C(6); ITEMNO C(4); PARTNO C(20); ONORDER N(12,2); QTYREC N(12,2); COMPLETE C(1); DLRYDATE C(10); UNIT C(6); DRVSONO C(6); DRVITEMNO C(4)",
        [],
    )
    data.update({path.name: path.read_bytes() for path in projection.iterdir()})
    generation = prepare(tmp_path / "retained", data)
    with generation.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot)
        (order,) = source_options(reader, "order")
        assert (order.sales_order, order.quantity, order.requested_on) == ("SO1", "8", date(2026, 10, 20))
        selection = DispatchSelection(
            generation_id="a" * 64,
            policy_revision="1",
            demand_id=order.demand_id,
            part_number=order.part_number,
            quantity="3",
            build_on=date(2026, 10, 16),
            required_on=date(2026, 10, 18),
        )
        release = capture_source(reader, selection, generation.captured_at)
        assert release.revision == "B"
        first, second = release.components
        assert (first.quantity, second.quantity) == ("0.375", "0.75")
        assert first.unit == second.unit == "FT"
        assert first.line_id != second.line_id
        tomorrow = capture_source(
            reader, selection.model_copy(update={"build_on": date(2026, 10, 17)}), generation.captured_at
        )
        assert tomorrow.components[0].line_id == second.line_id and tomorrow.components[1].quantity == "9"
        with pytest.raises(DispatchConflict):
            capture_source(reader, selection.model_copy(update={"quantity": "9"}), generation.captured_at)


def route():
    from book_builder.service.dispatch_values import DispatchRoute

    return DispatchRoute.model_validate_json(
        '{"revision":"SHOP-1","operations":['
        '{"name":"Machine","work_center":"Mill 1","worker_sids":["S-1-5-21-1-2-3-1002","S-1-5-21-1-2-3-1003"]},'
        '{"name":"Inspect","work_center":"QC","worker_sids":["S-1-5-21-1-2-3-1002"],"depends_on":[1]}]}'
    )


def employee(number):
    from book_builder.service.dispatch_values import DispatchEmployee

    return DispatchEmployee(sid=f"S-1-5-21-1-2-3-{number}", name=f"Worker {number}")


def at(minutes):
    from datetime import UTC, datetime, timedelta

    return datetime(2026, 12, 22, 8, tzinfo=UTC) + timedelta(minutes=minutes)


def act(ledger, worker, time, kind, **fields):
    import json

    from book_builder.service.dispatch_values import DispatchChange

    action = DispatchChange.model_validate_json(
        json.dumps(
            {
                "expected_context": {
                    "instance_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                    "actor_sid": employee(worker).sid,
                },
                "expected_version": str(ledger.version),
                "job_id": "WO-0123456789ABCDEF",
                "action": {"kind": kind, **fields},
            }
        )
    ).action
    ledger.record(employee(worker), at(time), action, supervise=worker == 1001)


def test_two_people_one_elapsed_hour_and_one_operation_then_independent_approval():
    from book_builder.service.dispatch_domain import WorkLedger

    ledger = WorkLedger("8", route(), at(0))
    with pytest.raises(DispatchConflict, match="dispatch_dependency"):
        act(ledger, 1002, 1, "start", operation_id=2)
    act(ledger, 1002, 10, "start", operation_id=1)
    act(ledger, 1003, 10, "start", operation_id=1)
    act(ledger, 1002, 30, "report", operation_id=1, good="5", scrap="1", reason="Gouge")
    stage = ledger.progress(at(30)).operations[0]
    assert (stage.good, stage.scrap, stage.in_process, stage.remaining, stage.unresolved_scrap) == (
        "5",
        "1",
        "2",
        "3",
        "1",
    )
    with pytest.raises(DispatchConflict, match="dispatch_quantity"):
        act(ledger, 1002, 35, "report", operation_id=1, good="3")
    act(ledger, 1001, 45, "replace", operation_id=1, quantity="1", reason="Use replacement blank")
    act(ledger, 1003, 70, "pause", operation_id=1, reason="Handoff")
    act(ledger, 1002, 70, "finish", operation_id=1, good="3")
    first = ledger.progress(at(70))
    assert first.timing.labor_seconds == 7200 and first.timing.active_seconds == 3600
    assert first.operations[1].status == "ready"
    act(ledger, 1002, 80, "start", operation_id=2, phase="inspection")
    act(ledger, 1002, 95, "finish", operation_id=2, good="8")
    assert ledger.progress(at(95)).status == "awaiting_approval"
    act(ledger, 1001, 155, "approve")
    final = ledger.progress(at(180))
    assert final.status == "approved"
    assert final.timing.elapsed_seconds == 5700
    assert final.timing.active_seconds == 4500 and final.timing.labor_seconds == 8100
    assert final.finished_at == at(95) and final.approved_at == at(155)


def test_approved_time_and_output_corrections_leave_the_original_journal_and_require_a_new_approval():
    from book_builder.service.dispatch_domain import WorkLedger
    from book_builder.service.store import Forbidden

    routing = route().model_copy(update={"operations": route().operations[:1]})
    ledger = WorkLedger("8", routing, at(0))
    act(ledger, 1002, 1, "start", operation_id=1, phase="setup")
    act(ledger, 1002, 11, "pause", operation_id=1, reason="Lunch")
    act(ledger, 1002, 21, "resume", operation_id=1)
    act(ledger, 1002, 31, "finish", operation_id=1, good="8")
    act(ledger, 1001, 32, "approve")
    original = tuple(ledger.events)
    with pytest.raises(Forbidden):
        act(ledger, 1003, 33, "correct", target_version="3", worked_seconds=100, reason="Wrong employee")
    act(ledger, 1002, 34, "correct", target_version="3", worked_seconds=120, reason="Clock ran through break")
    assert ledger.progress(at(34)).status == "correction_review"
    with pytest.raises(Forbidden):
        act(ledger, 1002, 36, "accept", request_version="7", reason="Own request")
    act(ledger, 1001, 37, "accept", request_version="7", reason="Confirmed with shift lead")
    corrected = ledger.progress(at(37))
    assert corrected.timing.labor_seconds == 720 and corrected.timing.setup_seconds == 120
    assert corrected.approved_at is None and corrected.finished_at == at(31)
    act(ledger, 1002, 40, "correct", target_version="5", replacement={"good": "7"}, reason="Double count")
    act(ledger, 1001, 41, "accept", request_version="9", reason="Recount")
    assert ledger.progress(at(41)).operations[0].remaining == "1"
    assert ledger.finished_at is None
    act(ledger, 1002, 42, "resume", operation_id=1)
    act(ledger, 1002, 43, "finish", operation_id=1, good="1")
    act(ledger, 1001, 44, "approve")
    assert tuple(ledger.events[:5]) == original
    assert ledger.sessions[0].ended_at == at(11) and ledger.sessions[0].effective_end == at(3)
    restored = WorkLedger.restore("8", routing, at(0), ledger.events)
    assert restored.progress(at(90)) == ledger.progress(at(90))
    assert restored.progress(at(90)).timing.elapsed_seconds == 2580
    assert restored.progress(at(90)).timing.active_seconds == 780


def test_station_block_stops_every_clock_and_handoff_never_changes_the_signed_in_employee():
    from book_builder.service.dispatch_domain import WorkLedger
    from book_builder.service.store import Forbidden

    ledger = WorkLedger("1", route(), at(0))
    act(ledger, 1002, 1, "start", operation_id=1)
    act(ledger, 1003, 2, "start", operation_id=1)
    with pytest.raises(DispatchConflict, match="dispatch_team"):
        act(ledger, 1002, 3, "finish", operation_id=1, good="1")
    act(ledger, 1002, 4, "block", operation_id=1, reason="Broken cutter")
    assert not ledger.active
    blocked = ledger.progress(at(20))
    assert blocked.operations[0].blocker == "Broken cutter"
    assert blocked.timing.active_seconds == 180 and blocked.timing.labor_seconds == 300
    with pytest.raises(DispatchConflict):
        act(ledger, 1003, 21, "resume", operation_id=1)
    act(ledger, 1003, 22, "resume", operation_id=1, reason="Cutter changed")
    assert ledger.active == {employee(1003).sid}
    with pytest.raises(Forbidden):
        act(ledger, 1002, 23, "assign", operation_id=1, worker_sids=[employee(1004).sid], reason="Shift change")
    act(ledger, 1001, 24, "assign", operation_id=1, worker_sids=[employee(1004).sid], reason="Shift change")
    assert not ledger.active
    assert ledger.sessions[-1].employee == employee(1003)
    with pytest.raises(Forbidden):
        act(ledger, 1003, 25, "start", operation_id=1)
    act(ledger, 1004, 26, "start", operation_id=1)
    act(ledger, 1004, 27, "finish", operation_id=1, good="1")
    act(ledger, 1002, 28, "start", operation_id=2)
    with pytest.raises(DispatchConflict, match="dispatch_dependency"):
        act(ledger, 1004, 29, "correct", target_version="8", replacement={"good": "0"}, reason="Miscount")
    assert ledger.progress(at(30)).operations[0].good == "1"


def test_all_routes_are_closed_and_only_explicit_release_and_action_use_a_command_id():
    from book_builder.service.admission import READ_ROUTES, WRITE_ROUTES
    from book_builder.service.api import openapi

    contract = openapi()
    names = ("sources", "preview", "queue", "job", "receipt", "release", "action")
    for name in names:
        path = "/dispatch/" + name
        writing = name in ("release", "action")
        assert path in contract["paths"]
        assert (path in WRITE_ROUTES) == writing and (path in READ_ROUTES) != writing
        post = contract["paths"][path]["post"]
        assert any(p["name"] == "X-PCMRP-Command-Id" for p in post["parameters"]) == writing
        request = post["requestBody"]["content"]["application/json"]["schema"]["$ref"].split("/")[-1]
        schema = contract["components"]["schemas"][request]
        assert not schema["additionalProperties"]
        assert "actor_sid" not in schema["properties"]
        if writing:
            assert "expected_context" in schema["required"]


def test_read_only_pick_and_timing_projection_excludes_unapproved_finished_work_and_individual_labor(tmp_path):
    from book_builder.service.dispatch_domain import WorkLedger
    from book_builder.service.dispatch_links import released_jobs_for_system
    from book_builder.service.dispatch_values import DispatchSnapshot

    generation = prepare(tmp_path / "retained", source_files(tmp_path / "raw", sales_quantity=3))
    with generation.open_reader() as (snapshot, _):
        source = capture_source(
            EngineeringSource(snapshot),
            DispatchSelection(
                generation_id="b" * 64,
                policy_revision="1",
                part_number="UTLN-TEST",
                demand_id="demand:SO1:UTLN-TEST:1",
                quantity="1.25",
                build_on=date(2026, 10, 16),
                required_on=date(2026, 10, 18),
            ),
            generation.captured_at,
        )
    routing = route().model_copy(update={"operations": route().operations[:1]})
    snapshot = DispatchSnapshot(
        source=source, route=routing, released_by=employee(1001), employees=(employee(1002), employee(1003))
    )
    ledger = WorkLedger(source.quantity, routing, at(0))
    act(ledger, 1002, 10, "start", operation_id=1)
    act(ledger, 1002, 20, "finish", operation_id=1, good="1.25")

    class Projection:
        def execute(self, sql, params):
            return [
                {
                    "job_id": "WO-0123456789ABCDEF",
                    "version": ledger.version,
                    "released_at": at(0),
                    "snapshot": snapshot.model_dump(mode="json"),
                    "progress": ledger.progress(at(40)).model_dump(mode="json"),
                }
            ]

    (job,) = released_jobs_for_system(Projection())
    assert job["completed_at"] is None and job["quantity"] == "1.25"
    assert job["components"] == [
        {"line_id": source.components[0].line_id, "part_number": "COMP", "quantity": "12.5", "unit": "EA"}
    ]
    act(ledger, 1001, 35, "approve")
    (job,) = released_jobs_for_system(Projection())
    assert job["completed_at"] == "2026-12-22T08:20:00Z" and job["released_at"] == "2026-12-22T08:00:00Z"
    assert job["elapsed_seconds"] == 1200 and job["labor_seconds"] == 600
    assert job["operations"][0]["name"] == "Machine"
    assert "Worker" not in str(job) and "S-1-" not in str(job)


def test_a_supervisor_can_withdraw_but_never_approve_their_own_correction():
    from book_builder.service.dispatch_domain import WorkLedger
    from book_builder.service.store import Forbidden

    ledger = WorkLedger("8", route(), at(0))
    act(ledger, 1002, 1, "start", operation_id=1)
    act(ledger, 1002, 2, "report", operation_id=1, good="2")
    act(ledger, 1001, 3, "correct", target_version="3", replacement={"good": "1"}, reason="Check the fixture")
    with pytest.raises(Forbidden):
        act(ledger, 1001, 4, "accept", request_version="4", reason="Self review")
    with pytest.raises(Forbidden):
        act(ledger, 1002, 4, "withdraw", request_version="4", reason="Different person")
    act(ledger, 1001, 5, "withdraw", request_version="4", reason="Second unit found")
    assert ledger.progress(at(5)).operations[0].good == "2"
    act(ledger, 1002, 6, "correct", target_version="3", replacement={"good": "1"}, reason="First pass")
    act(ledger, 1001, 7, "reject", request_version="6", reason="Both units passed")
    assert ledger.pending is None and ledger.progress(at(7)).status == "active"
    assert WorkLedger.restore("8", route(), at(0), ledger.events).progress(at(8)) == ledger.progress(at(8))


def test_packet_identity_must_match_a_generated_individual_original_and_its_retained_preparation(tmp_path):
    from types import SimpleNamespace
    from uuid import UUID

    from book_builder.service.dispatch_source import link_packet

    generation = prepare(tmp_path / "retained", source_files(tmp_path / "raw"))
    with generation.open_reader() as (snapshot, _):
        source = capture_source(
            EngineeringSource(snapshot),
            DispatchSelection(
                generation_id="b" * 64,
                policy_revision="1",
                part_number="UTLN-TEST",
                reference="Trial",
                quantity="8",
                build_on=date(2026, 10, 16),
                required_on=date(2026, 10, 20),
            ),
            generation.captured_at,
        )
    supervisor = employee(1001)
    packet_id = "a" * 32
    children = [{"part_number": c.part_number, "qty_per": float(c.per_assembly)} for c in source.components]
    original = {
        "part_number": source.part_number,
        "qty": 8,
        "root": {"children": children, "rev_level": source.revision},
    }
    info = SimpleNamespace(
        generation_id=source.generation_id,
        policy_revision=1,
        operation="generate",
        state="completed",
        business_date=source.build_on,
    )

    class Reports:
        def read(self, actor, key, *, document_kind):
            assert actor == supervisor and key == UUID(hex=packet_id) and document_kind == "individual"
            return info

        def result(self, actor, key):
            assert actor == supervisor and key == UUID(hex=packet_id)
            return {
                "preparation_id": "c" * 32,
                "packets": [
                    {
                        "part_number": source.part_number,
                        "qty": 8,
                        "artifact": {"artifact_id": "d" * 32, "sha256": "e" * 64, "page_count": 2},
                    }
                ],
            }

        def individual_reviewed(self, actor, key):
            assert actor == supervisor and key == UUID(hex="c" * 32)
            return {"packets": [original]}

    assert link_packet(None, supervisor, None, source) == source
    linked = link_packet(Reports(), supervisor, packet_id, source)
    assert linked.packet.artifact_id == "d" * 32 and linked.packet.preparation_id == "c" * 32
    for fields in (
        {"quantity": "1"},
        {"revision": "X"},
        {"generation_id": "e" * 64},
        {"policy_revision": "2"},
        {"build_on": date(2026, 10, 17)},
    ):
        with pytest.raises(DispatchConflict, match="dispatch_packet"):
            link_packet(Reports(), supervisor, packet_id, source.model_copy(update=fields))
    children[0]["qty_per"] = 0.5
    with pytest.raises(DispatchConflict, match="dispatch_packet"):
        link_packet(Reports(), supervisor, packet_id, source)
    info.operation = "prepare"
    with pytest.raises(DispatchConflict, match="dispatch_packet"):
        link_packet(Reports(), supervisor, packet_id, source)


def test_invalid_or_spoofed_labor_is_rejected_without_affecting_the_journal():
    from pydantic import ValidationError

    from book_builder.service.dispatch_domain import WorkLedger

    ledger = WorkLedger("2.5", route(), at(0))
    act(ledger, 1002, 10, "start", operation_id=1)
    for kind, fields in [
        ("report", {"good": "0"}),
        ("report", {"good": 1}),
        ("report", {"good": "1e3"}),
        ("report", {"scrap": "1"}),
        ("report", {"rework": "1", "reason": " "}),
        ("report", {"good": "3", "actor_sid": employee(1003).sid}),
        ("pause", {"reason": ""}),
        ("block", {"reason": "Tool", "at": at(15).isoformat()}),
    ]:
        with pytest.raises(ValidationError):
            act(ledger, 1002, 15, kind, operation_id=1, **fields)
    assert ledger.version == 2 and ledger.active == {employee(1002).sid}
    with pytest.raises(DispatchConflict, match="dispatch_time"):
        act(ledger, 1002, 9, "pause", operation_id=1, reason="Backdated")
    act(ledger, 1002, 15, "pause", operation_id=1, reason="New setup")
    with pytest.raises(DispatchConflict, match="dispatch_time"):
        act(ledger, 1002, 16, "correct", target_version="3", worked_seconds=301, reason="Over the original time")
    with pytest.raises(DispatchConflict, match="dispatch_state"):
        act(ledger, 1002, 20, "start", operation_id=1)
    act(ledger, 1002, 20, "resume", operation_id=1, phase="rework", reason="Replace tool")
    act(ledger, 1002, 21, "finish", operation_id=1, good="2.5")
    assert ledger.progress(at(23)).timing.rework_seconds == 60


def test_traveler_can_be_entered_by_hand_and_has_a_real_qr_matrix_when_reportlab_is_available():
    pytest.importorskip("reportlab.graphics.barcode.qrencoder")
    from book_builder.service.dispatch_read import traveler_qr

    rows = traveler_qr("WO-0123456789ABCDEF")
    assert len(rows) >= 21 and all(len(row) == len(rows) and set(row) <= {"0", "1"} for row in rows)
    assert rows[0][:7] == rows[0][-7:] == rows[-1][:7] == "1111111"
    assert rows != traveler_qr("WO-0123456789ABCDE0")


def order_source(tmp_path, capture, quantity, *, shipped=0, ordered=10, duplicate=False, serial="", minute=0):
    """Retain the native open-line projection including any closed sibling."""
    from tests.test_source_generation import receipt

    data = source_files(tmp_path / ("raw-" + capture))
    projection = tmp_path / ("sales-" + capture)
    projection.mkdir()
    line = dict(
        SONO="SO1",
        PARTNO="UTLN-TEST",
        ORQTYREQ=ordered,
        QTYSHIP=shipped,
        COMPLETE="N",
        DATEREQ="10/20/2026",
        SERIAL=serial,
    )
    write_table(
        projection,
        "SALES",
        "SONO C(20); PARTNO C(20); ORQTYREQ N(12,2); QTYSHIP N(12,2); COMPLETE C(1); DATEREQ C(10); SERIAL C(12)",
        [line | {"COMPLETE": "N" if duplicate else "Y"}, line],
    )
    data["SALES.DBF"] = (projection / "SALES.DBF").read_bytes()
    encoded = receipt(data, capture=capture * 32).replace(
        b"2026-10-07T20:37:03.5965212Z", at(minute).strftime("%Y-%m-%dT%H:%M:%S.0000000Z").encode()
    )
    generation = prepare(tmp_path / ("capture-" + capture), data, capture=capture * 32, encoded=encoded)
    with generation.open_reader() as (snapshot, _):
        reader = EngineeringSource(snapshot)
        demand = list(source_options(reader, "order"))[-1]
        selection = DispatchSelection(
            generation_id=generation.generation_id,
            policy_revision="1",
            demand_id=demand.demand_id,
            part_number=demand.part_number,
            quantity=quantity,
            build_on=date(2026, 10, 16),
            required_on=date(2026, 10, 18),
        )
        return capture_source(reader, selection, generation.captured_at)


def claim(source, key=1, *, finish=None, status="awaiting_approval", shipment=None):
    from decimal import Decimal

    return {
        "job_id": f"WO-{key:016X}",
        "quantity": Decimal(source.quantity),
        "generation_id": source.generation_id,
        "demand_id": source.demand.demand_id,
        "demand": source.demand.model_dump(mode="json"),
        "unit": source.unit,
        "captured_at": source.captured_at,
        "shipment": shipment.model_dump(mode="json") if shipment else None,
        "status": status if finish is not None else "active",
        "finished_at": at(finish).isoformat() if finish is not None else None,
    }


def review(source, *claims):
    from book_builder.service.api_contract import ServiceContext
    from book_builder.service.dispatch_repository import preview
    from tests.test_source_generation import INSTANCE, SID

    class Claims:
        def execute(self, sql, params):
            assert "sales_order" in sql and "dispatch_current" in sql
            assert params == (source.part_number, source.demand.sales_order)
            return claims

    return preview(Claims(), ServiceContext(instance_id=INSTANCE, actor_sid=SID), source)


def test_reconcile_stops_a_second_release_when_a_duplicate_sibling_closes(tmp_path):
    second = order_source(tmp_path, "a", "10", duplicate=True)
    survivor = order_source(tmp_path, "b", "10", minute=40)
    assert second.demand.demand_id.endswith(":2") and survivor.demand.demand_id.endswith(":1")
    assert review(second).already_released == "0"
    with pytest.raises(DispatchConflict, match="dispatch_demand"):
        review(second, claim(second))
    # Two occurrences are separately selectable in that exact capture.
    first = second.model_copy(
        update={"demand": second.demand.model_copy(update={"demand_id": survivor.demand.demand_id})}
    )
    assert review(first, claim(second)).already_released == "0"
    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
        review(survivor, claim(second))
    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
        review(second, claim(survivor))


def test_reconcile_proves_completed_shipments_once_and_keeps_unshipped_releases_open(tmp_path):
    initial = order_source(tmp_path, "a", "3")
    done = claim(initial, finish=15)
    assert review(initial, done).already_released == "3"
    with pytest.raises(DispatchConflict, match="dispatch_demand"):
        review(initial.model_copy(update={"quantity": "8"}), done)
    remaining = order_source(tmp_path, "b", "7", shipped=3, minute=30)
    confirmed = review(remaining, done)
    assert confirmed.already_released == "0"
    assert confirmed.shipment.quantity == "3" and confirmed.shipment.job_ids == (done["job_id"],)
    assert confirmed.preview_id != review(remaining).preview_id
    assert confirmed.preview_id != review(remaining, claim(initial, 2, finish=15)).preview_id
    with pytest.raises(DispatchConflict, match="dispatch_demand"):
        review(remaining, done, claim(remaining, 2, shipment=confirmed.shipment))
    working = claim(initial.model_copy(update={"quantity": "2"}), 3)
    with pytest.raises(DispatchConflict, match="dispatch_demand"):
        review(remaining, done, working)
    partial = remaining.model_copy(update={"quantity": "5"})
    assert review(partial, done, working).already_released == "2"
    second = claim(partial, 4, shipment=confirmed.shipment, finish=50, status="approved")
    next_source = order_source(tmp_path, "c", "2", shipped=8, minute=60)
    new_match = review(next_source, done, second)
    assert new_match.shipment.quantity == "5" and new_match.shipment.job_ids == (second["job_id"],)
    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
        review(next_source, done | {"status": "correction_review"}, second)


def test_reconcile_never_credits_a_partial_or_unexplained_shipment_or_edited_identity(tmp_path):
    original = order_source(tmp_path, "a", "3", shipped=2)
    later = order_source(tmp_path, "b", "1", shipped=5, minute=30)
    done = claim(original, finish=15)
    # Only the increase since release can settle the claim.
    assert review(later, done).shipment.quantity == "3"
    for uncertain in (
        claim(original),
        claim(original, finish=31),
        claim(original, finish=20, status="correction_review"),
        done | {"demand": {"quantity": "8"}},
        done | {"unit": "FT"},
    ):
        with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
            review(later, uncertain)
    for key, change in (
        ("c", {"shipped": 4}),
        ("d", {"shipped": 6}),
        ("e", {"shipped": 1}),
        ("f", {"ordered": 7, "shipped": 2}),
        ("1", {"serial": "CHANGED", "shipped": 2}),
    ):
        with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
            review(order_source(tmp_path, key, "1", minute=30, **change), done)
    # Multiple finished jobs compete for the same shipment. Do not choose a subset.
    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
        review(later, done, claim(original, 2, finish=10))
    with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
        review(later, done, claim(original, 2, finish=10, status="correction_review"))


def test_linked_clocks_use_one_read_time_for_active_and_waiting_work_without_leaking_people(tmp_path):
    from book_builder.service.dispatch_domain import WorkLedger
    from book_builder.service.dispatch_links import released_jobs_for_system
    from book_builder.service.dispatch_values import DispatchSnapshot

    source = order_source(tmp_path, "a", "3")
    snap = DispatchSnapshot(
        source=source, route=route(), released_by=employee(1001), employees=(employee(1002), employee(1003))
    )
    active = WorkLedger("3", route(), at(0))
    act(active, 1002, 2, "start", operation_id=1, phase="setup")
    act(active, 1003, 4, "start", operation_id=1)
    waiting = WorkLedger("3", route(), at(0))
    work = {"WO-0000000000000001": active, "WO-0000000000000002": waiting}

    class Projection:
        clock_reads = 0
        journal_reads = 0

        def execute(self, sql, params=()):
            if "clock_timestamp()" in sql:
                self.clock_reads += 1
                return self
            if "dispatch_events" in sql:
                self.journal_reads += 1
                assert set(params[0]).issubset(work)
                events = [
                    {
                        "job_id": key,
                        "version": int(event.version),
                        "actor_sid": event.actor.sid,
                        "actor_name": event.actor.name,
                        "occurred_at": event.at,
                        "action": event.action.model_dump(mode="json"),
                    }
                    for key, ledger in work.items()
                    for event in ledger.events
                ]
                # Another request committed after selecting dispatch_current.
                return [*events, {"job_id": next(iter(work)), "version": active.version + 1}]
            assert "dispatch_current" in sql
            return [
                {
                    "job_id": key,
                    "version": ledger.version,
                    "released_at": at(0),
                    "snapshot": snap.model_dump(mode="json"),
                    "progress": ledger.progress(at(4)).model_dump(mode="json"),
                    "active_sids": sorted(ledger.active),
                    "assigned_sids": sorted(ledger.assigned),
                }
                for key, ledger in work.items()
            ]

        def fetchone(self):
            return {"at": at(14)}

    db = Projection()
    jobs = released_jobs_for_system(db)
    assert db.clock_reads == db.journal_reads == 1
    for job, ledger in zip(jobs, work.values(), strict=True):
        expected = ledger.progress(at(14))
        assert all(job[field] == value for field, value in expected.timing.model_dump().items())
        assert job["operations"][0]["labor_seconds"] == expected.operations[0].labor_seconds
        assert "Worker" not in str(job) and "S-1-" not in str(job)
    assert (jobs[0]["active_seconds"], jobs[0]["labor_seconds"], jobs[1]["waiting_seconds"]) == (720, 1320, 840)


def test_release_rechecks_the_supervisors_confirmation_and_saves_job_ids_on_the_snapshot(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from uuid import uuid4

    from book_builder.service import dispatch_repository as journal
    from book_builder.service.dispatch_values import DispatchRelease
    from book_builder.service.store import Actor

    first = order_source(tmp_path, "a", "3")
    source = order_source(tmp_path, "b", "7", shipped=3, minute=30)
    earlier = claim(first, finish=10)
    checked = review(source, earlier)
    command = DispatchRelease(
        expected_context=checked.context,
        selection=DispatchSelection(
            generation_id=source.generation_id,
            policy_revision=source.policy_revision,
            demand_id=source.demand.demand_id,
            part_number=source.part_number,
            quantity=source.quantity,
            build_on=source.build_on,
            required_on=source.required_on,
        ),
        preview_id=checked.preview_id,
        route=route(),
    )
    identity = journal.WriteIdentity(Actor(employee(1001).sid, uuid4()), uuid4(), "f" * 64)
    saved = []

    def execute(sql, params):
        if "dispatch_current" in sql:
            return [earlier]
        assert sql.startswith("INSERT INTO companion_service.dispatch_")
        saved.append(params)

    db = SimpleNamespace(execute=execute)
    monkeypatch.setattr(journal, "employee", lambda db, sid: employee(1001))
    monkeypatch.setattr(journal, "employees", lambda db: (employee(1002), employee(1003)))
    monkeypatch.setattr(journal, "clock", lambda db: at(35))
    for ids in ((), ("WO-AAAAAAAAAAAAAAAA",)):
        with pytest.raises(DispatchConflict, match="dispatch_reconcile"):
            journal.release(
                db, checked.context, identity, command.model_copy(update={"confirmed_shipments": ids}), source
            )
    assert not saved
    confirmed = command.model_copy(update={"confirmed_shipments": checked.shipment.job_ids})
    journal.release(db, checked.context, identity, confirmed, source)
    snapshot = saved[0][-1].obj
    assert snapshot["shipment"] == {"quantity": "3", "job_ids": [earlier["job_id"]]}
    assert snapshot["released_by"] == employee(1001).model_dump()
    assert len(saved) == 2


def test_reassignment_conceals_an_owned_receipt_just_like_a_missing_command_and_prevents_replay():
    from types import SimpleNamespace
    from uuid import uuid4

    from book_builder.service.api_contract import DocumentNotFound
    from book_builder.service.dispatch_repository import load_job, receipt

    worker = employee(1002)
    context = SimpleNamespace(actor_sid=worker.sid)
    job = "WO-0123456789ABCDEF"
    key = uuid4()

    class Reassigned:
        def execute(self, sql, params):
            assert "dispatch_current" in sql
            if "dispatch_events" in sql:
                assert params == (worker.sid, key)
                assert "c.assigned_sids" in sql
            else:
                assert params == (job,)
            return self

        def fetchone(self):
            return {"job_id": job, "assigned_sids": [employee(1003).sid], "version": 4}

    db = Reassigned()
    for digest in (None, "a" * 64):
        with pytest.raises(DocumentNotFound):
            receipt(db, context, key, False, digest)
    with pytest.raises(DocumentNotFound):
        load_job(db, job, worker.sid, False, expected_version="2")

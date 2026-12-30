"""Synthetic worker scenarios for the isolated Pick Lists journal and area sheet."""

from decimal import Decimal

import pytest

from book_builder.service.picking_domain import Item, PickConflict, PickLedger, pick_sheet
from book_builder.service.picking_values import PickAction, PickJob, PickRecord


def job(key="WO-1", required="4", quantity="2"):
    return PickJob(
        job_id=key,
        part_number="LIFT",
        revision="B",
        quantity=quantity,
        required_on="2026-12-28",
        released_at="2026-12-24T12:00:00Z",
        completed_at=None,
        components=({"line_id": "010", "part_number": "CLIP", "quantity": required, "unit": "EA"},),
    )


def items(stores="6", paint="0"):
    return {
        "CLIP": Item("Retaining clip", "EA", "A-12", Decimal(stores), Decimal(paint)),
        "LIFT": Item("Lift", "EA", "F-1", Decimal(0), Decimal(0)),
    }


def test_a_bin_visit_splits_six_across_two_jobs_and_shows_the_uncovered_two_once():
    rows = pick_sheet([job("WO-2"), job()], items(), []).rows
    assert [(r.area, r.bin, r.job_id, r.line_id, r.suggested, r.short) for r in rows] == [
        ("STORES", "A-12", "WO-1", "010", "4", "0"),
        ("STORES", "A-12", "WO-2", "010", "2", "2"),
    ]
    assert rows[1].remaining == "4" and rows[1].unit == "EA"


def move(history, action, *, demand=None, stock=None, **fields):
    demand = demand or job(required="10")
    ledger = PickLedger([demand], stock or items(), history)
    change = ledger.propose(demand.job_id, PickAction(action=action, **fields))
    history.append(
        PickRecord(
            revision=str(len(history) + 1),
            actor="Worker",
            recorded_at="2026-12-24T12:00:01Z",
            generation_id="a" * 64,
            movement=change,
        )
    )
    return pick_sheet([demand], stock or items(), history)


def test_shift_handoff_gathers_once_then_stages_part_of_the_hold_and_issues_only_staged_material():
    history = []
    demand = job(required="5")
    first = move(history, "gather", area="STORES", line_id="010", quantity="3", lot="L5", demand=demand)
    row = first.rows[0]
    assert (row.free, row.gathered, row.remaining, row.issued, row.suggested) == ("3", "3", "2", "0", "2")
    second = move(history, "stage", reference="1", quantity="2", demand=demand)
    row = second.rows[0]
    assert (row.free, row.gathered, row.staged, row.wip, row.remaining) == ("3", "1", "2", "0", "2")
    third = move(history, "issue", reference="2", quantity="1", demand=demand)
    row = third.rows[0]
    assert (row.free, row.gathered, row.staged, row.wip, row.remaining) == ("3", "1", "1", "1", "2")
    assert third.history[0].movement.lot == "L5"
    assert third.history[0].movement.reference == "2"
    assert third.history[0].movement.area == "STORES"


def issued():
    events = []
    move(events, "gather", area="STORES", line_id="010", quantity="6")
    move(events, "stage", reference="1", quantity="6")
    move(events, "issue", reference="2", quantity="6")
    return events


def test_six_issued_and_one_returned_on_a_job_for_ten_reopens_five_and_follows_the_exact_issue():
    history = issued()
    with pytest.raises(PickConflict, match="pick_reference"):
        move(history, "return", reference="2", quantity="1", reason="Unused")
    sheet = move(history, "return", reference="3", quantity="1", reason="Unused")
    row = sheet.rows[0]
    assert (row.issued, row.returned, row.wip, row.remaining) == ("6", "1", "5", "5")
    assert (row.free, row.suggested, row.short) == ("1", "1", "4")
    assert sheet.history[0].movement.reference == "3"
    assert sheet.history[1].open_quantity == "5"
    with pytest.raises(PickConflict, match="pick_reference"):
        move(history, "return", reference="3", quantity="6", reason="Excess")
    scrap = move(history, "scrap", reference="3", quantity="2", reason="Damaged at press")
    row = scrap.rows[0]
    assert (row.scrapped, row.wip, row.remaining, row.free) == ("2", "3", "7", "1")
    move(history, "gather", area="STORES", quantity="1", line_id="010")
    restored = move(history, "put_back", reference="6", quantity="1", reason="Wrong kit")
    assert restored.rows[0].free == "1" and restored.rows[0].remaining == "7"


def test_partial_then_final_receipt_consumes_work_in_progress_and_splits_charges_without_losing_a_cent():
    events = []
    demand = job(required="6", quantity="3")

    def record(action, **fields):
        return move(events, action, demand=demand, **fields)

    record("gather", area="STORES", line_id="010", quantity="6")
    record("stage", reference="1", quantity="6")
    record("issue", reference="2", quantity="2", unit_cost="1.25")
    costs = record("charge", amount="10.00", charge_type="overhead", reason="Machine setup")
    assert costs.jobs[0].wip_value == "12.5"
    with pytest.raises(PickConflict, match="pick_wip"):
        record("output", quantity="2", area="STORES")
    partial = record("output", quantity="1", area="STORES")
    assert partial.history[0].movement.stock_change == "1"
    assert partial.history[0].movement.uses[0].reference == "3"
    assert (partial.rows[0].wip, partial.rows[0].remaining, partial.rows[0].staged) == ("0", "0", "4")
    progress = partial.jobs[0]
    assert (progress.finished, progress.remaining_output, progress.wip_value, progress.output_value) == (
        "1",
        "2",
        "6.67",
        "5.83",
    )
    with pytest.raises(PickConflict, match="pick_reference"):
        record("return", quantity="1", reference="3", reason="Already fitted")
    with pytest.raises(PickConflict, match="pick_output"):
        record("final", quantity="1", area="STORES")
    record("issue", reference="2", quantity="4", unit_cost="2")
    done = record("final", quantity="2", area="AREA2")
    assert done.history[0].movement.area == "AREA2"
    assert (done.jobs[0].finished, done.jobs[0].output_value, done.jobs[0].wip_value) == ("3", "20.5", "0")
    assert (done.rows[0].wip, done.rows[0].remaining, done.rows[0].consumed) == ("0", "0", "6")
    with pytest.raises(PickConflict, match="pick_output"):
        record("final", quantity="1", area="STORES")


def test_supervisor_reversal_preserves_the_original_issue_and_reopens_staged_material_in_order():
    history = issued()
    move(history, "return", reference="3", quantity="1", reason="Unused")
    with pytest.raises(PickConflict, match="pick_reversal"):
        move(history, "reverse", reference="3", reason="Count wrong")
    restored = move(history, "reverse", reference="4", reason="Return was entered twice")
    assert restored.rows[0].wip == "6" and restored.rows[0].free == "0"
    assert restored.history[0].movement.stock_change == "-1"
    assert restored.history[1].reversed_by == "5" and restored.history[1].movement.reason == "Unused"
    corrected = move(history, "reverse", reference="3", reason="Count wrong")
    assert corrected.rows[0].wip == "0" and corrected.rows[0].staged == "6"
    assert corrected.rows[0].free == "0"
    with pytest.raises(PickConflict, match="pick_reversal"):
        move(history, "reverse", reference="3", reason="Again")
    assert move(history, "issue", reference="2", quantity="4").rows[0].wip == "4"


def test_physical_ticket_and_serial_cannot_be_scanned_twice_or_divided_between_receipts():
    events = []
    move(events, "gather", line_id="010", area="STORES", quantity="1", lot="lot5", serial="s1", scan_id="tick-7")
    with pytest.raises(PickConflict, match="pick_scan"):
        move(events, "gather", line_id="010", area="STORES", quantity="1", serial="S2", scan_id="TICK-7")
    with pytest.raises(PickConflict, match="pick_serial"):
        move(events, "gather", line_id="010", area="STORES", quantity="1", serial="S1")
    with pytest.raises(PickConflict, match="pick_serial"):
        move(events, "stage", reference="1", quantity="0.5")
    move(events, "stage", reference="1", quantity="1")
    issued_one = move(events, "issue", reference="2", quantity="1")
    assert issued_one.history[0].movement.serial == "S1"
    assert issued_one.rows[0].trace == ("Lot lot5 / Serial S1 / #3 · 1 EA",)
    move(events, "return", reference="3", quantity="1", reason="Wrong tray")
    assert (
        move(events, "gather", line_id="010", area="STORES", quantity="1", serial="S1", lot="lot5").rows[0].remaining
        == "9"
    )


def test_existing_work_order_uses_only_the_sealed_direct_bom_and_inventory_areas_without_releasing(tmp_path):
    from datetime import date

    from book_builder.service.picking_source import manual_jobs, stock_items
    from book_builder.service.picking_values import PickTicket
    from tests.test_source_generation import prepare, source_files

    raw = source_files(
        tmp_path / "original",
        stock=5,
        extra_parts=[dict(PARTNO="WIRE", PART_ASSY="P", UNIT="FT", POUNIT="ROLL", PORATIO=50, AREA2QTY=1.25)],
        extra_bom_lines=[
            dict(BOMNO="UTLN-TEST", PARTNO="WIRE", ITEMNO="002", QTY=0.75),
            dict(BOMNO="UTLN-TEST", PARTNO="COMP", ITEMNO="003", QTY=-2),
            dict(BOMNO="COMP", PARTNO="WIRE", ITEMNO="004", QTY=20),
        ],
    )
    capture = prepare(tmp_path / "sealed", raw)
    with capture.open_reader() as (reader, _):
        ticket = PickTicket(work_order="Paper 18", part_number="UTLN-TEST", quantity=2)
        jobs = manual_jobs(reader, [ticket], date(2026, 12, 24))
        inventory = stock_items(reader, jobs)
        ledger = PickLedger(jobs, inventory, [])
        first = ledger.sheet()
        assert [(r.job_id, r.part_number, r.required, r.unit, r.area, r.suggested, r.short) for r in first.rows] == [
            ("Paper 18", "COMP", "16", "EA", "STORES", "5", "11"),
            ("Paper 18", "WIRE", "1.5", "FT", "AREA2", "1.25", "0.25"),
        ]
        assert first == ledger.sheet()
        assert first.jobs[0].released_at is None
        with pytest.raises(PickConflict, match="stale_pick"):
            ledger.propose("Paper 18", PickAction(action="gather", line_id="001", area="STORES", quantity="1"))
    assert raw == {path.name: path.read_bytes() for path in (tmp_path / "original").iterdir()}


def test_picking_contract_has_read_only_paper_and_dispatch_queries_and_one_command_boundary():
    from book_builder.bridge_assertions import Rejected
    from book_builder.service.admission import CONTRACT, ServiceRequest
    from book_builder.service.api import openapi

    api = openapi()
    schemas = api["components"]["schemas"]
    link = schemas["PickProgress"]["properties"]["can_open_work"]
    assert link["type"] == "boolean" and link["default"] is False
    for name in ("PickHeader", "PickCommand", "PickSheetQuery"):
        assert "can_open_work" not in schemas[name]["properties"]
    paths = api["paths"]
    for route in ("/picking/jobs", "/picking/sheet", "/picking/command"):
        is_write = route.endswith("command")
        names = [p["name"] for p in paths[route]["post"]["parameters"]]
        assert ("X-PCMRP-Command-Id" in names) == is_write
        command = "149da5ea-cd6b-4983-aec4-158ead042288"
        fields = ("POST", route, b"{}", "application/json", CONTRACT, "")
        ServiceRequest(*fields, command if is_write else "").validate()
        with pytest.raises(Rejected):
            ServiceRequest(*fields, "" if is_write else command).validate()


def test_area_split_keeps_signed_stock_separate_and_rejects_overpicks_wrong_units_and_changed_demand():
    demand = job(required="5")
    stock = items("1.5", "2")
    route = pick_sheet([demand], stock, [])
    assert [(r.area, r.suggested, r.short) for r in route.rows] == [("STORES", "1.5", "0"), ("AREA2", "2", "1.5")]
    with pytest.raises(PickConflict, match="pick_short"):
        move([], "gather", demand=demand, stock=stock, area="STORES", line_id="010", quantity="2")
    with pytest.raises(PickConflict, match="pick_short"):
        move([], "gather", demand=demand, stock=items("8"), area="STORES", line_id="010", quantity="6")
    events = []
    move(events, "gather", demand=demand, stock=stock, area="AREA2", line_id="010", quantity="2")
    with pytest.raises(PickConflict, match="stale_pick"):
        move(events, "stage", demand=job(required="6"), reference="1", quantity="2")
    changed = items()
    changed["CLIP"] = Item("Case of clips", "BOX", "A-12", Decimal(10), Decimal(0))
    with pytest.raises(PickConflict, match="pick_unit"):
        move([], "gather", stock=changed, line_id="010", area="STORES", quantity="1")
    problem = pick_sheet([demand], changed, events).rows[0]
    assert problem.problem and problem.suggested == "0"
    assert pick_sheet([demand], items("-1", "2"), []).rows[0].suggested == "2"
    with pytest.raises(PickConflict, match="pick_unit"):
        move(events, "reverse", stock=changed, demand=demand, reference="1", reason="Unit changed")


def test_receivable_balance_needs_issued_material_and_spent_output_cannot_be_reversed():
    root = job(required="4", quantity="2")
    downstream = PickJob(
        job_id="W-2",
        part_number="TRUCK",
        revision="A",
        quantity="1",
        required_on=None,
        released_at="2026-12-24T12:01:00Z",
        completed_at=None,
        components=({"line_id": "02", "part_number": "LIFT", "quantity": "2", "unit": "EA"},),
    )
    stock = items("4") | {"TRUCK": Item("Truck", "EA", "N-1", Decimal(0), Decimal(0))}
    history = []

    def record(job_id, action, **values):
        ledger = PickLedger([root, downstream], stock, history)
        entry = ledger.propose(job_id, PickAction(action=action, **values))
        history.append(
            PickRecord(
                revision=str(len(history) + 1),
                actor="Worker",
                recorded_at="2026-12-24T12:00:00Z",
                generation_id="f" * 64,
                movement=entry,
            )
        )
        return pick_sheet([root, downstream], stock, history)

    record("WO-1", "gather", quantity="4", line_id="010", area="STORES")
    staged = record("WO-1", "stage", quantity="4", reference="1")
    assert staged.jobs[0].receivable == "0"
    partial = record("WO-1", "issue", quantity="2", reference="2")
    assert partial.jobs[0].receivable == "1"
    assert record("WO-1", "issue", quantity="2", reference="2").jobs[0].receivable == "2"
    done = record("WO-1", "final", quantity="2", area="AREA2")
    downstream_line = next(row for row in done.rows if row.job_id == "W-2")
    assert (downstream_line.area, downstream_line.free, downstream_line.suggested) == ("AREA2", "2", "2")
    record("W-2", "gather", quantity="1", line_id="02", area="AREA2")
    with pytest.raises(PickConflict, match="pick_short"):
        record("WO-1", "reverse", reference="5", reason="Output count wrong")
    record("W-2", "put_back", quantity="1", reference="6", reason="Count check")
    restored = record("WO-1", "reverse", reference="5", reason="Output count wrong")
    assert restored.jobs[0].finished == "0" and restored.jobs[0].receivable == "2"
    assert next(row for row in restored.rows if row.job_id == "W-2").short == "2"


def test_a_changed_unit_on_an_open_hold_blocks_the_balance_for_other_selected_jobs():
    history = []
    first = job("WO-1")
    move(history, "gather", demand=first, area="STORES", line_id="010", quantity="2")
    second = job("WO-2")
    boxed = second.model_copy(update={"components": (second.components[0].model_copy(update={"unit": "BOX"}),)})
    stock = items()
    stock["CLIP"] = Item("Case of clips", "BOX", "A-12", Decimal(9), Decimal(0))
    ledger = PickLedger([first, boxed], stock, history)
    blocked = next(row for row in ledger.sheet().rows if row.job_id == "WO-2")
    assert blocked.problem and blocked.suggested == "0" and blocked.free == ""
    with pytest.raises(PickConflict, match="pick_unit"):
        ledger.propose("WO-2", PickAction(action="gather", line_id="010", quantity="1", area="STORES"))


def test_dispatch_projection_accepts_staff_progress_without_including_it_in_material_identity(monkeypatch):
    from book_builder.service import picking
    from book_builder.service.picking_domain import job_digest

    demand = job()
    raw = demand.model_dump(mode="json") | {
        "unit": "EA",
        "demand_id": "manual:1",
        "version": "2",
        "policy_revision": "1",
        "generation_id": "c" * 64,
        "bom_fingerprint": "b" * 64,
        "routing_revision": "01",
        "status": "released",
        "operations": [{"work_center": "Bench 8", "labor_seconds": 0}],
        "sales_order": None,
    }
    monkeypatch.setattr(picking, "_dispatch", lambda *_: [raw])
    (first,) = picking._released(None, None, (raw["job_id"],))
    assert first.released_unit == "EA" and first.components == demand.components
    raw.update(version="3", status="approved", completed_at="2026-12-25T02:30:00Z")
    raw["operations"][0]["labor_seconds"] = 360
    (later,) = picking._released(None, None, (raw["job_id"],))
    assert job_digest(later) == job_digest(first)
    assert "Bench 8" not in later.model_dump_json()
    stock = items()
    stock["LIFT"] = Item("Lift", "BOX", "F-1", Decimal(0), Decimal(0))
    ledger = PickLedger([first], stock, [])
    assert ledger.sheet().jobs[0].problem and ledger.sheet().rows[0].suggested == "0"
    with pytest.raises(PickConflict, match="pick_unit"):
        ledger.propose(first.job_id, PickAction(action="gather", line_id="010", quantity="1", area="STORES"))


def test_unrounded_dispatch_quantity_is_visible_and_never_silently_rounded_for_an_issue():
    demand = job(required="0.1234567")
    ledger = PickLedger([demand], items(), [])
    row = ledger.sheet().rows[0]
    assert row.required == "0.1234567" and row.suggested == "0" and row.problem
    with pytest.raises(PickConflict, match="pick_unit"):
        ledger.propose(demand.job_id, PickAction(action="gather", line_id="010", quantity="0.1", area="STORES"))


def test_one_bin_trip_records_four_and_two_then_a_second_shift_sees_only_two_still_short():
    jobs = [job("WO-2"), job("WO-1")]
    history = []
    for job_id, action, quantity, fields in (
        ("WO-1", "gather", "4", {"area": "STORES", "line_id": "010", "scan_id": "kit1"}),
        ("WO-2", "gather", "2", {"area": "STORES", "line_id": "010", "scan_id": "kit2"}),
        ("WO-1", "stage", "4", {"reference": "1"}),
        ("WO-2", "stage", "2", {"reference": "2"}),
    ):
        posting = PickLedger(jobs, items(), history).propose(
            job_id, PickAction(action=action, quantity=quantity, **fields)
        )
        history.append(
            PickRecord(
                revision=str(len(history) + 1),
                actor="First shift",
                recorded_at="2026-12-24T12:00:00Z",
                generation_id="d" * 64,
                movement=posting,
            )
        )
    original = tuple(history)
    second_shift = pick_sheet(jobs, items(), history)
    assert [(r.job_id, r.free, r.staged, r.issued, r.remaining, r.short) for r in second_shift.rows] == [
        ("WO-1", "0", "4", "0", "0", "0"),
        ("WO-2", "0", "2", "0", "2", "2"),
    ]
    assert pick_sheet(jobs, items(), history) == second_shift and tuple(history) == original
    assert sum(Decimal(event.movement.stock_change) for event in history) == Decimal(-6)
    assert [event.movement.reference for event in second_shift.history[:2]] == ["2", "1"]


def test_journal_replays_all_rows_beyond_12000_and_reverses_an_off_page_issue():
    import json
    from datetime import UTC, datetime

    from book_builder.service.picking_repository import read_ledger

    demand = job(required="4")
    start = []
    move(start, "gather", demand=demand, quantity="4", area="STORES", line_id="010", scan_id="FIRST")
    move(start, "stage", demand=demand, quantity="4", reference="1")
    move(start, "issue", demand=demand, quantity="4", reference="2", unit_cost="1.25")
    move(start, "charge", demand=demand, amount="10.00", charge_type="labor", reason="Setup")
    first = [entry.movement.model_dump(mode="json") for entry in start]
    charge = first[-1]
    appended = []
    batches = []

    class Rows:
        def __init__(self, values):
            self.values = values

        def fetchall(self):
            return self.values

    def row(index):
        # Keep one old issue and one active charge, then 5,998 corrected charge pairs.
        if index <= 4:
            movement = first[index - 1]
        elif index > 12000:
            movement = appended[index - 12001]
        elif index % 2:
            movement = charge
        else:
            movement = charge | {"action": "reverse", "reference": str(index - 1), "reason": "Duplicate"}
        return dict(
            revision=index,
            actor_sid="Worker",
            recorded_at=datetime(2026, 12, 24, tzinfo=UTC),
            generation_id="d" * 64,
            movement=json.dumps(movement),
        )

    class Journal:
        def execute(self, sql, values):
            if "SUM(stock_change)" in sql:
                return Rows([])
            assert "ORDER BY revision" in sql
            keys, after, limit = values
            assert keys == ["WO-1"] and "revision>%s" in sql and 0 < limit <= 1024
            batches.append(after)
            return Rows([row(n) for n in range(after + 1, min(12000 + len(appended), after + limit) + 1)])

    def read():
        return read_ledger(Journal(), [demand], items())

    ledger = read()
    assert ledger.sheet().jobs[0].wip_value == "15"
    posting = ledger.propose("WO-1", PickAction(action="reverse", reference="4", reason="Wrong setup"))
    appended.append(posting.model_dump(mode="json"))
    del ledger
    ledger = read()
    sheet = ledger.sheet()
    assert sheet.jobs[0].wip_value == "5"
    assert (sheet.rows[0].free, sheet.rows[0].wip) == ("2", "4")
    assert len(sheet.history) == 25 and sheet.history[0].revision == "12001"
    assert sheet.journal.total == 12001 and sheet.journal.pages == 481
    oldest = ledger.sheet(page=481)
    assert [e.revision for e in oldest.history] == ["1"]
    assert ledger.sheet(page=480).history[-1].revision == "2"
    assert ledger.sheet(page=480).history[-3].reversed_by == "12001"
    assert [e.revision for e in ledger.sheet(view="open").history] == ["3"]
    assert [e.revision for e in ledger.sheet(view="reversible").history] == ["3"]
    with pytest.raises(PickConflict, match="pick_scan"):
        ledger.propose(
            "WO-1", PickAction(action="return", quantity="1", reference="3", reason="Unused", scan_id="first")
        )
    appended.append(
        ledger.propose("WO-1", PickAction(action="reverse", reference="3", reason="Recount")).model_dump(mode="json")
    )
    del ledger
    restored = read().sheet()
    assert (restored.rows[0].free, restored.rows[0].staged, restored.rows[0].wip) == ("2", "4", "0")
    assert restored.jobs[0].wip_value == "0"
    assert batches.count(0) == 3 and max(batches) >= 11000


def test_bounded_trace_and_receipt_links_keep_full_stock_and_wip_after_reversal():
    demand = job(required="53", quantity="1")
    stock = items("53")
    history = []
    for n in range(53):
        for action, values in (
            ("gather", {"lot": "LOT-" + str(n), "line_id": "010", "area": "STORES"}),
            ("stage", {"reference": str(n * 3 + 1)}),
            ("issue", {"reference": str(n * 3 + 2), "unit_cost": "1.25"}),
        ):
            entry = PickLedger([demand], stock, history).propose(
                demand.job_id, PickAction(action=action, quantity="1", **values)
            )
            history.append(
                PickRecord(
                    revision=str(len(history) + 1),
                    actor="Worker",
                    generation_id="b" * 64,
                    recorded_at="2026-12-24T10:00:00Z",
                    movement=entry,
                )
            )
    ledger = PickLedger([demand], stock, history)
    sheet = ledger.sheet()
    assert (len(sheet.rows[0].trace), sheet.rows[0].trace_extra) == (25, 28)
    assert sheet.rows[0].wip == "53" and sheet.jobs[0].wip_value == "66.25"
    held = [entry for page in (1, 2, 3) for entry in ledger.sheet(view="open", page=page).history]
    assert len(held) == 53 and held[-1].movement.lot == "LOT-0"
    final = move(history, "final", quantity="1", area="STORES", demand=demand, stock=stock)
    assert len(history[-1].movement.uses) == 53 and final.history[0].links_pages == 3
    assert len(final.history[0].movement.uses) == 25 and final.jobs[0].output_value == "66.25"
    ledger = PickLedger([demand], stock, history)
    links = [
        link
        for page in (1, 2, 3)
        for link in ledger.sheet(links_revision="160", links_page=page).history[0].movement.uses
    ]
    assert tuple(links) == history[-1].movement.uses
    with pytest.raises(PickConflict, match="stale_pick"):
        ledger.sheet(links_revision="160", links_page=4)
    with pytest.raises(PickConflict, match="stale_pick"):
        ledger.sheet(page=2, links_revision="160", links_page=2)
    with pytest.raises(PickConflict, match="stale_pick"):
        ledger.sheet(page=8)
    restored = move(history, "reverse", reference="160", reason="Counts wrong", demand=demand, stock=stock)
    assert restored.jobs[0].wip_value == "66.25" and restored.jobs[0].output_value == "0"
    assert restored.rows[0].wip == "53" and restored.rows[0].free == "0"


def test_page_controls_are_bound_to_a_revision_and_unavailable_on_paper():
    from pydantic import ValidationError

    from book_builder.service.picking_values import PickSheetQuery

    args = {
        "expected_context": {"actor_sid": "S-1-5-21-1-2-3-1001", "instance_id": "11111111-1111-4111-8111-111111111111"}
    }
    journal = {"revision": "12001", "page": 481, "view": "all"}
    assert PickSheetQuery(**args, job_ids=("WO-1",), journal=journal).journal.page == 481
    for invalid in (
        {"page": 2},
        {"revision": "12001", "page": 0},
        journal | {"links_page": 2},
        journal | {"view": "unknown"},
    ):
        with pytest.raises(ValidationError):
            PickSheetQuery(**args, job_ids=("WO-1",), journal=invalid)
    with pytest.raises(ValidationError):
        PickSheetQuery(
            **args, work_orders=({"work_order": "17", "part_number": "LIFT", "quantity": 1},), journal=journal
        )


def test_sheet_size_check_matches_the_service_ascii_wire_for_multibyte_lot_labels(monkeypatch):
    import json

    from book_builder.service import picking
    from book_builder.service.api_contract import ServiceContext
    from book_builder.service.source_check import SourceCheck

    plan = move([], "gather", quantity="1", area="STORES", line_id="010", lot="製造部品" * 50)
    metadata = dict(
        contract="companion-v1",
        revision="1",
        generation_id="e" * 64,
        context=ServiceContext(instance_id="11111111-1111-4111-8111-111111111111", actor_sid="S-1-5-21-1-2-3-1001"),
        source_check=SourceCheck(
            outcome="published",
            overdue=False,
            checked_at="2026-12-24T12:00:00Z",
            last_success_at="2026-12-24T12:00:00Z",
        ),
        business_date="2026-12-24",
        can_record=True,
        can_supervise=True,
        plan=plan,
    )
    sheet = picking._sheet_response(**metadata)
    size = len(json.dumps(sheet.model_dump(mode="json"), separators=(",", ":"), allow_nan=False))
    assert size > len(sheet.model_dump_json().encode())
    monkeypatch.setattr(picking, "MAX_SHEET_BYTES", size)
    assert picking._sheet_response(**metadata) == sheet
    # Presentation labels are optional. A rename must never lock an existing sheet or prevent a return.
    names = {event.actor: "長い名前" * 20 for event in plan.history}
    assert names and picking._sheet_response(**metadata, names=names) == sheet
    monkeypatch.setattr(picking, "MAX_SHEET_BYTES", size - 1)
    with pytest.raises(PickConflict, match="pick_limit"):
        picking._sheet_response(**metadata)


def test_pick_links_use_current_dispatch_assignment_or_supervision_and_hide_crew(monkeypatch):
    from types import SimpleNamespace

    from book_builder.service import picking
    from book_builder.service.store import Forbidden

    assigned = SimpleNamespace(sid="S-1-5-21-1-2-3-1001")
    other = SimpleNamespace(sid="S-1-5-21-1-2-3-1002")
    supervisor = SimpleNamespace(sid="S-1-5-21-1-2-3-1003")
    plan = pick_sheet([job("WO-1"), job("WO-2")], items(), [])
    assert all(not entry.can_open_work for entry in plan.jobs)
    calls = []
    active = True

    def guard(connection, actor, system):
        assert system == "dispatch"
        if not active:
            raise Forbidden
        return "Operator"

    def grants(connection, actor, role):
        assert role == "Operator"
        return SimpleNamespace(
            enabled=["dispatch", "picking"], supervised=["dispatch" if actor is supervisor else "picking"]
        )

    def select(sql, params):
        assert "ANY(assigned_sids)" in sql and "dispatch_current" in sql
        sid, keys = params
        assert set(keys) == {"WO-1", "WO-2"}
        calls.append(sid)
        return [{"job_id": key, "assigned": sid == assigned.sid and key == "WO-1"} for key in keys]

    monkeypatch.setattr(picking, "require_system", guard)
    monkeypatch.setattr(picking, "employee_systems", grants)
    db = SimpleNamespace(execute=select)

    def links(actor, source=plan):
        result = picking._work_links(db, actor, source)
        assert [entry.job_digest for entry in result.jobs] == [entry.job_digest for entry in source.jobs]
        assert "assigned_sids" not in result.model_dump_json() and assigned.sid not in result.model_dump_json()
        return {entry.job_id for entry in picking._employee_view(result).jobs if entry.can_open_work}

    assert links(assigned) == {"WO-1"}
    assert links(other) == set()
    assert links(supervisor) == {"WO-1", "WO-2"}
    paper = pick_sheet([job("WO-1").model_copy(update={"released_at": None})], items(), [])
    assert links(supervisor, paper) == set()
    active = False
    assert links(supervisor) == set()
    assert calls == [assigned.sid, other.sid, supervisor.sid]

"""Bounded checks against the real Pick Lists ledger. Synthetic records only."""

from decimal import Decimal, Inexact, ROUND_UP, localcontext
from fractions import Fraction
from itertools import product
from types import SimpleNamespace

import pytest

from book_builder.service import picking, picking_repository, picking_source
from book_builder.service.api_contract import ServiceContext
from book_builder.service.picking_domain import Item, PickConflict, PickLedger, job_digest
from book_builder.service.picking_values import PickAction, PickJob, PickRecord
from book_builder.service.source_check import SourceCheck

STEP = Decimal("0.000001")


def _job(key="JOB-A", required="3", quantity="1"):
    return PickJob(
        job_id=key,
        part_number="FRAME",
        revision="A",
        quantity=quantity,
        required_on="2026-12-26",
        released_at="2026-12-25T09:00:00Z",
        completed_at=None,
        components=({"line_id": "10", "part_number": "PIN", "quantity": required, "unit": "EA"},),
    )


def _stock(stores=3, paint=0):
    return {
        "PIN": Item("Pin", "EA", "B1", Decimal(stores), Decimal(paint)),
        "FRAME": Item("Frame", "EA", "F1", Decimal(0), Decimal(0)),
    }


def _post(ledger, action, job="JOB-A", **fields):
    movement = ledger.propose(job, PickAction(action=action, **fields))
    record = PickRecord(
        revision=str(int(ledger.history[-1].revision) + 1) if ledger.history else "1",
        actor="Test picker",
        recorded_at="2026-12-26T10:00:00Z",
        generation_id="a" * 64,
        movement=movement,
    )
    return PickLedger(list(ledger.jobs.values()), ledger.items, [*ledger.history, record])


def _issue(ledger, quantity="1", serial=None, unit_cost=None, line="10"):
    held = _post(ledger, "gather", area="STORES", line_id=line, quantity=quantity, serial=serial)
    staged = _post(held, "stage", reference=held.history[-1].revision, quantity=quantity)
    return _post(staged, "issue", reference=staged.history[-1].revision, quantity=quantity, unit_cost=unit_cost)


def test_one_serial_out_of_three_has_no_receivable_quantity_at_six_places():
    ledger = _issue(PickLedger([_job()], _stock(), []), serial="SER-1")
    # Even the largest amount covered by gross quantity would split a serial.
    with pytest.raises(PickConflict, match="pick_serial"):
        _post(ledger, "output", quantity="0.333333", area="STORES")
    assert ledger.sheet().jobs[0].receivable == "0"


def test_pick_receivable_is_the_largest_postable_output_across_serial_boundaries():
    # Each job is deliberately only a few millionths so every possible receipt
    # can be tried independently, including zero, partial and final output.
    for steps, required in product(range(1, 9), range(1, 5)):
        for issued in range(1, required + 1):
            for serialized in product((False, True), repeat=issued):
                job = _job(required=str(required), quantity=str(steps * STEP))
                ledger = PickLedger([job], _stock(required), [])
                for n, use_serial in enumerate(serialized):
                    ledger = _issue(ledger, serial=f"S{n}" if use_serial else None)
                legal = [Decimal(0)]
                for count in range(1, steps + 1):
                    try:
                        _post(ledger, "final" if count == steps else "output", quantity=str(count * STEP), area="AREA2")
                    except PickConflict as conflict:
                        assert str(conflict) in {"pick_serial", "pick_wip"}
                    else:
                        legal.append(count * STEP)
                assert Decimal(ledger.sheet().jobs[0].receivable) == max(legal), (steps, required, serialized)


def test_two_job_routes_exhaust_stock_once_in_due_order_without_netting_negative_areas():
    for stores, paint, a, b, due in product(
        (-2, 0, 1, 3), (-2, 0, 1, 3), range(1, 4), range(1, 4), (None, "2026-12-25", "2026-12-26")
    ):
        first = _job(required=str(a))
        other = _job("JOB-B", required=str(b)).model_copy(update={"required_on": due})
        stock = _stock(stores, paint)
        ledger = PickLedger([first, other], stock, [])
        plan = ledger.sheet()
        assert plan == PickLedger([other, first], stock, []).sheet()
        room = max(0, stores) + max(0, paint)
        assert sum(int(r.suggested) for r in plan.rows) == min(a + b, room)
        assert sum(int(r.short) for r in plan.rows) == max(0, a + b - room)
        for area, balance in (("STORES", stores), ("AREA2", paint)):
            assert sum(int(r.suggested) for r in plan.rows if r.area == area) <= max(0, balance)
            with pytest.raises(PickConflict, match="pick_short"):
                _post(ledger, "gather", area=area, line_id="10", quantity=str(max(0, balance) + 1))
        for job in (first, other):
            rows = [r for r in plan.rows if r.job_id == job.job_id]
            assert sum(int(r.suggested) + int(r.short) for r in rows) == int(job.components[0].quantity)
            assert sum(r.short != "0" for r in rows) <= 1
        priority = other if due == "2026-12-25" else first
        assert sum(int(r.suggested) for r in plan.rows if r.job_id == priority.job_id) == min(
            room, int(priority.components[0].quantity)
        )
        # Actually walk the route in printed bin order, then ask for a new one.
        for row in plan.rows:
            if row.suggested != "0":
                ledger = _post(ledger, "gather", row.job_id, area=row.area, line_id=row.line_id, quantity=row.suggested)
        refreshed = ledger.sheet()
        assert all(row.suggested == "0" for row in refreshed.rows)
        assert sum(int(r.short) for r in refreshed.rows) == max(0, a + b - room)


def _assert_material_balances(ledger, area, initial):
    plan = ledger.sheet()
    rows = [row for row in plan.rows if row.job_id == "JOB-A"]
    assert len(rows) == 1
    row = rows[0]
    assert row.area == area
    assert int(row.free) + int(row.gathered) + int(row.staged) + int(row.wip) + int(row.scrapped) == initial
    assert int(row.issued) == int(row.wip) + int(row.scrapped) + int(row.returned)
    assert int(row.remaining) + int(row.gathered) + int(row.staged) + int(row.wip) == initial
    assert Decimal(plan.jobs[0].wip_value) == int(row.wip) * Decimal("1.25")
    assert Decimal(plan.jobs[0].scrap_value) == int(row.scrapped) * Decimal("1.25")
    assert all(Decimal(e.open_quantity) >= 0 for e in plan.history)
    assert sum(int(e.open_quantity) for e in plan.history) == initial - int(row.remaining)
    return plan


def test_material_reference_limits_and_latest_reversal_hold_for_every_small_split():
    for area, count in product(("STORES", "AREA2"), range(1, 5)):
        jobs = [_job(required=str(count)), _job("JOB-B")]
        stock = _stock(count, 0) if area == "STORES" else _stock(0, count)
        opened = PickLedger(jobs, stock, [])
        held = _post(opened, "gather", area=area, line_id="10", quantity=str(count), lot="L7", scan_id=" Tag-1 ")
        _assert_material_balances(held, area, count)
        with pytest.raises(PickConflict, match="pick_scan"):
            _post(held, "stage", reference="1", quantity="1", scan_id="tag-1")
        for staged in range(1, count + 1):
            at_job = _post(held, "stage", reference="1", quantity=str(staged))
            _assert_material_balances(at_job, area, count)
            for issued in range(1, staged + 1):
                in_use = _post(at_job, "issue", reference="2", quantity=str(issued), unit_cost="1.25")
                before = _assert_material_balances(in_use, area, count)
                actions = (
                    ("put_back", "1", count - staged),
                    ("put_back", "2", staged - issued),
                    ("return", "3", issued),
                    ("scrap", "3", issued),
                )
                for action, reference, limit in actions:
                    fields = {"reference": reference, "reason": "Counted at bench"}
                    with pytest.raises(PickConflict, match="pick_reference"):
                        _post(in_use, action, "JOB-B", quantity="1", **fields)
                    with pytest.raises(PickConflict, match="pick_reference"):
                        _post(in_use, action, quantity=str(limit + 1), **fields)
                    assert in_use.sheet() == before
                    for amount in range(1, limit + 1):
                        moved = _post(in_use, action, quantity=str(amount), **fields)
                        after = _assert_material_balances(moved, area, count)
                        event = after.history[0].movement
                        assert (event.area, event.lot, event.reference) == (area, "L7", reference)
                        assert int(event.stock_change) == (0 if action == "scrap" else amount)
                        with pytest.raises(PickConflict, match="pick_reversal"):
                            _post(moved, "reverse", reference="3", reason="Earlier entry")
                        undone = _post(moved, "reverse", reference="4", reason="Count corrected")
                        restored = _assert_material_balances(undone, area, count)
                        assert (restored.jobs, restored.rows, restored.history[2:]) == (
                            before.jobs,
                            before.rows,
                            before.history,
                        )
                        assert restored.history[1].reversed_by == "5"
                        assert int(restored.history[0].movement.stock_change) == -int(event.stock_change)


def test_all_small_output_partitions_conserve_exact_material_and_estimated_cost():
    for target, required, cost, charge in product(
        range(1, 6),
        ("0.000001", "1", "3.250001", "999999999999.999999"),
        ("0.333333", "999999999999.999999"),
        ("0.01", "1.15"),
    ):
        released = PickLedger([_job(required=required, quantity=str(target))], _stock(required), [])
        issued = _issue(released, quantity=required, unit_cost=cost)
        ready = _post(issued, "charge", amount=charge, reason="Setup", charge_type="overhead")
        # Integer millionths and rational dollars are independent of Decimal precision and rounding.
        units = int(Fraction(required) * 1_000_000)
        total = Fraction(required) * Fraction(cost) + Fraction(charge)
        for cuts in product((False, True), repeat=target - 1):
            ledger = ready
            start = 0
            for end, receive in enumerate((*cuts, True), start=1):
                if not receive:
                    continue
                final = end == target
                action = "final" if final else "output"
                receipt = {"quantity": str(end - start), "area": "AREA2"}
                with pytest.raises(PickConflict, match="pick_output"):
                    _post(ledger, "output" if final else "final", **receipt)
                ledger = _post(ledger, action, **receipt)
                plan = ledger.sheet()
                job, row = plan.jobs[0], plan.rows[0]
                used = Fraction(-(-units * end // target), 1_000_000)
                assert int(job.finished) == end
                assert int(job.receivable) == int(job.remaining_output) == target - end
                assert Fraction(row.consumed) == used
                assert Fraction(row.wip) == Fraction(required) - used
                assert Fraction(job.wip_value) + Fraction(job.output_value) == total
                assert (
                    sum(Fraction(e.movement.stock_change) for e in plan.history if e.movement.part_number == "FRAME")
                    == end
                )
                assert all(Fraction(e.open_quantity) >= 0 for e in plan.history)
                if final:
                    assert Fraction(job.output_value) == total
                    assert all(e.open_quantity == "0" for e in plan.history)
                    with pytest.raises(PickConflict, match="pick_output"):
                        _post(ledger, "return", reference="3", quantity="0.000001", reason="Already consumed")
                start = end


def test_two_serialized_lines_can_lower_each_others_output_limit():
    # The first line permits even quantities, the second multiples of three.
    # Their gross coverages of ten and nine must be reduced more than once.
    job = _job(required="6", quantity="12")
    other = job.components[0].model_copy(update={"line_id": "20", "quantity": "4"})
    demand = job.model_copy(update={"components": (*job.components, other)})
    ledger = PickLedger([demand], _stock(8), [])
    for line, count in (("10", 5), ("20", 3)):
        for i in range(count):
            ledger = _issue(ledger, line=line, serial=f"{line}-{i}")
    assert ledger.sheet().jobs[0].receivable == "6"
    for amount in ("6.000001", "7", "8", "9", "10", "11"):
        with pytest.raises(PickConflict, match="pick_serial|pick_wip"):
            _post(ledger, "output", area="AREA2", quantity=amount)
    received = _post(ledger, "output", area="AREA2", quantity="6")
    assert received.sheet().jobs[0].receivable == "0"
    reversed_receipt = _post(received, "reverse", reference=received.history[-1].revision, reason="Inspection")
    assert reversed_receipt.sheet().jobs == ledger.sheet().jobs
    assert reversed_receipt.sheet().rows == ledger.sheet().rows


def _gapped_journal(total):
    ready = _issue(PickLedger([_job(required="1")], _stock(), []), unit_cost="2.75")
    template = _post(ready, "charge", amount="0.01", charge_type="labor", reason="Setup").history[-1]
    charges = [
        template.model_copy(update={"revision": str(7 * i), "actor": f"Operator {i}"}) for i in range(1, total - 2)
    ]
    return PickLedger(list(ready.jobs.values()), ready.items, [*ready.history, *charges])


def test_pick_journal_page_partitions_preserve_gapped_revisions_and_old_issue_balances():
    for total in (24, 25, 26, 49, 50, 51, 511, 512, 513, 11999, 12000, 12001):
        ledger = _gapped_journal(total)
        first = ledger.sheet()
        assert first.jobs[0].wip_value == str(Decimal(275 + total - 3) / 100)
        assert first.journal.total == total
        refs = []
        for page in range(1, first.journal.pages + 1):
            # Check every window without recomputing all WIP totals per window.
            entries, info = ledger._journal(page, "all", None, 1)
            assert 1 <= len(entries) <= 25
            assert (info.page, info.total) == (page, total)
            refs.extend(e.revision for e in entries)
        assert refs == [entry.revision for entry in reversed(ledger.history)]
        with pytest.raises(PickConflict, match="stale_pick"):
            ledger.sheet(page=first.journal.pages + 1)
        assert [e.revision for e in ledger.sheet(view="open").history] == ["3"]
        closed = _post(ledger, "final", quantity="1", area="AREA2")
        receipt = closed.sheet().history[0]
        assert receipt.links_pages == (total - 2 + 24) // 25
        links = []
        for page in range(1, receipt.links_pages + 1):
            entries, _ = closed._journal(1, "all", receipt.revision, page)
            assert 1 <= len(entries[0].movement.uses) <= 25
            links.extend(link.reference for link in entries[0].movement.uses)
        assert links == [entry.revision for entry in ledger.history[2:]]
        restored = _post(closed, "reverse", reference=receipt.revision, reason="Recount").sheet(view="open")
        assert (restored.rows, restored.jobs) == (first.rows, first.jobs)
        assert [(entry.revision, entry.open_quantity) for entry in restored.history] == [("3", "1")]


def test_employee_labels_and_cost_masking_follow_exact_pick_history_and_receipt_windows():
    ledger = _gapped_journal(54)
    closed = _post(ledger, "final", quantity="1", area="AREA2")
    names = {entry.actor: f"Picker {n}" for n, entry in enumerate(closed.history)}
    names["Not visible"] = "Outside the selected jobs"
    for page, links in ((1, 1), (1, 2), (1, 3), (2, 1), (3, 1)):
        receipt = closed.history[-1].revision if page == 1 else None
        plan = closed.sheet(page=page, links_revision=receipt, links_page=links)
        for supervisor in (True, False):
            response = picking._sheet_response(
                contract="companion-v1",
                context=ServiceContext(
                    instance_id="11111111-1111-4111-8111-111111111111", actor_sid="S-1-5-21-1-2-3-1011"
                ),
                revision=closed.history[-1].revision,
                generation_id="a" * 64,
                source_check=SourceCheck(
                    outcome="published",
                    overdue=False,
                    checked_at="2026-12-26T12:00:00Z",
                    last_success_at="2026-12-26T12:00:00Z",
                ),
                business_date="2026-12-26",
                can_record=True,
                can_supervise=supervisor,
                names=names,
                plan=plan,
            ).plan
            assert response.rows == plan.rows and response.journal == plan.journal
            assert (response.jobs[0].output_value is not None) == supervisor
            assert all(e.actor_name is None for e in plan.history)
            for shown, original in zip(response.history, plan.history, strict=True):
                assert (shown.revision, shown.actor, shown.actor_name) == (
                    original.revision,
                    original.actor,
                    names[original.actor],
                )
                assert [(u.reference, u.quantity) for u in shown.movement.uses] == [
                    (u.reference, u.quantity) for u in original.movement.uses
                ]
                if supervisor:
                    assert shown.movement == original.movement
                else:
                    assert shown.movement.value is None and shown.movement.unit_cost is None
                    assert not shown.reversible and all(u.value is None for u in shown.movement.uses)
                    if shown.movement.charge_type:
                        assert shown.movement.reason is None and shown.open_quantity == "0"


def test_pick_release_identity_ignores_staff_progress_but_binds_every_material_line(monkeypatch):
    raw = _job().model_dump(exclude={"released_unit"}) | {"unit": "EA"}
    dispatch = [raw]
    monkeypatch.setattr(picking, "_dispatch", lambda *_: dispatch)

    def release():
        return picking._released(None, None, ["JOB-A"])[0]

    original = release()
    ledger = _issue(PickLedger([original], _stock(), []))
    for done, crew, operations in product(
        (None, "2026-12-26T16:00:00Z"), ([], ["Operator A"], ["Operator B"]), ([], [{"status": "Working"}])
    ):
        dispatch[0] = raw | {"completed_at": done, "assigned_sids": crew, "operations": operations}
        current = release()
        assert current.completed_at == done and job_digest(current) == job_digest(original)
        assert PickLedger([current], ledger.items, ledger.history).sheet().rows == ledger.sheet().rows
    for field, replacement in (("line_id", "20"), ("part_number", "NUT"), ("quantity", "3.000001"), ("unit", "BOX")):
        dispatch[0] = raw | {"components": (raw["components"][0] | {field: replacement},)}
        changed = release()
        assert job_digest(changed) != job_digest(original)
        stale = PickLedger([changed], ledger.items, ledger.history)
        assert stale.sheet().jobs[0].problem
        with pytest.raises(PickConflict, match="stale_pick"):
            _post(stale, "return", reference="3", quantity="1", reason="Changed job")


def test_pick_stock_and_replay_are_independent_of_callers_decimal_settings():
    def snapshots():
        ledger = PickLedger([_job(required="1.01", quantity="3")], _stock("1.01"), [])
        before = ledger.sheet()
        issued = _issue(ledger, quantity="1.01", unit_cost="1.234567")
        partial = _post(issued, "output", area="STORES", quantity="1")
        restored = _post(partial, "reverse", reference="4", reason="Count corrected")
        return before, issued.sheet(), partial.sheet(), restored.sheet()

    reference = snapshots()
    assert reference[0].rows[0].free == "1.01"
    for precision, trap in product((2, 6, 18, 28, 60), (False, True)):
        with localcontext() as caller:
            caller.prec = precision
            caller.rounding = ROUND_UP
            caller.traps[Inexact] = trap
            assert snapshots() == reference
            assert caller.prec == precision and caller.rounding == ROUND_UP and caller.traps[Inexact] is trap


def test_pick_external_stock_and_paper_demand_ignore_low_ambient_precision():
    line = {"ITEMNO": "01", "PARTNO": "PIN", "QTYPER": "1.01"}
    for area, delta in product(("STORES", "AREA2"), ("0.01", "-0.01")):
        effect = {"part_number": "PIN", "area": area, "unit": "EA", "delta": Decimal(delta)}
        db = SimpleNamespace(execute=lambda *_: SimpleNamespace(fetchall=lambda: [effect]))
        with localcontext(prec=2) as caller:
            caller.traps[Inexact] = True
            requirements = list(picking_source._requirements([line], 3))
            read = picking_repository.read_ledger(db, [_job()], _stock(1, 1), paper=True)
        assert [item[2] for item in requirements] == ["3.03"]
        assert read.items["PIN"].balance(area) == 1 + Decimal(delta)


def test_pick_reversal_requires_nonnegative_balance_in_the_original_area():
    for area, opening in product(("STORES", "AREA2"), (-2, -1, 0, 1)):
        stock = _stock()
        stock["FRAME"] = Item(
            "Frame",
            "EA",
            "F1",
            Decimal(opening if area == "STORES" else 10),
            Decimal(opening if area == "AREA2" else 10),
        )
        ready = _issue(PickLedger([_job(required="1")], stock, []))
        closed = _post(ready, "final", quantity="1", area=area)
        before = closed.sheet()
        if opening < 0:
            with pytest.raises(PickConflict, match="pick_short"):
                _post(closed, "reverse", reference="4", reason="Wrong area")
            assert closed.sheet() == before
        else:
            undone = _post(closed, "reverse", reference="4", reason="Wrong area")
            assert undone.sheet().jobs == ready.sheet().jobs
            assert undone.sheet().rows == ready.sheet().rows


def test_pick_work_links_are_the_authorized_subset_of_each_release_snapshot(monkeypatch):
    # Exercise the projection with synthetic grant decisions and assignment
    # results. Database membership and grant queries are integration coverage.
    actor = SimpleNamespace(sid="Synthetic picker")
    jobs = [_job(f"JOB-{n}") for n in range(3)]
    plan = PickLedger(jobs, _stock(), []).sheet()
    before = plan.model_dump_json()
    granted = {"employee", "supervisor"}
    for role, assigned in product(("forbidden", "disabled", "employee", "supervisor"), range(8)):
        access = SimpleNamespace(
            enabled=("dispatch",) if role in granted else (),
            supervised=("dispatch",) if role == "supervisor" else ("picking",),
        )

        def guard(*_, role=role):
            if role == "forbidden":
                raise picking.Forbidden
            return role

        def assignments(_query, params, assigned=assigned, role=role):
            sid, keys = params
            assert sid == actor.sid and role in granted
            assert set(keys) == {j.job_id for j in jobs}
            return [{"job_id": job.job_id, "assigned": bool(assigned & (1 << n))} for n, job in enumerate(jobs)]

        monkeypatch.setattr(picking, "require_system", guard)
        monkeypatch.setattr(picking, "employee_systems", lambda *_, access=access: access)
        db = SimpleNamespace(execute=assignments)
        result = picking._work_links(db, actor, plan)
        expected = 7 if role == "supervisor" else assigned if role == "employee" else 0
        flags = sum(int(entry.can_open_work) << n for n, entry in enumerate(result.jobs))
        assert flags == expected
        assert [entry.job_digest for entry in result.jobs] == [entry.job_digest for entry in plan.jobs]
        assert plan.model_dump_json() == before
        assert actor.sid not in result.model_dump_json()

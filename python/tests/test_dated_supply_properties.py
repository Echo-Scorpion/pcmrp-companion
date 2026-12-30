"""Bounded properties of buyer-facing dates. No acquisition or live planner is required."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from itertools import product

import pytest

from book_builder.delivery_risk import date_lock_conflict, delivery_risk, explain_delivery, replenishment_basis
from book_builder.service.plan_review import FollowUp, PlanStamp, follow_up_state, review_evidence
from book_builder.service.supply_preview import (
    SupplyPreviewQuery,
    SupplyProposal,
    attach_planned_arrivals,
    preview_supply,
)
from pcmrp.production_planning import (
    BomLineSnapshot,
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    PurchaseSupplySnapshot,
    plan_book,
    plan_inventory,
    plan_production_orders,
)
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.purchase_supply import PurchaseSourceError, project_purchase_supply, purchase_identity
from pcmrp.purchase_timing import arrival_parts

DAY = "2028-03-01"
DAYS = (None, "2028-02-29", DAY, "2028-03-02")
ORDER = purchase_identity("00/7", "001")
OTHER = purchase_identity("00/7", "002")
PART = {"PARTNO": "PIN", "PORATIO": 1, "UNIT": "EA", "POUNIT": "EA", "PART_ASSY": "P"}


def purchase(due, received=1):
    return {
        "PONO": "00/7",
        "ITEMNO": "001",
        "PARTNO": "PIN",
        "ONORDER": 3,
        "QTYREC": received,
        "COMPLETE": "N",
        "DLRYDATE": due,
        "UNIT": "EA",
        "DRVSONO": "",
        "DRVITEMNO": "",
    }


def demand(number, amount, day):
    return DemandSnapshot(f"demand:{number}:PIN:1", str(number), "PIN", amount, day)


def snapshot(supplies, needs, stock=0):
    total = sum(line.outstanding_quantity for line in supplies)
    return PlanningSnapshot(
        snapshot_id="synthetic",
        as_of_date=DAY,
        policy=InventoryAreaPolicy("stores", (InventoryAreaRule("STORES", "AVAILABLE"),)),
        parts=(PartSnapshot("PIN", "P", "Pin", float(total)),),
        part_records={"PIN": PART},
        bom_lines=(),
        inventory=(InventoryAreaQuantity("PIN", "STORES", stock),),
        purchase_supply=tuple(supplies),
        demands=tuple(needs),
    )


@pytest.fixture
def review(monkeypatch):
    # Unit catalog lookup is the only database boundary. Model a part without
    # saved purchasing terms and keep the real plan, links and follow-up state.
    monkeypatch.setattr(PartOrderTerms, "read_page", staticmethod(lambda connection, keys: {}))

    def project(capture, locked=(), tracked=()):
        return review_evidence(capture, plan_inventory(capture), None, "PIN", frozenset(locked), tracked)

    return project


def stamp(plan):
    return PlanStamp(
        generation_id="a" * 64,
        snapshot_id=plan.snapshot_id,
        policy_revision="1",
        as_of_date=plan.as_of_date,
        policy_version=plan.policy_version,
    )


def handoff(plan, link):
    return FollowUp(
        link=link,
        stamp=stamp(plan),
        gap=plan.items[0].gap,
        role="Purchasing",
        reason="revised_date",
        next_check=datetime(2028, 3, 2, 12, tzinfo=UTC),
    )


def test_date_review_never_reassigns_an_ordinal_after_a_duplicate_sale_ships(review):
    (line,) = project_purchase_supply([purchase(date(2028, 3, 2), 0)], [PART]).supply

    def group(n, version):
        # The remaining duplicates are renumbered from one. A separate SO
        # keeps a unique, earlier allocation in every capture.
        needs = [DemandSnapshot(f"demand:00:PIN:{i}", "00", "PIN", 1, DAY) for i in range(1, n + 1)]
        needs.append(demand(99, 1, "2028-02-29"))
        current = replace(snapshot([line], needs), snapshot_id=version)
        return review(current)

    for size in range(2, 6):
        previous = group(size, "first")
        for left in range(1, size):
            updated = group(left, "second")
            for old in previous.links:
                if old.demand_id.startswith("demand:99:"):
                    assert not old.ambiguous_order_line
                    assert old in updated.links
                    continue
                assert old.ambiguous_order_line
                pending = handoff(previous, old)
                now = pending.next_check - timedelta(seconds=1)
                assert follow_up_state(pending, stamp(previous), previous, now) == "open"
                assert follow_up_state(pending, stamp(updated), updated, now) == "stale"
                assert all(link.key != old.key for link in updated.links)


def test_overflow_keeps_every_watched_late_order_without_duplicating_the_first_page(review):
    (line,) = project_purchase_supply([purchase(date(2028, 3, 2), 0)], [PART]).supply
    for count in (499, 500, 501, 503):
        needs = [demand(1000 + i, 1, DAY) for i in range(count)]
        receipt = replace(line, quantity_ordered=count)
        current = snapshot([receipt], needs)
        first = review(current)
        assert first.link_count == count
        assert len(first.links) == min(count, 500)
        # Obtain watch keys through the public review on a smaller window.
        last = review(snapshot([receipt], needs[-4:]))
        watched = [link.key for link in (*first.links[:1], *last.links)]
        tracked = review(current, tracked=watched)
        assert tracked.link_count == count
        assert tracked.items == first.items
        assert len(tracked.links) == count
        assert {link.demand_id for link in tracked.links} == {row.demand_id for row in needs}
        assert all(link.supply_id == ORDER and link.reason == "after_need" for link in tracked.links)


def test_lock_changes_and_expiry_are_local_to_the_watched_purchase_line(review):
    (line,) = project_purchase_supply([purchase(date(2028, 3, 2))], [PART]).supply
    capture = snapshot([line, replace(line, supply_id=OTHER)], [demand(1, 4, DAY)])
    states = {locks: review(capture, locks) for locks in [(), (ORDER,), (OTHER,), (ORDER, OTHER)]}
    for (before, prior), (after, current) in product(states.items(), repeat=2):
        assert prior.items[0].gap == current.items[0].gap == 0
        assert prior.items[0].after_need == current.items[0].after_need == 4
        assert {link.supply_id for link in prior.links} == {ORDER, OTHER}
        for old in prior.links:
            pending = handoff(prior, old)
            changed = (old.supply_id in before) != (old.supply_id in after)
            for delta in (-1, 0, 1):
                now = pending.next_check + timedelta(microseconds=delta)
                expected = "expired" if delta >= 0 else "changed" if changed else "open"
                assert follow_up_state(pending, stamp(current), current, now) == expected


def test_purchase_calendar_keeps_typed_and_foxpro_dates_identical_and_rejects_rollovers():
    for year, month, day in product((1999, 2000, 2028, 2100), range(1, 13), (0, 1, 28, 29, 30, 31, 32)):
        text = f"{month:02}/{day:02}/{year:04}"
        try:
            observed = date(year, month, day)
        except ValueError:
            with pytest.raises(PurchaseSourceError):
                project_purchase_supply([purchase(text)], [PART])
            continue
        typed = project_purchase_supply([purchase(observed)], [PART])
        encoded = project_purchase_supply([purchase(text)], [PART])
        assert typed.supply == encoded.supply
        assert encoded.supply[0].available_date == observed.isoformat()
    for missing in (None, "", "  /  /    "):
        assert project_purchase_supply([purchase(missing)], [PART]).supply[0].available_date is None


def test_ad_hoc_material_needs_keep_their_own_missing_date_on_every_document():
    for due, received, stock in product(DAYS, range(3), (0, 1, 3)):
        observed = date.fromisoformat(due) if due else None
        sources = project_purchase_supply([purchase(observed, received)], [PART]).supply
        base = snapshot(sources, (), stock)
        plan = replace(
            base,
            parts=(*base.parts, PartSnapshot("UTLN0001", "A", "Frame", 0)),
            part_records={**base.part_records, "UTLN0001": {"PART_ASSY": "A"}},
            bom_lines=(BomLineSnapshot("UTLN0001", "PIN", 3, "001"),),
        )
        for produce in (plan_book, plan_production_orders):
            result = produce(plan, ["UTLN0001"]).to_dict()
            (selection,) = result["selections"]
            assert selection["nodes"][0]["to_make"] == max(0, received - stock)
            (po,) = [item for item in result["evidence"]["supply"] if item["supply_id"] == ORDER]
            (warning,) = po["timing_warnings"]
            assert warning["planning_demand_id"] == selection["demand_id"]
            assert warning["need_by_date"] is None
            expected = {"demand_need_date_missing"}
            if due is None:
                expected.add("purchase_delivery_date_missing")
            if due == "2028-02-29":
                expected.add("purchase_delivery_overdue")
            assert set(warning["reason_codes"]) == expected


def test_delivery_alerts_partition_actual_allocations_without_counting_a_second_purchase():
    # Observe the real ledger. The oracle checks the dates attached to allocations,
    # without replicating the allocator's decision about which order gets a part.
    pairs = ((None, None), ("2028-02-28", None), (DAY, "2028-03-02"), ("2028-03-02", "2028-02-28"))
    for (first, second), a, b, stock, held in product(pairs, DAYS, DAYS, (-1, 0, 2, 5), (False, True)):
        orders = (demand("01", 2, first), demand("02", 3, second))
        sources = (
            PurchaseSupplySnapshot(ORDER, "PIN", 3, 1, a, "PARTIAL"),
            PurchaseSupplySnapshot(OTHER, "PIN", 2, 0, b, "OPEN", held=held),
        )
        capture = snapshot(sources, orders, stock)
        inventory = plan_inventory(capture)
        part = inventory.part("PIN")
        evidence = part["evidence"]
        due = {ORDER: a, OTHER: b}
        needs = {order.demand_id: order.need_by_date for order in orders}
        flagged = set()
        locked = set()
        counts = {"overdue": 0, "after_need": 0, "unknown_date": 0}
        applied = 0
        risk = delivery_risk(part)
        explain_delivery(evidence, {ORDER, OTHER})
        for item in evidence["allocations"]:
            key = item["supply_id"]
            if key not in due:
                assert "timing_reasons" not in item
                continue
            assert not (held and key == OTHER)
            applied += item["quantity"]
            need = needs[item["demand_id"]]
            late = due[key] is not None and need is not None and due[key] > need
            unknown = need is None or due[key] is None
            overdue = due[key] == "2028-02-29"
            if unknown or late:
                locked.add(key)
            if unknown or overdue or late:
                flagged.add(item["demand_id"])
            # Count the union once. A late and overdue line retains both
            # explanations, even though its quantity belongs to overdue only.
            reasons = set(item["timing_reasons"])
            assert ("purchase_delivery_after_need" in reasons) == late
            assert ("purchase_delivery_overdue" in reasons) == overdue
            assert ("purchase_delivery_date_missing" in reasons) == (due[key] is None)
            assert ("demand_need_date_missing" in reasons) == (need is None)
            counts["overdue"] += item["quantity"] * overdue
            counts["after_need"] += item["quantity"] * (late and not overdue)
            counts["unknown_date"] += item["quantity"] * (unknown and not overdue)
        for key in (ORDER, OTHER):
            assert date_lock_conflict(evidence, {key}) == (key in locked)
        assert applied == part["allocated_purchase_supply"]
        assert sum(counts.values()) <= applied
        assert part["to_make"] == max(0, 5 - stock - (2 if held else 4))
        assert bool(risk) == bool(flagged or (held and part["to_make"]))
        if risk:
            assert {key: risk[key] for key in counts} == counts
            assert risk["held"] == (2 if held else 0)
            if flagged:
                first_risk = risk["first_demand"]
                assert first_risk["demand_id"] in flagged
                assert first_risk["need_by_date"] == min((needs[key] for key in flagged if needs[key]), default=None)
            else:
                assert risk["first_demand"] is None
        short = [needs[item["demand_id"]] for item in evidence["shortages"]]
        basis = replenishment_basis(part, capture, "PIN")
        assert basis["first_order_need"] == min((day for day in short if day), default=None)
        assert basis["has_undated_order"] == (None in short)
        assert delivery_risk(part) == risk
        assert all("timing_reasons" not in row for row in inventory.part("PIN")["evidence"]["allocations"])


def test_each_split_arrival_can_move_without_recounting_receipts_or_borrowing_sibling_units():
    for total in range(1, 7):
        native = PurchaseSupplySnapshot(ORDER, "PIN", total + 2, 2, "2028-03-09", "PARTIAL")
        for cut in range(1, total + 1):
            portions = [{"day": "2028-03-03", "quantity": str(cut)}]
            if cut < total:
                portions.insert(0, {"day": "2028-03-05", "quantity": str(total - cut)})
            split = arrival_parts(native, portions)
            capture = snapshot(split, [demand(1, total, DAY)])
            inventory = plan_inventory(capture)
            baseline = inventory.part("PIN")
            history = {
                "po_number": "00/7",
                "item_number": "001",
                "part_number": "PIN",
                "stock_open": str(total),
                "status": "partial",
                "due_date": native.available_date,
            }
            unmatched = history | {"stock_open": str(total + 1)}
            attach_planned_arrivals(capture, [unmatched])
            assert unmatched["planning_arrivals"] == []
            attach_planned_arrivals(capture, [history])
            assert history["due_date"] == "2028-03-09"
            assert [line["day"] for line in history["planning_arrivals"]] == sorted(item["day"] for item in portions)
            for target in history["planning_arrivals"]:
                size = int(target["stock_quantity"])
                for move in range(1, size + 1):
                    proposal = SupplyProposal(
                        snapshot_id=capture.snapshot_id,
                        open_quantity=str(size),
                        move_quantity=str(move),
                        move_date=date.fromisoformat(DAY),
                    )
                    query = SupplyPreviewQuery(part_number="PIN", supply_id=target["supply_id"], proposal=proposal)
                    trace = preview_supply(capture, inventory, {ORDER}, query)
                    assert trace.state == "ready" and trace.mrp_date_locked is True
                    assert trace.current.open_quantity == trace.proposed.open_quantity == size
                    (need,) = trace.needs
                    assert need.current.applied == need.proposed.applied == size
                    assert need.proposed.moved == move
                    assert need.current.after_need == total
                    assert need.proposed.after_need == total - move
                    assert need.current.short == need.proposed.short == 0
                    assert inventory.part("PIN") == baseline
                    assert native.quantity_received == 2 and native.outstanding_quantity == total

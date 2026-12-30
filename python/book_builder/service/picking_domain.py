"""Allocate one route across demand lines. Only a validated posting changes the rehearsal ledger."""

from collections import defaultdict
from contextlib import contextmanager
from dataclasses import dataclass, replace
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Context, Decimal, localcontext
from hashlib import sha256

from .picking_values import (
    PickAction,
    PickHistory,
    PickJob,
    PickJournalPage,
    PickMovement,
    PickPlan,
    PickProgress,
    PickRecord,
    PickRow,
    PickUse,
)

AREAS = ("STORES", "AREA2")
PAGE_SIZE = 25
TRACE_LABELS_PER_SHEET = 512
ZERO = Decimal(0)
QUANTITY_STEP = Decimal("0.000001")


@contextmanager
def pick_arithmetic():
    # A unit cost and quantity each have up to 18 digits, and revisions have
    # up to 19. Keep headroom for sums and isolate rounding and traps as well
    # as precision from other calculations in the calling thread.
    with localcontext(Context(prec=60)):
        yield


class PickConflict(ValueError):
    """A business precondition changed after review."""


def text(value):
    if not value:
        return "0"
    result = format(value, "f")
    return result.rstrip("0").rstrip(".") if "." in result else result


@dataclass(frozen=True)
class Item:
    description: str
    unit: str
    bin: str
    stores: Decimal
    paint: Decimal

    def balance(self, area):
        return self.stores if area == "STORES" else self.paint


def job_digest(job):
    # Completion of labor is distinct from receiving the assembly.
    return sha256(job.model_dump_json(exclude={"completed_at"}).encode()).hexdigest()


def check_serial(movement, latest):
    if not movement.serial:
        return
    if Decimal(movement.quantity) != 1:
        raise PickConflict("pick_serial")
    if movement.action in {"output", "final"} and latest:
        raise PickConflict("pick_serial")
    if (
        movement.action == "gather"
        and latest
        and (latest.area != movement.area or latest.lot != movement.lot or Decimal(latest.stock_change) != 1)
    ):
        raise PickConflict("pick_serial")


def _priority(job):
    return job.required_on or "9999-12-31", job.job_id


def _problem(line, item):
    whole, _, fraction = line.quantity.partition(".")
    if len(whole) > 12 or len(fraction.rstrip("0")) > 6:
        return "Check the released quantity. Movements support 12 whole digits and six decimal places."
    if not item:
        return "Part unavailable in the current inventory"
    if not item.unit or item.unit != line.unit.strip().upper():
        return "Check the inventory unit"
    return None


class PickLedger:
    @pick_arithmetic()
    def __init__(self, jobs: list[PickJob], items: dict[str, Item], history: list[PickRecord]):
        self.jobs = {job.job_id: job for job in jobs}
        self.items = dict(items)
        old_units = defaultdict(Decimal)
        self.history = history
        self.by_line = defaultdict(list)
        self.deltas = defaultdict(Decimal)
        self.open = {}
        self.active = {}
        self.finished = defaultdict(Decimal)
        self.consumed = defaultdict(Decimal)
        self.changed = set()
        self.latest = {}
        self.unit_changes = set()
        self.reversed = {
            event.movement.reference: event.revision for event in history if event.movement.action == "reverse"
        }
        stamps = {job.job_id: job_digest(job) for job in jobs}
        for event in history:
            movement = event.movement
            if movement.action == "reverse" or event.revision in self.reversed:
                continue
            self.latest[movement.job_id] = event.revision
            if movement.job_digest != stamps.get(movement.job_id):
                self.changed.add(movement.job_id)
            item = self.items.get(movement.part_number)
            if not item or item.unit != movement.unit:
                self.unit_changes.add(movement.job_id)
                if item:
                    old_units[movement.part_number, movement.area, movement.unit] += Decimal(movement.stock_change)
            self.by_line[movement.job_id, movement.line_id].append(event)
            self.deltas[movement.part_number, movement.area] += Decimal(movement.stock_change)
            self.active[event.revision] = movement
            self.open[event.revision] = (
                Decimal(movement.quantity) if movement.action in {"gather", "stage", "issue"} else ZERO
            )
            if movement.reference:
                self.open[movement.reference] -= Decimal(movement.quantity)
            if movement.action == "charge":
                self.open[event.revision] = Decimal(movement.value)
            if movement.action in {"output", "final"}:
                self.finished[movement.job_id] += Decimal(movement.quantity)
                for use in movement.uses:
                    source = self.active[use.reference]
                    if source.action == "charge":
                        self.open[use.reference] -= Decimal(use.value)
                    else:
                        self.open[use.reference] -= Decimal(use.quantity)
                        self.consumed[movement.job_id, source.line_id] += Decimal(use.quantity)

        # Match the repository guard for effects outside the selected jobs.
        # An open hold measured in eaches cannot be subtracted from boxes.
        for (number, _, _unit), delta in old_units.items():
            if delta:
                self.items[number] = replace(self.items[number], unit="")

        for job in jobs:
            item = self.items.get(job.part_number)
            if job.released_unit is not None and (not item or item.unit != job.released_unit.strip().upper()):
                self.unit_changes.add(job.job_id)

    def _free(self, number, area):
        item = self.items.get(number)
        return (item.balance(area) if item else ZERO) + self.deltas[number, area]

    def _amounts(self, job_id, line):
        totals = defaultdict(Decimal)
        for event in self.by_line[job_id, line.line_id]:
            action = event.movement.action
            if action in {"gather", "stage", "issue"}:
                totals[action] += self.open[event.revision]
            if action in {"issue", "return", "scrap"}:
                totals["gross_" + action] += Decimal(event.movement.quantity)
        totals["consumed"] = self.consumed[job_id, line.line_id]
        totals["remaining"] = (
            Decimal(line.quantity) - totals["gather"] - totals["stage"] - totals["issue"] - totals["consumed"]
        )
        return totals

    def _receivable(self, job):
        # Staged material is still held. Only open or previously consumed issues
        # cover output, and a single missing component limits the whole job.
        with localcontext(prec=60):
            target = Decimal(job.quantity)
            covered = target
            splits = []
            for line in job.components:
                if _problem(line, self.items.get(line.part_number)):
                    return ZERO
                required = Decimal(line.quantity)
                issued = self.consumed[job.job_id, line.line_id]
                for event in self.by_line[job.job_id, line.line_id]:
                    amount = self.open[event.revision]
                    if event.movement.action != "issue" or not amount:
                        continue
                    if event.movement.serial:
                        # _consume rounds cumulative use up to a quantity step. A
                        # receipt between these bounds would take part of a serial.
                        before = issued * target / required
                        last_split = (issued + amount - QUANTITY_STEP) * target / required
                        splits.append((last_split, before))
                    issued += amount
                covered = min(covered, issued * target / required)
            covered = covered.quantize(QUANTITY_STEP, rounding=ROUND_FLOOR)
            # Dropping below a serial on one line can split a serial on another.
            # Walk the excluded ranges once, from the highest end down.
            for last_split, before in sorted(splits, reverse=True):
                if covered > last_split:
                    break
                if covered > before:
                    covered = before.quantize(QUANTITY_STEP, rounding=ROUND_FLOOR)
            return max(ZERO, covered - self.finished[job.job_id])

    def _progress(self, job):
        with localcontext(prec=60):
            wip = output = scrap = ZERO
            unpriced = False
            for reference, movement in self.active.items():
                if movement.job_id != job.job_id:
                    continue
                if movement.action == "charge":
                    wip += self.open[reference]
                elif movement.action == "issue":
                    unpriced |= movement.unit_cost is None
                    wip += self.open[reference] * Decimal(movement.unit_cost or 0)
                elif movement.action in {"output", "final"}:
                    output += Decimal(movement.value)
                elif movement.action == "scrap":
                    scrap += Decimal(movement.value or 0)
        item = self.items.get(job.part_number)
        problem = None
        if job.job_id in self.changed:
            problem = "The released job no longer matches its recorded movements"
        elif job.job_id in self.unit_changes:
            problem = "An inventory unit differs from the release or journal. Reconcile the job before continuing."
        elif not item or not item.unit:
            problem = "Check the assembly and its inventory unit"
        return PickProgress(
            **job.model_dump(exclude={"components", "released_unit"}),
            job_digest=job_digest(job),
            unit=item.unit if item else "",
            finished=text(self.finished[job.job_id]),
            remaining_output=text(Decimal(job.quantity) - self.finished[job.job_id]),
            receivable=text(self._receivable(job)) if job.released_at and not problem else "0",
            wip_value=text(wip),
            output_value=text(output),
            scrap_value=text(scrap),
            unpriced=unpriced,
            problem=problem,
        )

    def _entry(self, event, links_page):
        movement = event.movement
        pages = max(1, (len(movement.uses) + PAGE_SIZE - 1) // PAGE_SIZE)
        if not 1 <= links_page <= pages:
            raise PickConflict("stale_pick")
        start = (links_page - 1) * PAGE_SIZE
        if pages > 1:
            movement = movement.model_copy(update={"uses": movement.uses[start : start + PAGE_SIZE]})
        return PickHistory(
            revision=event.revision,
            actor=event.actor,
            generation_id=event.generation_id,
            recorded_at=event.recorded_at,
            movement=movement,
            open_quantity=text(self.open.get(event.revision, ZERO)),
            reversed_by=self.reversed.get(event.revision),
            reversible=self.latest.get(movement.job_id) == event.revision,
            links_page=links_page,
            links_pages=pages,
        )

    def _journal(self, page, view, links_revision, links_page):
        # Select only after replay. A reversal today can reopen an issue from
        # the oldest page, and an old receipt can still contribute to WIP.
        events = self.history
        if view == "open":
            events = [
                e for e in events if e.movement.action in {"gather", "stage", "issue"} and self.open.get(e.revision)
            ]
        elif view == "reversible":
            events = [e for e in events if self.latest.get(e.movement.job_id) == e.revision]
        total = len(events)
        pages = max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE)
        if not 1 <= page <= pages:
            raise PickConflict("stale_pick")
        stop = total - (page - 1) * PAGE_SIZE
        window = events[max(0, stop - PAGE_SIZE) : stop]
        if links_revision and not any(e.revision == links_revision and e.movement.uses for e in window):
            raise PickConflict("stale_pick")
        entries = tuple(self._entry(e, links_page if e.revision == links_revision else 1) for e in reversed(window))
        return entries, PickJournalPage(page=page, pages=pages, total=total, view=view)

    @pick_arithmetic()
    def sheet(self, *, page=1, view="all", links_revision=None, links_page=1):
        allocated = defaultdict(Decimal)
        rows = []
        for job in sorted(self.jobs.values(), key=_priority):
            for line in job.components:
                rows.extend(self._route(job, line, allocated))
        rows.sort(key=lambda row: (AREAS.index(row.area), row.bin.casefold(), row.part_number))
        available = TRACE_LABELS_PER_SHEET
        for index, row in enumerate(rows):
            labels = []
            extra = 0
            for event in self.by_line[row.job_id, row.line_id]:
                m = event.movement
                if m.area != row.area or not self.open[event.revision] or not (m.lot or m.serial):
                    continue
                if available and len(labels) < PAGE_SIZE:
                    labels.append(
                        " / ".join(
                            filter(
                                None,
                                (
                                    f"Lot {m.lot}" if m.lot else None,
                                    f"Serial {m.serial}" if m.serial else None,
                                    f"#{event.revision} · {text(self.open[event.revision])} {m.unit}",
                                ),
                            )
                        )
                    )
                    available -= 1
                else:
                    extra += 1
            if labels or extra:
                rows[index] = row.model_copy(update={"trace": tuple(labels), "trace_extra": extra})
        history, journal = self._journal(page, view, links_revision, links_page)
        return PickPlan(
            jobs=tuple(self._progress(job) for job in sorted(self.jobs.values(), key=_priority)),
            rows=tuple(rows),
            history=history,
            journal=journal,
        )

    def _route(self, job, line, allocated):
        item = self.items.get(line.part_number)
        problem = _problem(line, item)
        if job.job_id in self.changed:
            problem = "Released demand changed"
        elif job.job_id in self.unit_changes:
            problem = "Check the inventory units against the release and journal"
        amounts = self._amounts(job.job_id, line)
        unfilled = max(ZERO, amounts["remaining"])
        route = {}
        for area in AREAS:
            key = line.part_number, area
            free = self._free(*key) if not problem else ZERO
            take = min(unfilled, max(ZERO, free - allocated[key]))
            if take > 0:
                route[area] = take
                allocated[key] += take
                unfilled -= take
        for event in self.by_line[job.job_id, line.line_id]:
            route.setdefault(event.movement.area, ZERO)
        if not route:
            route["STORES"] = ZERO
        for area, take in route.items():
            yield PickRow(
                trace=(),
                job_id=job.job_id,
                line_id=line.line_id,
                part_number=line.part_number,
                description=item.description if item else "",
                unit=line.unit,
                area=area,
                bin=item.bin if item else "",
                free=text(self._free(line.part_number, area)) if not problem else "",
                required=text(Decimal(line.quantity)),
                gathered=text(amounts["gather"]),
                staged=text(amounts["stage"]),
                issued=text(amounts["gross_issue"]),
                returned=text(amounts["gross_return"]),
                scrapped=text(amounts["gross_scrap"]),
                consumed=text(amounts["consumed"]),
                wip=text(amounts["issue"]),
                remaining=text(amounts["remaining"]),
                suggested=text(take),
                short=text(unfilled) if area == next(reversed(route)) else "0",
                problem=problem,
            )

    @pick_arithmetic()
    def propose(self, job_id, action: PickAction):
        if action.scan_id and any(event.movement.scan_id == action.scan_id for event in self.history):
            raise PickConflict("pick_scan")
        movement = self._movement(job_id, action)
        if movement.serial:
            latest = next(
                (
                    event
                    for event in reversed(self.history)
                    if event.revision in self.active
                    and event.movement.part_number == movement.part_number
                    and event.movement.serial == movement.serial
                    and Decimal(event.movement.stock_change)
                ),
                None,
            )
            check_serial(movement, latest.movement if latest else None)
        return movement

    def _movement(self, job_id, action):
        job = self.jobs.get(job_id)
        if not job or job_id in self.changed or not job.released_at:
            raise PickConflict("stale_pick")
        if job_id in self.unit_changes:
            raise PickConflict("pick_unit")
        if action.action == "reverse":
            if action.reference != self.latest.get(job_id):
                raise PickConflict("pick_reversal")
            original = self.active[action.reference]
            change = -Decimal(original.stock_change)
            if change < 0 and self._free(original.part_number, original.area) + change < 0:
                raise PickConflict("pick_short")
            # Keep the original and record its exact compensating effect. Never edit history.
            return original.model_copy(
                update={
                    "action": "reverse",
                    "reference": action.reference,
                    "reason": action.reason,
                    "stock_change": text(change),
                    "uses": (),
                    "scan_id": action.scan_id,
                }
            )
        if self.finished[job_id] >= Decimal(job.quantity):
            raise PickConflict("pick_output")
        with localcontext(prec=60):
            if action.action in {"output", "final", "charge"}:
                return self._receipt(job, action)
            return self._material(job, action)

    def _material(self, job, action):
        job_id = job.job_id
        quantity = Decimal(action.quantity)
        original = self.active.get(action.reference)
        if action.action == "gather":
            area, line_id, lot = action.area, action.line_id, action.lot
        else:
            expected = {
                "stage": {"gather"},
                "issue": {"stage"},
                "put_back": {"gather", "stage"},
                "return": {"issue"},
                "scrap": {"issue"},
            }[action.action]
            if (
                not original
                or original.job_id != job_id
                or original.action not in expected
                or self.open[action.reference] < quantity
            ):
                raise PickConflict("pick_reference")
            area, line_id, lot = original.area, original.line_id, original.lot
        line = next((c for c in job.components if c.line_id == line_id), None)
        item = self.items.get(line.part_number) if line else None
        if not line or _problem(line, item):
            raise PickConflict("pick_unit")
        take = quantity if action.action == "gather" else ZERO
        if action.action in {"gather", "issue", "stage"} and (
            take > self._amounts(job_id, line)["remaining"] or take > self._free(line.part_number, area)
        ):
            raise PickConflict("pick_short")
        change = quantity if action.action in {"return", "put_back"} else -take
        cost = action.unit_cost if action.action == "issue" else original.unit_cost if original else None
        return PickMovement(
            serial=original.serial if original else action.serial,
            scan_id=action.scan_id,
            unit_cost=cost,
            value=text(Decimal(cost) * quantity) if cost else None,
            job_id=job_id,
            job_digest=job_digest(job),
            line_id=line_id,
            action=action.action,
            part_number=line.part_number,
            unit=item.unit,
            area=area,
            bin=original.bin if original else item.bin,
            lot=lot,
            quantity=text(quantity),
            stock_change=text(change),
            reference=action.reference,
            reason=action.reason,
        )

    def _consume(self, job, line, finished):
        if _problem(line, self.items.get(line.part_number)):
            raise PickConflict("pick_unit")
        # Cumulative targets carry any fractional remainder through the final receipt.
        target = (Decimal(line.quantity) * finished / Decimal(job.quantity)).quantize(
            QUANTITY_STEP, rounding=ROUND_CEILING
        )
        need = target - self.consumed[job.job_id, line.line_id]
        for event in self.by_line[job.job_id, line.line_id]:
            if need <= 0:
                return
            if event.movement.action != "issue" or not self.open[event.revision]:
                continue
            take = min(need, self.open[event.revision])
            if event.movement.serial and take != 1:
                raise PickConflict("pick_serial")
            cost = event.movement.unit_cost
            yield PickUse(
                reference=event.revision, quantity=text(take), value=text(take * Decimal(cost)) if cost else None
            )
            need -= take
        if need > 0:
            raise PickConflict("pick_wip")

    def _receipt(self, job, action):
        item = self.items.get(job.part_number)
        if not item or not item.unit:
            raise PickConflict("pick_unit")
        quantity = Decimal(action.quantity or 0)
        uses = []
        value = Decimal(action.amount or 0)
        if action.action != "charge":
            finished = self.finished[job.job_id] + quantity
            target = Decimal(job.quantity)
            if finished > target or (finished == target) != (action.action == "final"):
                raise PickConflict("pick_output")
            for line in job.components:
                uses.extend(self._consume(job, line, finished))
            # Setup and other charges apply only to the units still open at entry.
            for event in self.by_line[job.job_id, None]:
                if event.movement.action != "charge":
                    continue
                allocated = (self.open[event.revision] * quantity / (target - self.finished[job.job_id])).quantize(
                    Decimal("0.01"), rounding=ROUND_HALF_UP
                )
                if allocated:
                    uses.append(PickUse(reference=event.revision, quantity="0", value=text(allocated)))
            value = sum((Decimal(use.value or 0) for use in uses), ZERO)
        return PickMovement(
            action=action.action,
            job_id=job.job_id,
            job_digest=job_digest(job),
            line_id=None,
            part_number=job.part_number,
            unit=item.unit,
            area=action.area,
            bin=item.bin,
            quantity=text(quantity),
            stock_change=text(quantity),
            lot=action.lot,
            reference=None,
            reason=action.reason,
            serial=action.serial,
            scan_id=action.scan_id,
            charge_type=action.charge_type,
            value=text(value),
            uses=tuple(uses),
        )


def pick_sheet(jobs, items, history):
    return PickLedger(jobs, items, history).sheet()

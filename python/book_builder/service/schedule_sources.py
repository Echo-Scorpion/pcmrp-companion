"""Source identities for scoped runs. Only verified independent Sales releases add demand."""

from dataclasses import replace
from decimal import Decimal

from pcmrp.production_planning import DemandSnapshot
from pcmrp.purchase_sizing import PartOrderTerms

from .schedule_capacity import InvalidSchedule, dated_first
from .schedule_jobs import job_capture
from .schedule_values import ScheduleDemand


def amount(value):
    number = Decimal(str(value))
    return format(number, "f").rstrip("0").rstrip(".") if number % 1 else str(int(number))


def read_terms(connection, parts):
    numbers = sorted(set(parts))
    terms = {}
    for start in range(0, len(numbers), 400):
        terms.update(PartOrderTerms.read_page(connection, numbers[start : start + 400]))
    return terms


def stock_unit(snapshot, number, terms):
    record = snapshot.part_records.get(number, {})
    return (terms[number].stock_unit if number in terms else None) or record.get("UNIT") or record.get("UOM") or None


class ScheduleCatalog:
    """Build once per prepared Inventory view. No pilot inputs live in this index."""

    def __init__(self, planning, *, date_locks=frozenset()):
        self.date_locks = date_locks
        self.snapshot = snapshot = planning.capture()
        self.plan = planning.inventory()
        self.rows = self.plan.view["parts"]
        self.orders = {d.demand_id: d for d in snapshot.demands}
        self.references = {(d.sales_order.strip().casefold(), d.root_part_number) for d in snapshot.demands}
        self.missing = {}
        for row in snapshot.bom_lines:
            if row.quantity_per > 0 and row.component_part_number not in self.rows:
                self.missing.setdefault(row.parent_part_number, set()).add(row.component_part_number)
        self.targets = {}
        for number, row in self.rows.items():
            if not row.get("stock_targets") and not row["inventory_deficit"]:
                continue
            for item in row["evidence"]["demands"]:
                if not item.get("kind") or item["demand_id"] != item["planning_demand_id"]:
                    continue
                key = item["demand_id"]
                if item["kind"] == "inventory_deficit":
                    self.targets[key] = ("deficit", "Restore negative stock", number, row["inventory_deficit"])
                elif item["quantity"] or row["inventory_deficit"]:
                    self.targets[key] = ("target", "Safety stock", number, item["quantity"])

    def _native(self, key):
        if key in self.orders:
            d = self.orders[key]
            return "order", d.sales_order, d.root_part_number, d.quantity, d.need_by_date
        return (*self.targets[key], self.snapshot.as_of_date)

    def _pilot(self, connection, links, warnings):
        options = {}
        terms = read_terms(connection, (row.part_number for row in links.sales))
        skipped = 0
        for line in links.sales:
            # A retained source reference denotes an existing line, even when
            # it has since closed or cannot be matched in this generation.
            identity = (line.order_number.strip().casefold(), line.part_number)
            if line.source_line_id or line.line_id in self.orders or identity in self.references:
                skipped += 1
                continue
            unit = stock_unit(self.snapshot, line.part_number, terms)
            issue = None
            if line.part_number not in self.rows:
                issue = "missing_part"
            elif line.part_number in self.snapshot.backlog_aerials:
                issue = "backlog_aerial"
            elif not unit or unit.strip().upper() != line.unit.strip().upper():
                issue = "unit_mismatch"
            elif Decimal(str(float(line.quantity))) != Decimal(line.quantity):
                issue = "quantity_precision"
            key = "sales:" + line.line_id
            options[key] = ScheduleDemand(
                demand_id=key,
                kind="sales",
                reference=line.order_number,
                part_number=line.part_number,
                quantity=amount(line.quantity),
                unit=line.unit,
                required_on=line.required_on,
                issue=issue,
            )
        if skipped:
            warnings.append(f"Skipped {skipped} linked or potentially duplicate Sales lines. Check the captured order.")
        units = read_terms(connection, (row.part_number for row in links.jobs))
        for job in links.jobs:
            if job.completed_at or not job.released_at:
                continue
            key = "job:" + job.job_id
            options[key] = ScheduleDemand(
                demand_id=key,
                kind="job",
                reference=job.job_id,
                part_number=job.part_number,
                quantity=amount(job.quantity),
                unit=stock_unit(self.snapshot, job.part_number, units),
                required_on=job.required_on,
                revision=job.revision,
                released_at=job.released_at,
                issue="missing_part" if job.part_number not in self.rows else None,
            )
        return options

    def select(self, connection, request):
        warnings = []
        find, draft = request.find, request.draft
        pilot = self._pilot(connection, request.links, warnings)
        if draft:
            keys = draft.demand_ids
            if any(k not in self.orders and k not in self.targets and k not in pilot for k in keys):
                raise InvalidSchedule("The selected demand is no longer available")
            count = len(keys)
        else:
            search = find.search.strip().casefold()
            matches = []
            for key in (*self.orders, *self.targets, *pilot):
                if key in pilot:
                    p = pilot[key]
                    kind, ref, number, due = p.kind, p.reference, p.part_number, p.required_on
                else:
                    kind, ref, number, _, due = self._native(key)
                if find.kind not in ("all", kind) or (search and search not in f"{ref} {number} {key}".casefold()):
                    continue
                matches.append((dated_first(due), key))
            count = len(matches)
            keys = [key for _, key in sorted(matches)[find.offset : find.offset + 40]]
        terms = read_terms(connection, (self._native(key)[2] for key in keys if key not in pilot))
        sources = []
        for key in keys:
            if key in pilot:
                sources.append(pilot[key])
            else:
                kind, reference, part, quantity, required_on = self._native(key)
                issue = "backlog_aerial" if part in self.snapshot.backlog_aerials else None
                if part not in self.rows:
                    issue = "missing_part"
                sources.append(
                    ScheduleDemand(
                        demand_id=key,
                        kind=kind,
                        reference=reference,
                        part_number=part,
                        quantity=amount(quantity),
                        unit=stock_unit(self.snapshot, part, terms),
                        required_on=required_on,
                        issue=issue,
                    )
                )
        snapshot = self.snapshot
        blockers = set()
        sales = [r for r in pilot.values() if r.kind == "sales"]
        if draft and any(s.kind == "job" for s in sources):
            if len(sources) != 1:
                raise InvalidSchedule("Select a released job by itself")
            job = next(row for row in request.links.jobs if row.job_id == sources[0].reference)
            units = read_terms(connection, (c.part_number for c in job.components))
            snapshot = job_capture(self, job, units, blockers, warnings)
            if snapshot.demands[-1].root_part_number not in snapshot.material_assemblies:
                raise InvalidSchedule("The released component list could not be expanded")
            if any(s.part_number == job.part_number for s in sales):
                blockers.add("job_overlap")
        elif draft and any(s.kind == "sales" for s in sources):
            if any(s.issue and s.issue != "backlog_aerial" for s in sources):
                raise InvalidSchedule("Unverified part or stock unit")
            additional = tuple(
                DemandSnapshot(s.demand_id, s.reference, s.part_number, Decimal(s.quantity), s.required_on)
                for s in sales
                if not s.issue or s.issue == "backlog_aerial"
            )
            if len(additional) != len(sales):
                blockers.add("unverified_sales")
                warnings.append(
                    "Some pilot sales have unknown parts, precision or stock units. Reconcile before review."
                )
            snapshot = replace(snapshot, demands=snapshot.demands + additional)
        elif draft and sales:
            warnings.append(
                "This scope uses captured demand only. Select a pilot Sales release to include pilot orders."
            )
        return tuple(sources), count, snapshot, warnings, blockers

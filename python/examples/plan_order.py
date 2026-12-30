"""Compare a fictional eight-frame order with the seals on its open purchase."""

import argparse
import sqlite3
from contextlib import closing, contextmanager, nullcontext
from datetime import date

from book_builder.production_planning_service import ProductionPlanning
from book_builder.service.schedule_capacity import InvalidSchedule, WorkCalendar
from book_builder.service.schedule_materials import run_schedule
from book_builder.service.schedule_values import PartRule, ScheduleDraft, ScheduleRequest
from pcmrp.planning_inputs import CompanionPlanningInputs, PlanningConfiguration
from pcmrp.production_planning import PurchaseSupplySnapshot
from pcmrp.purchase_sizing import PartOrderTerms


class Source:
    def __init__(self, parts, orders, bom):
        self.parts, self.orders, self.bom = parts, orders, bom

    def planning_read(self):
        return nullcontext()

    def cache_token(self):
        return ("disposable",)

    def get_all_parts(self):
        return self.parts

    def get_all_bom_rows(self):
        return self.bom

    def get_open_sales_orders(self):
        return self.orders

    def get_snapshot_time(self):
        return "2027-01-04T08:00:00Z"


def owner(parts, orders, bom=(), purchases=(), overrides=()):
    config = PlanningConfiguration(
        {},
        ({"name": "ASSEMBLY", "default_lead_time_days": 3}, {"name": "PURCHASED", "default_lead_time_days": 4}),
        overrides,
    )
    return ProductionPlanning(
        snapshot_reader=Source(parts, orders, bom),
        inputs=CompanionPlanningInputs(configuration=config, schedule_orders=(), purchase_orders=()),
        as_of=date(2027, 1, 4),
        source_purchase_supply=purchases,
        retain_book_lines=True,
    )


@contextmanager
def order_terms(parts=("FRAME", "SEAL")):
    """Prepare purchase units in memory, then make the snapshot read-only."""
    with closing(sqlite3.connect(":memory:")) as connection:
        PartOrderTerms.seal(
            connection,
            [PartOrderTerms.from_source(n, dict(UNIT="EA", POUNIT="EA"), set()) for n in parts],
        )
        connection.execute("PRAGMA query_only = ON")
        yield connection


def sale(order="100", part="FRAME", quantity=8, due="2027-01-06"):
    return dict(SONO=order, PARTNO=part, QTYORD=quantity, DATEREQ=due)


def frame(arrival="2027-01-08"):
    return owner(
        [
            dict(PARTNO="FRAME", PART_ASSY="A", RAW_PARTTYPE="ASSEMBLY", ONHAND=10, MINQTY=5, LTIME=7),
            dict(PARTNO="SEAL", PART_ASSY="P", RAW_PARTTYPE="PURCHASED", ONORDER=6),
        ],
        [sale()],
        (("FRAME", "SEAL", 2, "01", "", None, None),),
        (PurchaseSupplySnapshot("po:1", "SEAL", 9, 3, arrival, "PARTIAL"),),
        ({"part_number": "FRAME", "lead_days": 2},),
    )


def scope(**updates):
    return ScheduleDraft.model_validate(
        {
            "demand_ids": ("demand:100:FRAME:1",),
            "calendars": (WorkCalendar(name="Bench", owner="Floor", capacity=1),),
            "rules": (PartRule(part_number="FRAME", center="Bench"),),
        }
        | updates
    )


def receipt_date(value):
    if value == "unknown":
        return None
    try:
        if date.fromisoformat(value).isoformat() == value:
            return value
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("Choose a calendar date (YYYY-MM-DD) or 'unknown'.")


def lateness(days):
    if days is None:
        return ""
    if not days:
        return " (on time)"
    return f" ({days} day{'s' if days != 1 else ''} late)"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--receipt",
        type=receipt_date,
        default="2027-01-08",
        metavar="DATE",
        help="Arrival of all six seals, YYYY-MM-DD or unknown (default 2027-01-08).",
    )
    parser.add_argument("--unassigned", action="store_true", help="Leave the frame without a work center.")
    args = parser.parse_args(argv)
    draft = scope(calendars=(), rules=()) if args.unassigned else scope()
    with order_terms() as terms:
        try:
            result = run_schedule(frame(args.receipt), terms, ScheduleRequest(draft=draft))
        except (InvalidSchedule, OverflowError) as exc:
            parser.error(f"Cannot schedule that date ({exc}).")
    assembly, seal = result.lines
    receipt = seal.receipts[0]
    timing = assembly.timing
    print(f"Order {result.sources[0].reference} | {assembly.gross} frames due {timing.need_by}")
    print(f"Frames          {assembly.allocated_stock} from stock, {assembly.shortage} to build")
    print(f"Seals           {seal.gross} required, {receipt.allocated} allocated, {seal.shortage} to buy")
    print(f"Need seals by   {seal.timing.need_by}")
    print(f"Receipt         {receipt.available_on or 'unknown'}{lateness(seal.timing.days_late)}")
    print(f"Forward finish  {timing.forward_finish or 'unknown'}")
    print(f"Finite finish   {timing.finite_finish or 'unknown'}{lateness(timing.days_late)}")
    if result.blockers:
        print("Blocked by      " + ", ".join(issue.replace("_", " ") for issue in result.blockers))


if __name__ == "__main__":
    main()

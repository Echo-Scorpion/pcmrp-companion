"""Pure stock effects for the fixed synthetic part. No persistence or source reader."""

from dataclasses import dataclass
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from pcmrp.production_planning import (
    DemandSnapshot,
    InventoryAreaPolicy,
    InventoryAreaQuantity,
    InventoryAreaRule,
    PartSnapshot,
    PlanningSnapshot,
    plan_inventory,
)

from .api_contract import Model

PART = "PILOT-STOCK-1"
Area = Literal["STORES", "AREA2"]
Quantity = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,6})(\.[0-9]{1,6})?$")]
POLICY = InventoryAreaPolicy(
    "pilot-areas-v1",
    (
        InventoryAreaRule("STORES", "AVAILABLE"),
        InventoryAreaRule("AREA2", "AVAILABLE"),
        InventoryAreaRule("AREA3", "RESTRICTED"),
    ),
)


class Position(Model):
    stores: Quantity
    paint: Quantity
    inspection: Quantity
    total_on_hand: str
    planning_eligible_on_hand: str
    planning_available: str
    to_make: str


class MovementConflict(ValueError):
    """A movement fails as a whole, including all its other Inventory Areas."""


def quantity(value):
    amount = Decimal(str(value))
    return "0" if amount.is_zero() else format(amount.normalize(), "f")


def _check_units(value: Decimal) -> None:
    if not isinstance(value, Decimal) or not value.is_finite() or value.as_tuple().exponent < -6:
        raise MovementConflict("invalid_quantity")
    if value.copy_abs() >= 10_000_000:
        raise MovementConflict("area_limit")


@dataclass(frozen=True)
class AreaBalances:
    stores: Decimal = Decimal(0)
    paint: Decimal = Decimal(0)
    inspection: Decimal = Decimal(0)

    def __post_init__(self):
        for value in self.by_slot().values():
            _check_units(value)
            if value < 0:
                raise MovementConflict("insufficient_stock")

    @classmethod
    def from_position(cls, position: Position):
        return cls(Decimal(position.stores), Decimal(position.paint), Decimal(position.inspection))

    def by_slot(self):
        return {"STORES": self.stores, "AREA2": self.paint, "AREA3": self.inspection}

    def move(self, deltas: dict[str, Decimal]):
        """Apply one authorized operation's exact stock-unit legs or none.

        The caller owns transaction meaning and permission. Never expose this
        primitive as a client command or infer acceptance from a held quantity.
        """
        amounts = self.by_slot()
        if not deltas or not deltas.keys() <= amounts.keys():
            raise MovementConflict("invalid_area")
        for slot, delta in deltas.items():
            _check_units(delta)
            if not delta:
                raise MovementConflict("invalid_quantity")
            amounts[slot] += delta
        return AreaBalances(amounts["STORES"], amounts["AREA2"], amounts["AREA3"])

    def position(self) -> Position:
        # One six-unit order. Only the canonical allocator decides usable
        # stock, demand coverage and shortage, including the restricted area.
        snapshot = PlanningSnapshot(
            snapshot_id=f"{PART}/v1/{self.stores}/{self.paint}/{self.inspection}",
            as_of_date="2027-01-01",
            policy=POLICY,
            parts=(PartSnapshot(PART, "P", "Synthetic trial stock", 0),),
            inventory=tuple(InventoryAreaQuantity(PART, slot, float(qty)) for slot, qty in self.by_slot().items()),
            purchase_supply=(),
            bom_lines=(),
            demands=(DemandSnapshot("pilot-line-1", "PILOT-SO", PART, 6, "2027-01-01"),),
        )
        row = plan_inventory(snapshot).part(PART)
        return Position(
            stores=quantity(self.stores),
            paint=quantity(self.paint),
            inspection=quantity(self.inspection),
            total_on_hand=quantity(self.stores + self.paint + self.inspection),
            planning_eligible_on_hand=quantity(row["planning_eligible_on_hand"]),
            planning_available=quantity(row["planning_available"]),
            to_make=quantity(row["to_make"]),
        )


def opening_balances():
    # Two on the Paint shelf, one approved Stores receipt and a separate
    # inspection delivery. The stockroom cannot post or release a Receiver.
    opening = AreaBalances(paint=Decimal(2))
    accepted = opening.move({"STORES": Decimal(8)})
    return accepted.move({"AREA3": Decimal(3)})

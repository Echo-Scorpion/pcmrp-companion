"""Reconcile released sales demand with evidence from immutable captures and finished work."""

from datetime import datetime
from decimal import Decimal

from .dispatch_values import DispatchConflict, DispatchShipment, decimal_text


def _shipped(demand):
    ordered, shipped = demand.get("ordered"), demand.get("shipped")
    if (
        ordered is None
        or shipped is None
        or Decimal(shipped) < 0
        or Decimal(ordered) - Decimal(shipped) != Decimal(demand["quantity"])
    ):
        raise DispatchConflict("dispatch_reconcile")
    return Decimal(shipped)


def _match(pending, delta, captured_at):
    """Only propose whole jobs finished by the observation. Never pick a subset to fit a shipment."""
    if not delta:
        return None
    capture = datetime.fromisoformat(captured_at)
    eligible = tuple(
        key
        for key, row in pending.items()
        if row["finished_at"] and datetime.fromisoformat(row["finished_at"]) <= capture
    )
    if (
        delta < 0
        or any(pending[key]["status"] not in ("approved", "awaiting_approval") for key in eligible)
        or sum(pending[key]["quantity"] for key in eligible) != delta
    ):
        raise DispatchConflict("dispatch_reconcile")
    for key in eligible:
        del pending[key]
    return DispatchShipment(quantity=decimal_text(delta), job_ids=eligible)


def reconcile(source, claims):
    """Return unfulfilled prior units and a proposed shipment for the supervisor to verify."""
    demand = source.demand
    if all(row["generation_id"] == source.generation_id for row in claims):
        # Stable only inside a capture. This also handles releases from before
        # shipment evidence was recorded if their exact capture is still active.
        return sum((row["quantity"] for row in claims if row["demand_id"] == demand.demand_id), Decimal(0)), None

    # Cross-capture proof requires a unique order/part at both ends, the same
    # account/serial/order details, stock unit and original order quantity.
    pending = {}
    last = None
    for row in claims:
        prior = row["demand"]
        if (
            not demand.line_key
            or prior.get("line_key") != demand.line_key
            or row["unit"] != source.unit
            or prior.get("ordered") != demand.ordered
        ):
            raise DispatchConflict("dispatch_reconcile")
        shipped = _shipped(prior)
        # The first capture's pre-existing shipments never settle later releases.
        match = _match(pending, shipped - last, row["captured_at"]) if last is not None else None
        # Reopening or disputing a previously credited job invalidates the old match.
        if (match.model_dump(mode="json") if match else None) != row["shipment"]:
            raise DispatchConflict("dispatch_reconcile")
        last = shipped
        pending[row["job_id"]] = row
    match = _match(pending, _shipped(demand.model_dump()) - last, source.captured_at)
    return sum((row["quantity"] for row in pending.values()), Decimal(0)), match

"""Capture why a shortage was quoted without treating the requested quantity as supply."""

from .api_contract import ContextChanged
from .inventory import InventoryQuery, SetFilter
from .quote_values import QuoteRecommendation


def original_need(actor, lookup, parts):
    """Read at RFQ creation with the same demand owner and eligibility as Purchasing."""
    result = {}
    selection = None
    for start in range(0, len(parts), 500):
        batch = parts[start : start + 500]
        query = InventoryQuery(
            include_purchase_sizing=True,
            include_demand_breakdown=True,
            column_filters={"partno": SetFilter(type="set", values=batch)},
            limit=len(batch),
        )
        page = lookup(actor, query)
        source = (page["generation_id"], page["policy_revision"])
        if selection and source != selection:
            raise ContextChanged
        selection = source
        for row in page["result"]["items"]:
            part = row["partno"]
            sizing = row.get("purchase_sizing") or {}
            result[part] = QuoteRecommendation(
                generation_id=source[0],
                policy_revision=source[1],
                stock_unit=sizing.get("stock_unit"),
                shortage=row["to_make"],
                on_hand=row.get("planning_eligible_on_hand"),
                order_demand=row.get("order_demand"),
                shelf_demand=row.get("shelf_demand"),
                open_purchase_supply=row["open_purchase_supply"],
                purchase_quantity=sizing.get("purchase_quantity"),
                purchase_unit=sizing.get("purchase_unit"),
                sizing_status=sizing.get("status"),
            ).model_dump(mode="json")
    if any(part not in result for part in parts):
        raise ContextChanged
    return result

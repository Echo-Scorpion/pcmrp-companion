"""Project only public Inventory and Individual Work Order fields from the same canonical reads as the UI."""

import json
from datetime import datetime
from unicodedata import category

from book_builder.agent_protocol import (
    MAX_ANSWER_BYTES,
    MAX_ITEMS,
    AgentAnswer,
    AgentDemand,
    AgentFind,
    AgentPart,
    AgentWork,
)
from book_builder.production_catalog import PartNotFound

from .inventory import InventoryQuery, PartQuery, SetFilter, StockUnitsQuery
from .store import StoreConflict
from .work_order_components import WorkOrderComponentQuery


def _text(value):
    # Business text is untrusted display data. Strip controls and bidi overrides.
    return "".join(" " if category(c).startswith("C") else c for c in value[:160])


def _stock_units(inventory, actor, page, numbers):
    """Resolve only returned records. A refreshed snapshot must never relabel an older quantity."""
    keys = tuple(dict.fromkeys(numbers))
    if not keys:
        return {}
    query = StockUnitsQuery(part_numbers=keys)
    units = inventory.stock_units(actor, query)
    if any(page[key] != units[key] for key in ("generation_id", "policy_revision")):
        raise StoreConflict("Inventory selection changed during stock unit lookup")
    labels = {}
    for key, number in zip(keys, query.part_numbers, strict=True):
        label = units["result"].get(number)
        labels[key] = label.strip() if label and label.strip() and len(label) <= 32 and _text(label) == label else None
    return labels


def _item(row, units):
    return {
        "part_number": row["partno"],
        "description": _text(row["descript"]) if row["descript"] is not None else None,
        "part_type": _text(row["parttype"]),
        "stock_unit": units[row["partno"]],
        "on_hand": row["onhand"],
    }


def _page(rows, total):
    if total < len(rows):
        raise StoreConflict("Inconsistent inventory page")
    return {"total": total, "truncated": total > min(len(rows), MAX_ITEMS)}


def _inventory(inventory, actor, query):
    if isinstance(query, AgentFind):
        lookup = InventoryQuery(search=query.query, limit=MAX_ITEMS)
    else:
        key = query.part_number.upper()
        lookup = InventoryQuery(column_filters={"partno": SetFilter(type="set", values=(key,))}, limit=1)
    page = inventory.query(actor, lookup)
    result = page["result"]
    rows = result["items"]
    if isinstance(query, AgentFind):
        returned = rows[:MAX_ITEMS]
        units = _stock_units(inventory, actor, page, (row["partno"] for row in returned))
        data = {"items": [_item(row, units) for row in returned], **_page(rows, result["total"])}
    else:
        if result["total"] != 1 or len(rows) != 1 or rows[0]["partno"].upper() != key:
            raise PartNotFound("No matching inventory part")
        row = rows[0]
        data = {
            **_item(row, _stock_units(inventory, actor, page, [row["partno"]])),
            "available": row["avail"],
            "lead_days": row["lead_days"],
            "lead_source": row["lead_source"],
        }
    return page, result["planning"]["as_of_date"], data


def _demand(row, part, stock_unit):
    if row["part_number"] != part:
        raise StoreConflict("Mismatched demand")
    kind = row.get("kind")
    if kind not in ("minimum_stock", "inventory_deficit"):
        kind = "order" if row["demand_id"].startswith("demand:") else "other"
    return {
        "demand_id": row["demand_id"],
        "need_by_date": row.get("need_by_date"),
        "stock_unit": stock_unit,
        "quantity": row["quantity"],
        "kind": kind,
    }


def _explain(inventory, actor, query):
    part = query.part_number.upper()
    page = inventory.detail(actor, PartQuery(part_number=part))
    result = page["result"]
    rows = result["evidence"]["demands"]
    stock_unit = _stock_units(inventory, actor, page, [part])[part]
    return (
        page,
        result["as_of_date"],
        {
            "part_number": part,
            "stock_unit": stock_unit,
            "system_demand": result["system_demand"],
            "planning_eligible_on_hand": result["on_hand"],
            "allocated_supply": result["allocated_supply"],
            "inventory_deficit": result["inventory_deficit"],
            "net_needed": result["net_needed"],
            "demands": [_demand(row, part, stock_unit) for row in rows[:MAX_ITEMS]],
            **_page(rows, len(rows)),
        },
    )


def _components(inventory, actor, query):
    part = query.part_number.upper()
    page = inventory.work_order_components(actor, WorkOrderComponentQuery(part_number=part))
    result = page["result"]
    if result["part_number"] != part:
        raise StoreConflict("Mismatched assembly")
    rows = result["rows"]
    returned = rows[:MAX_ITEMS]
    units = _stock_units(inventory, actor, page, [part, *(row["part_number"] for row in returned)])
    return (
        page,
        result["business_date"],
        {
            "part_number": part,
            "assembly_stock_unit": units[part],
            "components": [
                {
                    "line": line,
                    "part_number": row["part_number"],
                    "description": _text(row["description"]),
                    "stock_unit": units[row["part_number"]],
                    "quantity_per": row["qty_per"],
                    "on_hand": row["on_hand"],
                }
                for line, row in enumerate(returned, 1)
            ],
            **_page(rows, result["total"]),
        },
    )


def read_records(inventory, actor, query):
    """Only these projections may cross the desktop handoff. No raw evidence, account data or supplier terms."""
    if isinstance(query, AgentFind | AgentPart):
        page, business_date, records = _inventory(inventory, actor, query)
    elif isinstance(query, AgentDemand):
        page, business_date, records = _explain(inventory, actor, query)
    elif isinstance(query, AgentWork):
        page, business_date, records = _components(inventory, actor, query)
    else:
        raise ValueError("Unknown tool")
    fresh = page["freshness"]
    last_load = fresh["last_load"]
    if last_load is not None:
        datetime.fromisoformat(last_load)
    value = {
        "source": {
            "generation_id": page["generation_id"],
            "policy_revision": page["policy_revision"],
            "business_date": business_date,
            "last_load": last_load,
            "is_stale": fresh["is_stale"],
            "offline": fresh["offline"],
        },
        "records": {"tool": query.tool, **records},
    }
    answer = AgentAnswer.model_validate_json(json.dumps(value, allow_nan=False))
    if len(answer.model_dump_json().encode()) > MAX_ANSWER_BYTES:
        raise StoreConflict("Agent response exceeds the limit")
    return answer

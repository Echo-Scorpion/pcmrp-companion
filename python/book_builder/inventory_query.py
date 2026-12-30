"""Filter and page core inventory lookup using current snapshot stock and canonical planning."""

from __future__ import annotations

import json
from collections import OrderedDict
from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from pcmrp.db import normalize_part_number
from pcmrp.production_planning import quantity_total
from pcmrp.search import SearchQuery

from .delivery_risk import delivery_risk

_FIELDS = ("partno", "descript", "parttype", "onhand", "onorder", "avail", "area2qty", "locate", "ltime")
_SEARCH_FIELDS = ("partno", "descript", "locate")

PLANNING_FIELDS = frozenset({"system_demand", "allocated_supply", "open_purchase_supply", "to_make"})


def _passes_column_filters(item: dict[str, Any], column_filters: dict[str, Any] | None) -> bool:
    if not column_filters:
        return True
    for field, filt in column_filters.items():
        if field not in item or not isinstance(filt, dict):
            continue
        value = item.get(field)
        if filt.get("type") == "set":
            values = filt.get("values", [])
            if values and value not in values:
                return False
        elif filt.get("type") == "numeric":
            number = float(value or 0)
            if filt.get("nonZero") and number == 0:
                return False
            if filt.get("min") is not None and number < float(filt["min"]):
                return False
            if filt.get("max") is not None and number > float(filt["max"]):
                return False
    return True


def _display_row(row, planning_by_part, resolved_by_part, *, captured):
    item = {field: row.get(field.upper()) for field in _FIELDS} if captured else dict(row)
    pn = normalize_part_number(str(item.get("partno", "")))
    item.update((resolved_by_part or {}).get(pn, {}))
    planning = (planning_by_part or {}).get(pn)
    if planning:
        item.update(
            {
                "avail": float(planning["planning_available"]),
                "system_demand": float(planning["system_demand"]),
                "allocated_supply": float(planning["allocated_supply"]),
                "open_purchase_supply": float(planning["open_purchase_supply"]),
                "to_make": float(planning["to_make"]),
            }
        )
    return item


class _PreparedRows:
    """One serialized view, with bounded indexes referencing its own display rows."""

    def __init__(self, source, planning, resolved, previous):
        self.source = source
        self.planning = planning
        self.resolved = resolved
        self.selections = OrderedDict()
        self.rows = {}
        same_source = previous is not None and previous.source is source
        for number, row in source.items():
            if (
                same_source
                and resolved.get(number) is previous.resolved.get(number)
                and (previous.planning is planning or previous.planning.get(number) is planning.get(number))
            ):
                self.rows[number] = previous.rows[number]
            else:
                self.rows[number] = (
                    tuple(str(row[field.upper()]).lower() for field in _SEARCH_FIELDS),
                    _display_row(row, planning, resolved, captured=True),
                )

    def remember(self, key, matches, aggregates):
        if len(matches) <= 100_000:
            self.selections[key] = matches, aggregates
            if len(self.selections) > 8:
                self.selections.popitem(last=False)


def prepare_inventory_rows(source_parts, planning_by_part, resolved_by_part, *, previous=None):
    """Retain normalized search text and display rows from one immutable capture.

    Lowercasing belongs only to the search projection; displayed source text is
    unchanged, and query pages still return new rows.
    """
    return _PreparedRows(source_parts, planning_by_part, resolved_by_part, previous)


def _page(matches, aggregates, offset, limit):
    items = [dict(item) for item in matches[offset : offset + limit]]
    for item in items:
        if "delivery_risk" in item:
            item["delivery_risk"] = deepcopy(item["delivery_risk"])
    return {"items": items, "total": len(matches), "aggregates": dict(aggregates)}


def query_inventory(
    snapshot,
    *,
    search: str | None = None,
    type_filter: str | None = None,
    quick_filter: str | None = None,
    shortages_and_delivery_risks: bool = False,
    column_filters: dict[str, Any] | None = None,
    sort_field: str = "partno",
    sort_dir: str = "asc",
    limit: int = 200,
    offset: int = 0,
    planning_by_part: Mapping[str, Mapping[str, Any]] | None = None,
    resolved_by_part: Mapping[str, Mapping[str, Any]] | None = None,
    source_parts: Mapping[str, Mapping[str, Any]] | None = None,
    prepared_rows=None,
) -> dict[str, Any]:
    if sort_field not in snapshot.ALLOWED_FIELDS | PLANNING_FIELDS:
        sort_field = "partno"
    if prepared_rows is not None:
        key = (
            search,
            type_filter,
            quick_filter,
            shortages_and_delivery_risks,
            json.dumps(column_filters or {}, sort_keys=True),
            sort_field,
            sort_dir,
        )
        if key in prepared_rows.selections:
            prepared_rows.selections.move_to_end(key)
            return _page(*prepared_rows.selections[key], offset, limit)
    rows = (
        source_parts.values()
        if source_parts is not None
        else snapshot.conn.execute(
            f"""SELECT partno, descript, parttype, onhand, onorder, avail,
                   area2qty, locate, ltime, lead_days
            FROM {snapshot._parts_table}"""
        )
    )
    # Planning already covered the entire population. Stream display rows and
    # only allocate dictionaries for search matches; retain Python text semantics.
    filtered: list[dict[str, Any]] = []
    candidates = (
        prepared_rows.rows.values()
        if prepared_rows is not None
        else (
            (
                tuple(
                    str(row[field.upper() if source_parts is not None else field]).lower() for field in _SEARCH_FIELDS
                )
                if search
                else (),
                row,
            )
            for row in rows
        )
    )
    matcher = SearchQuery(search) if search else None
    for search_values, row in candidates:
        if matcher is not None and not matcher.matches_lower(search_values):
            continue
        item = (
            row
            if prepared_rows is not None
            else _display_row(row, planning_by_part, resolved_by_part, captured=source_parts is not None)
        )
        if type_filter and str(item.get("parttype", "")).upper() != type_filter.upper():
            continue
        if quick_filter == "in_stock" and float(item.get("onhand", 0) or 0) <= 0:
            continue
        if quick_filter == "out_of_stock" and float(item.get("onhand", 0) or 0) != 0:
            continue
        if quick_filter == "obsolete" and str(item.get("locate", "")).upper() != "OBS":
            continue
        if not _passes_column_filters(item, column_filters):
            continue
        if shortages_and_delivery_risks:
            if item.get("open_purchase_supply") and planning_by_part:
                risk = delivery_risk(planning_by_part[normalize_part_number(item["partno"])])
                if risk:
                    item = {**item, "delivery_risk": risk}
            if not item.get("to_make") and "delivery_risk" not in item:
                continue
        filtered.append(item)

    reverse = sort_dir == "desc"

    def _sort_key(item: dict[str, Any]) -> tuple:
        value = item.get(sort_field)
        if isinstance(value, str):
            return (0, value.lower())
        if value is None:
            return (1, 0)
        return (0, float(value))

    filtered.sort(key=_sort_key, reverse=reverse)

    aggregates = {
        name: quantity_total(item.get(name) for item in filtered)
        for name in (
            "onhand",
            "onorder",
            "avail",
            "area2qty",
            "system_demand",
            "allocated_supply",
            "open_purchase_supply",
            "to_make",
        )
    }
    if prepared_rows is not None:
        prepared_rows.remember(key, filtered, aggregates)
    return _page(filtered, aggregates, offset, limit)

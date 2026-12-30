"""Resolve document scope from the same read-only source used for Planning."""

from datetime import date
from typing import Any, Literal

from book_builder.checklist_manager import ChecklistManager
from book_builder.document_preparation import report_table_id
from pcmrp.models import AERIAL_PREFIXES
from pcmrp.search import SearchQuery
from pcmrp.source_dates import ShipStatus, parse_source_date, ship_status


def _source_model_number(part: dict) -> str:
    return str(part.get("MODEL_NO") or "").strip() or str(part.get("MODELNO") or "").strip()


class ProductionSelections:
    """Preserve root/Sales Order identity and canonical Report table membership."""

    def __init__(self, reader, planning):
        self._reader = reader
        self._planning = planning

    @staticmethod
    def unit_type_priority(unit_type: str) -> int:
        order = {"aerial": 0, "kit": 1, "part_order": 2, "decal": 3}
        return order.get((unit_type or "").lower(), 99)

    @staticmethod
    def normalize_unit_types(raw: Any) -> set[str]:
        """Normalize optional unit type filter values."""
        if isinstance(raw, str):
            values = [raw]
        elif isinstance(raw, (list, tuple, set)):
            values = list(raw)
        else:
            return set()

        allowed = {"aerial", "kit", "part_order", "decal"}
        normalized = set()
        for value in values:
            key = str(value or "").strip().lower()
            if key in allowed:
                normalized.add(key)
        return normalized

    @staticmethod
    def filter_units_by_type(units: list[dict], unit_types: set[str]) -> list[dict]:
        """Filter resolved units by normalized unit type set."""
        if not unit_types:
            return units
        return [u for u in units if str(u.get("unit_type", "")).lower() in unit_types]

    @staticmethod
    def classify_sales_part(part_number: str) -> str:
        part = part_number.strip().upper()
        if part.startswith(AERIAL_PREFIXES):
            return "aerial"
        if part.startswith("KIT"):
            return "kit"
        if part.startswith(("DECAL", "DEC-")):
            return "decal"
        return "part_order"

    def search_open_order_lines(
        self, query: str, offset: int, limit: int, urgency: ShipStatus | Literal["all"] | None = None
    ) -> dict:
        """Show all open lines of matching orders, including matches by customer or component description."""
        groups = {}
        due_dates: dict[str, date] = {}
        for row in self._reader.get_open_sales_orders():
            order = str(row.get("SONO") or "").strip()
            part = str(row.get("PARTNO") or "").strip()
            if order and part:
                if urgency and (due := parse_source_date(row.get("DATEREQ"))) is not None:
                    due_dates[order] = min(due, due_dates.get(order, due))
                groups.setdefault(order, []).append(
                    {
                        "sales_order": order,
                        "customer": str(row.get("CUSTCORP") or "").strip(),
                        "part_number": part,
                        "description": str(row.get("DESSION") or "").strip(),
                    }
                )
        matcher = SearchQuery(query)
        today = date.fromisoformat(self._planning.capture().as_of_date) if urgency else None
        selected = []
        for order in sorted(groups):
            lines = groups[order]
            if not matcher.matches(*(field for line in lines for field in line.values())):
                continue
            if today is not None:
                due = due_dates.get(order)
                status = ship_status(due, today)
                if urgency not in ("all", status):
                    continue
                for line in lines:
                    line["due_date"] = due.isoformat() if due else None
                    line["ship_status"] = status
            selected.extend(lines)
        return {"items": selected[offset : offset + limit], "total": len(selected)}

    def sales_order_units(self, sales_orders: list[str]) -> list[dict]:
        """Resolve Book Builder units from the current read-only Sales Order snapshot."""
        sales_orders = [str(value).strip() for value in sales_orders if str(value).strip()]
        so_rank = {so: index for index, so in enumerate(sales_orders)}
        units = []
        seen = set()
        sales_rows = []
        try:
            sales_rows = self._reader.get_open_sales_orders()
        except Exception:
            sales_rows = []

        by_so_rows: dict[str, list[dict]] = {}
        for rec in sales_rows:
            so = str(rec.get("SONO", "")).strip()
            if so:
                by_so_rows.setdefault(so, []).append(rec)

        for so in sales_orders:
            lines = by_so_rows.get(so, [])
            aerial_parts = [
                str(line.get("PARTNO", "")).strip()
                for line in lines
                if any(str(line.get("PARTNO", "")).strip().upper().startswith(p) for p in AERIAL_PREFIXES)
            ]
            parent_aerial = aerial_parts[0] if aerial_parts else ""
            for line in lines:
                part_number = str(line.get("PARTNO", "")).strip()
                if not part_number:
                    continue
                unit_type = self.classify_sales_part(part_number)
                description = str(line.get("DESSION", "")).strip()
                part = self._reader.get_part(part_number)
                if not part:
                    # A sales order may also contain freight or a memo without an inventory record.
                    continue
                description = str(part.get("DESCRIPT", "")).strip() or description
                model = _source_model_number(part)
                unit = {
                    "order_id": None,
                    "unit_id": f"{so}:{part_number}",
                    "unit_type": unit_type,
                    "aerial_id": part_number,
                    "part_number": part_number,
                    "sales_order": so,
                    "parent_aerial_id": "" if unit_type != "kit" else parent_aerial,
                    "description": description,
                    "model": model,
                    "model_prefix": ChecklistManager.source_model(description, model),
                    "customer_name": str(line.get("CUSTCORP", "")).strip(),
                    "customer_po": str(line.get("CUSTPONO", line.get("CUSTPO", ""))).strip(),
                    "account_no": str(line.get("ACCOUNTNO", "")).strip(),
                }
                dedupe = (
                    unit["unit_type"],
                    unit["part_number"].upper(),
                    unit["sales_order"],
                    unit.get("parent_aerial_id", ""),
                )
                if dedupe in seen:
                    continue
                seen.add(dedupe)
                units.append(unit)
        units.sort(
            key=lambda u: (
                so_rank.get(u.get("sales_order", ""), 9999),
                self.unit_type_priority(u.get("unit_type", "")),
                u.get("part_number", ""),
            )
        )
        return units

    def root_units(self, aerial_ids: list[str]) -> list[dict]:
        """Preserve earliest source-line identity for part-only book selections."""
        try:
            demands = sorted(
                self._planning.capture().demands,
                key=lambda demand: (demand.need_by_date is None, demand.need_by_date or "", demand.demand_id),
            )
        except Exception as exc:
            raise RuntimeError(f"Canonical Production Planning unavailable for Book Builder: {exc}") from exc
        units = []
        seen = set()
        for value in aerial_ids:
            part_number = str(value).strip().upper()
            if not part_number or part_number in seen:
                continue
            seen.add(part_number)
            matched = next((d for d in demands if d.root_part_number == part_number), None)
            if matched is not None:
                unit = next(
                    (
                        u
                        for u in self.sales_order_units([matched.sales_order])
                        if u["part_number"].upper() == part_number
                    ),
                    None,
                )
                if unit is not None:
                    unit["planning_demand_id"] = matched.demand_id
                    units.append(unit)
                    continue
            part = self._reader.get_part(part_number) or {}
            description = str(part.get("DESCRIPT", "")).strip()
            model = _source_model_number(part)
            units.append(
                {
                    "order_id": None,
                    "unit_id": part_number,
                    "unit_type": "aerial",
                    "aerial_id": part_number,
                    "part_number": part_number,
                    "sales_order": "",
                    "parent_aerial_id": "",
                    "description": description,
                    "model": description,
                    "model_prefix": ChecklistManager.source_model(description, model),
                    "customer_name": "",
                    "customer_po": "",
                    "account_no": "",
                }
            )
        return units

    def book_units(self, params: dict[str, Any]) -> list[dict]:
        """Resolve the two supported Book Builder selection modes."""
        aerial_parts = params.get("aerials", [])
        if aerial_parts:
            return self.root_units(aerial_parts)
        return self.sales_order_units(params.get("sales_order", []))

    def sales_order_parts(self, sales_orders: list[str], unit_types: Any = None) -> list[str]:
        """Resolve sales orders to root part numbers for reporting/explosions."""
        units = self.sales_order_units(sales_orders)
        units = self.filter_units_by_type(units, self.normalize_unit_types(unit_types))
        parts = []
        seen = set()
        for unit in units:
            pn = str(unit.get("part_number", "")).strip()
            if not pn:
                continue
            upn = pn.upper()
            if upn in seen:
                continue
            seen.add(upn)
            parts.append(pn)
        return parts

    def report_inputs(self, params: dict, *, calculate) -> dict:
        """Resolve scope before calculating complete demand; filtering comes later."""
        with self._planning.operation(context="Production Orders"):
            aerial_parts = params.get("aerials", [])
            so_list = params.get("sales_order", [])
            use_sales_order_scope = bool(so_list and not aerial_parts)
            unit_types = self.normalize_unit_types(params.get("unit_types"))
            if use_sales_order_scope:
                aerial_parts = self.sales_order_parts(so_list, params.get("unit_types"))
            elif aerial_parts and unit_types:
                units = self.filter_units_by_type(self.root_units(aerial_parts), unit_types)
                aerial_parts = [
                    str(unit["part_number"]).strip() for unit in units if str(unit.get("part_number", "")).strip()
                ]
            if not aerial_parts:
                return {"aerial_parts": [], "items": []}
            plan, items = calculate(
                aerial_parts,
                sales_orders=so_list if use_sales_order_scope else None,
            )
            return {
                "aerial_parts": aerial_parts,
                "plan": plan,
                "items": items,
                "table_id": report_table_id(params, plan, items),
            }

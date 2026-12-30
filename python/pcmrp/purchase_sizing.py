"""Read-only purchase sizing from the pinned part master and canonical shortage evidence."""

from __future__ import annotations

import math
import sqlite3
from collections.abc import Iterable, Mapping
from dataclasses import astuple, dataclass
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from typing import Any

from pcmrp.production_planning import net_shortage_quantity
from pcmrp.purchase_units import PACKAGE_UNITS, purchase_package, unit
from pcmrp.sourcing import SupplyMethod


def _decimal(value) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value))
    except (ValueError, InvalidOperation):
        return None
    return number if number.is_finite() else None


@dataclass(frozen=True)
class PartOrderTerms:
    part_number: str
    stock_unit: str | None
    purchase_unit: str | None
    ratio: str | None
    order_multiple: str | None
    standard_order: str | None
    unit_conflict: bool
    raw_stock_unit: str | None = None

    @classmethod
    def from_source(cls, number, row, observed_units):
        stock, purchase = unit(row.get("UNIT")), unit(row.get("POUNIT"))
        ratio, multiple = _decimal(row.get("PORATIO")), _decimal(row.get("ORDMULT"))
        standard = _decimal(row.get("ORDQTY"))
        # A missing ratio on equal labels may be displayed as one-to-one.
        # An explicit pack of packs keeps its recorded conversion.
        if ratio is None and row.get("PORATIO") is None and stock and stock == purchase:
            ratio = Decimal(1)
        # Only outstanding POs constrain the current terms. Line quantities never establish a pack.
        conflict = bool(observed_units - {purchase}) or (
            stock is not None and stock == purchase and ratio != 1 and not purchase_package(stock, purchase, ratio)
        )
        return cls(
            number,
            stock,
            purchase,
            str(ratio) if ratio is not None else None,
            str(multiple) if multiple is not None else None,
            str(standard) if standard is not None else None,
            conflict,
            str(row.get("UNIT", row.get("UOM")) or "").rstrip(),
        )

    @staticmethod
    def seal(connection: sqlite3.Connection, terms: Iterable[PartOrderTerms]):
        connection.execute(
            "CREATE TABLE source_part_order_terms (part_number TEXT PRIMARY KEY, stock_unit TEXT, "
            "purchase_unit TEXT, ratio TEXT, order_multiple TEXT, standard_order TEXT, unit_conflict INTEGER NOT NULL, "
            "raw_stock_unit TEXT)"
        )
        connection.executemany(
            "INSERT INTO source_part_order_terms VALUES (?,?,?,?,?,?,?,?)", (astuple(row) for row in terms)
        )

    @classmethod
    def read_page(cls, connection: sqlite3.Connection, numbers: list[str]) -> dict[str, PartOrderTerms]:
        if not numbers:
            return {}
        columns = {r[1] for r in connection.execute("PRAGMA table_info(source_part_order_terms)")}
        if not columns:
            return {}
        spelling = "raw_stock_unit" if "raw_stock_unit" in columns else "NULL"
        marks = ",".join("?" for _ in numbers)
        rows = connection.execute(
            f"SELECT part_number, stock_unit, purchase_unit, ratio, order_multiple, standard_order, unit_conflict, {spelling} "
            f"FROM source_part_order_terms WHERE part_number IN ({marks})",
            numbers,
        )
        return {row[0]: cls(*row) for row in rows}


def _json_number(value: Fraction):
    try:
        result = float(value)
    except OverflowError:
        return None
    return result if math.isfinite(result) and Fraction(str(result)) == value else None


def _stock_excess(planning: Mapping[str, Any], order_stock: Fraction) -> dict:
    targets = planning.get("stock_targets")
    if not targets or not targets["maximum"] or targets["shortage_to_minimum"] <= 0:
        return {}
    projected = Fraction(str(targets["minimum"])) - Fraction(str(targets["shortage_to_minimum"]))
    excess = projected + order_stock - Fraction(str(targets["maximum"]))
    amount = _json_number(excess) if excess > 0 else None
    return {"above_maximum_stock": amount} if amount is not None else {}


def purchase_sizing(planning: Mapping[str, Any], terms: PartOrderTerms | None, *, sourcing: SupplyMethod):
    """Round once per part, after the planner has allocated all demand and purchase supply."""
    stock = terms.stock_unit if terms else None
    if sourcing != "buy":
        # A stock unit still describes a shelf quantity. Supplier fields refer only to buying.
        terms = None
    ratio = _decimal(terms.ratio) if terms else None
    multiple = _decimal(terms.order_multiple) if terms else None
    standard = _decimal(terms.standard_order) if terms else None
    purchase = terms.purchase_unit if terms else None
    source = None
    if multiple is not None and multiple > 0:
        source = "pcmrp_order_multiple"
    elif (
        multiple in (None, 0) and stock and purchase_package(stock, purchase, ratio) and ratio is not None and ratio > 0
    ):
        source, multiple = "pcmrp_purchase_package", ratio
    result = {
        "stock_unit": stock,
        "purchase_unit": purchase,
        "stock_per_purchase_unit": float(ratio) if ratio and ratio > 0 else None,
        "order_multiple_stock": float(multiple) if multiple and multiple > 0 else None,
        "standard_order_stock": float(standard) if standard and standard > 0 else None,
        "rounded_stock_quantity": None,
        "purchase_quantity": None,
        "source": source,
        "review_reasons": [],
    }
    # Use the original net allocations when rounding to purchase lots. A large
    # stock refill and a small BOM fraction can share a rounded JSON display total.
    net_lines = planning["evidence"].get("shortages")
    shortage = (
        Fraction(net_shortage_quantity(net_lines)) if net_lines is not None else Fraction(str(planning["to_make"]))
    )
    if shortage == 0:
        return result | {"status": "no_shortage", "rounded_stock_quantity": 0, "purchase_quantity": 0}
    reasons = set()
    for supply in planning["evidence"]["supply"]:
        if supply["kind"] == "aggregate_on_order":
            reasons.add("purchase_supply_reconciliation")
        elif (
            supply["kind"] == "inventory_area" and supply["classification"] == "UNREVIEWED" and supply["quantity"] != 0
        ):
            reasons.add("unreviewed_inventory")
        elif supply["kind"] == "purchase_line" and supply["open_commitment"] and not supply["eligible"]:
            reasons.update(supply["reason_codes"])
    if reasons:
        return result | {"status": "review_supply", "review_reasons": sorted(reasons)}
    if sourcing == "make":
        return result | {"status": "make_in_house"}
    if sourcing == "review":
        return result | {"status": "review_sourcing", "review_reasons": ["sourcing_unknown"]}
    if terms and (
        terms.unit_conflict or (multiple is not None and multiple < 0) or (standard is not None and standard < 0)
    ):
        return result | {"status": "review_units", "review_reasons": ["conflicting_order_terms"]}
    same_unit_minimum = stock and stock == purchase and ratio == 1 and standard is not None and standard > 0
    if not source and not same_unit_minimum:
        # The stated minimum is already in stock units. It can establish a lower
        # bound on overstock even when the purchasing conversion is unknown.
        if stock and standard is not None and standard > 0:
            result.update(_stock_excess(planning, Fraction(standard)))
        return result | {"status": "unknown_pack", "review_reasons": ["order_multiple_unknown"]}
    if not stock or not purchase or ratio is None or ratio <= 0:
        return result | {"status": "review_units", "review_reasons": ["purchase_unit_unverified"]}
    # A standard order sets a floor. Only a known order multiple or whole
    # purchasing package rounds that quantity to a lot.
    rounded = shortage if source == "pcmrp_order_multiple" else max(shortage, Fraction(standard or 0))
    if source:
        increment = Fraction(multiple)
        purchase_increment = increment / Fraction(ratio)
        if purchase in PACKAGE_UNITS and purchase_increment.denominator != 1:
            return result | {"status": "review_units", "review_reasons": ["conflicting_order_terms"]}
        rounded = math.ceil(rounded / increment) * increment
    elif purchase in PACKAGE_UNITS:
        rounded = Fraction(math.ceil(rounded))
    stock_quantity, purchase_quantity = _json_number(rounded), _json_number(rounded / Fraction(ratio))
    if stock_quantity is None or purchase_quantity is None:
        return result | {"status": "review_units", "review_reasons": ["inexact_purchase_conversion"]}
    return result | {
        **_stock_excess(planning, rounded),
        "status": "sized",
        "rounded_stock_quantity": stock_quantity,
        "purchase_quantity": purchase_quantity,
    }

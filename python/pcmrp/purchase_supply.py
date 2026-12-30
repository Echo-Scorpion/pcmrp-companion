"""Read PCMRP purchase balances from one admitted source generation.

No Companion upserts or purchase operations live here. The caller must supply
the protected, byte-verified generation; this decoder does not publish it.
"""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

from pcmrp.production_planning import PurchaseSupplySnapshot
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.purchase_units import unit
from pcmrp.reader import PcmrpReader
from pcmrp.source_dates import parse_source_date

PURCHASE_FIELDS = frozenset(
    {"PONO", "ITEMNO", "PARTNO", "ONORDER", "QTYREC", "COMPLETE", "DLRYDATE", "UNIT", "DRVSONO", "DRVITEMNO"}
)
PURCHASE_FLAGS = frozenset({"MRPLOCK"})
PURCHASE_READ_FIELDS = PURCHASE_FIELDS | PURCHASE_FLAGS
PART_FIELDS = frozenset({"PARTNO", "PORATIO", "UNIT", "POUNIT"})


class PurchaseSourceError(ValueError):
    """Reject an ambiguous generation rather than inventing incoming supply."""


@dataclass(frozen=True)
class PurchaseSourceExclusion:
    supply_id: str
    part_number: str
    reason: str


@dataclass(frozen=True)
class PurchaseSourceCapture:
    supply: tuple[PurchaseSupplySnapshot, ...]
    exclusions: tuple[PurchaseSourceExclusion, ...]
    closed_rows: int
    fulfilled_rows: int
    historical_duplicate_keys: int
    order_terms: tuple[PartOrderTerms, ...]
    date_locked_ids: tuple[str, ...] = ()


def purchase_identity(po_number, item_number):
    return "pcmrp-po-line:" + ":".join(quote(value, safe="") for value in (po_number, item_number))


def read_purchase_supply(reader: PcmrpReader) -> PurchaseSourceCapture:
    """Require even an empty PURCHASE table to have the selected source schema."""
    rows = reader.read_table_fields(
        "PURCHASE", PURCHASE_READ_FIELDS, required_fields=PURCHASE_FIELDS, optional_logicals=PURCHASE_FLAGS
    )
    parts = reader.read_table_fields("PARTMAST", PART_FIELDS | {"ORDMULT", "ORDQTY"}, required_fields=PART_FIELDS)
    return project_purchase_supply(rows, parts)


def _text(row: Mapping[str, Any], field: str) -> str:
    value = row.get(field)
    if not isinstance(value, str):
        raise PurchaseSourceError(f"Invalid purchase source text field: {field}")
    return value.strip().upper()


def _number(value: Any) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise PurchaseSourceError("Invalid purchase source quantity or ratio")
    try:
        number = Decimal(str(value))
    except InvalidOperation as exc:
        raise PurchaseSourceError("Invalid purchase source quantity or ratio") from exc
    if not number.is_finite() or number < 0 or number > Decimal("9999999999"):
        raise PurchaseSourceError("Purchase source quantity or ratio outside bounds")
    return number


def _delivery_date(value: Any) -> str | None:
    if value is None or type(value) is date:
        return value.isoformat() if value else None
    if isinstance(value, str):
        text = value.strip()
        # FoxPro character date controls also store an empty slash mask.
        if not text or re.fullmatch(r"\s*/\s*/\s*", text):
            return None
        if re.fullmatch(r"\d{2}/\d{2}/\d{4}", text):
            parsed = parse_source_date(text)
            if parsed is not None:
                return parsed.isoformat()
    raise PurchaseSourceError("Invalid purchase delivery date")


def _stock_ratio(row: Mapping[str, Any], part: Mapping[str, Any]) -> Decimal:
    ratio = _number(part.get("PORATIO"))
    if ratio == 0:
        raise PurchaseSourceError("Purchase unit ratio must be positive")
    unit, purchase_unit, stock_unit = _text(row, "UNIT"), _text(part, "POUNIT"), _text(part, "UNIT")
    # In a one-to-one record, either configured label establishes the same
    # quantity. A non-unit ratio needs the exact purchase label before scaling.
    if ratio != 1:
        if not unit or not purchase_unit or unit != purchase_unit:
            raise PurchaseSourceError("Purchase unit conversion is ambiguous")
    elif unit and (purchase_unit or stock_unit) and unit not in (purchase_unit, stock_unit):
        raise PurchaseSourceError("Purchase unit conversion is ambiguous")
    return ratio


def project_purchase_supply(
    rows: Iterable[Mapping[str, Any]], parts: Iterable[Mapping[str, Any]]
) -> PurchaseSourceCapture:
    """Project current balances; retain history in the source, not the allocator.

    Closed duplicate keys are counted as historical evidence. Any duplicate
    involving an open line blocks the whole projection. Unknown inventory parts
    are explicit exclusions (e.g. non-inventory services), never matched by text.
    """
    part_by_number = {}
    for part in parts:
        key = _text(part, "PARTNO")
        if not key or key in part_by_number:
            raise PurchaseSourceError("Missing or duplicate inventory part identity")
        part_by_number[key] = part
    active = []
    outstanding_units = defaultdict(set)
    keys = Counter()
    closed = fulfilled = 0
    for row in rows:
        key = _text(row, "PONO"), _text(row, "ITEMNO")
        status = _text(row, "COMPLETE")
        keys[key] += 1
        if status == "Y":
            closed += 1
        elif status == "N":
            active.append((key, row))
        else:
            raise PurchaseSourceError("Unknown purchase completion state")
    supply = []
    date_locked_ids = []
    exclusions = []
    for key, row in active:
        if not all(key) or keys[key] != 1:
            raise PurchaseSourceError("Missing or ambiguous open purchase line identity")
        supply_id = purchase_identity(*key)
        part_number = _text(row, "PARTNO")
        if not part_number:
            raise PurchaseSourceError("Open purchase has no part identity")
        ordered, received = _number(row.get("ONORDER")), _number(row.get("QTYREC"))
        if received >= ordered:
            fulfilled += 1
            continue
        if _text(row, "DRVSONO") or _text(row, "DRVITEMNO"):
            raise PurchaseSourceError("Purchase source has an unresolved demand reference")
        part = part_by_number.get(part_number)
        if part is None:
            exclusions.append(PurchaseSourceExclusion(supply_id, part_number, "part_absent_from_inventory"))
            continue
        ratio = _stock_ratio(row, part)
        if purchase_unit := unit(row["UNIT"]):
            outstanding_units[part_number].add(purchase_unit)
        # Multiply both cumulative quantities, then let the canonical allocator
        # subtract receipts once. Decimal avoids a second floating multiplication.
        stock_ordered, stock_received = float(ordered * ratio), float(received * ratio)
        if (
            not math.isfinite(stock_ordered)
            or not math.isfinite(stock_received)
            or Decimal(str(stock_ordered)) != ordered * ratio
            or Decimal(str(stock_received)) != received * ratio
        ):
            raise PurchaseSourceError("Converted purchase quantity exceeds canonical precision")
        # MRPLOCK affects the native date comparison. It is neither a hold
        # nor a change to the quantity Companion can count under ADR-011.
        if row.get("MRPLOCK") is True:
            date_locked_ids.append(supply_id)
        supply.append(
            PurchaseSupplySnapshot(
                supply_id=supply_id,
                part_number=part_number,
                quantity_ordered=stock_ordered,
                quantity_received=stock_received,
                available_date=_delivery_date(row.get("DLRYDATE")),
                status="PARTIAL" if received else "OPEN",
            )
        )
    return PurchaseSourceCapture(
        tuple(sorted(supply, key=lambda item: item.supply_id)),
        tuple(sorted(exclusions, key=lambda item: item.supply_id)),
        closed,
        fulfilled,
        sum(count > 1 for count in keys.values()),
        tuple(PartOrderTerms.from_source(key, part, outstanding_units[key]) for key, part in part_by_number.items()),
        tuple(sorted(date_locked_ids)),
    )

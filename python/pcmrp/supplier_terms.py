"""Export only the Purchasing supplier facts from a verified, read-only pc/MRP cut.

PARTVEND price breaks are in PO units and its prices are per stock unit (pc/MRP
manual, Inventory Vendor Costs). A vendor's mailing address is not the buyer's
delivery site. No customer/contact details or raw DBFs leave the reader.
"""

import argparse
import json
import os
import re
import tempfile
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from pcmrp.purchase_units import purchase_package, unit
from pcmrp.reader import PcmrpReader

_PART_FIELDS = frozenset({"PARTNO", "UNIT", "POUNIT", "PORATIO"})
_VENDOR_FIELDS = frozenset(
    {"PARTNO", "VENDID", "VENDNAME", "VENDPN", "VENDCURNCY", "VENDLEAD", "PRICEDATE", "PREFER"}
    | {f"STDCOST{i}" for i in range(1, 16)}
    | {f"QTYL{i}" for i in range(2, 16)}
)
_ADDRESS_FIELDS = frozenset({"ID", "TYPE", "STATUS", "NAME", "TERMS"})
_FIELDS = {"PARTMAST": _PART_FIELDS, "PARTVEND": _VENDOR_FIELDS, "ADDRBOOK": _ADDRESS_FIELDS}
_MAX_FILE_BYTES = 256 * 1024 * 1024
_SID = re.compile(r"S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}")


def _positive(number):
    return number is not None and number > 0


def _text(value):
    return value.strip() or None if isinstance(value, str) else None


def _number(value):
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _price_breaks(row, ratio):
    # Zero is pc/MRP's default for an unfilled cost, not evidence of a free item.
    breaks = []
    base = row["STDCOST1"]
    if _positive(base):
        breaks.append({"minimum_stock": "0", "minimum_purchase": "0", "price_per_stock_unit": _number(base)})
    base_reference = breaks.copy()
    minimum = Decimal(0)
    for level in range(2, 16):
        threshold, price = row[f"QTYL{level}"], row[f"STDCOST{level}"]
        if not threshold and not price:
            continue
        if not _positive(price) or not _positive(threshold) or threshold <= minimum:
            return base_reference, "The pc/MRP price breaks are incomplete or conflict. Verify volume pricing."
        minimum = threshold
        breaks.append(
            {
                "minimum_stock": _number(threshold * ratio) if ratio is not None else None,
                "minimum_purchase": _number(threshold),
                "price_per_stock_unit": _number(price),
            }
        )
    if minimum and ratio is None:
        return breaks, "Price breaks are in pc/MRP purchase units. The stock conversion is not verified."
    return breaks, None


def _review_membership(supplier, relationships, addresses, part_unique):
    if not part_unique:
        return "Multiple pc/MRP part records match this part number."
    if not supplier:
        return "The part–vendor link has no vendor ID."
    if len(relationships) != 1:
        return "Multiple pc/MRP part–vendor links match this vendor ID."
    if len(addresses) != 1:
        return "The vendor ID has no unique address-book record."
    address = addresses[0]
    role, status = unit(address["TYPE"]), unit(address["STATUS"])
    if role == "DIS" or status == "DIS":
        return "This supplier is discontinued in pc/MRP."
    if role != "VEN":
        return "The address-book record does not have the VEN vendor type."
    if status not in {None, "APP"}:
        return f"Review the supplier's pc/MRP status ({status}) before choosing it."
    if not _text(address["NAME"]):
        return "The vendor address-book record has no name."
    return None


def _option(supplier, relationships, addresses, ratio, part_unique):
    reason = _review_membership(supplier, relationships, addresses, part_unique)
    row = relationships[0] if len(relationships) == 1 else {}
    # Only disclose address-book fields for an exact vendor role. Other roles may be private contacts.
    address = addresses[0] if len(addresses) == 1 and unit(addresses[0]["TYPE"]) == "VEN" else {}
    name = _text(address.get("NAME")) or _text(row.get("VENDNAME")) or supplier or "Unidentified supplier"
    breaks, price_review = _price_breaks(row, ratio) if row else ([], None)
    # STDCOST is stored in base currency. The alternate-currency module can display
    # converted prices; VENDCURNCY alone provides neither a rate nor a converted quote.
    price_date = row.get("PRICEDATE")
    lead = row.get("VENDLEAD")
    return {
        "supplier_id": supplier,
        "name": name,
        "vendor_part_number": _text(row.get("VENDPN")),
        "selectable": reason is None,
        "review_reason": reason or price_review,
        "source_status": _text(address.get("STATUS")),
        "payment_terms": _text(address.get("TERMS")),
        "currency": None,
        "price_breaks": breaks,
        "lead_time_days": _number(lead) if _positive(lead) else None,
        "price_date": price_date.isoformat() if price_date else None,
        "ship_to_address": None,
    }


def project_suppliers(parts, relationships, addresses, *, for_posting=False):
    """Keep exact part/vendor identities and report uncertain matches without choosing one."""
    part_rows, address_rows = defaultdict(list), defaultdict(list)
    for row in parts:
        part_rows[unit(row["PARTNO"])].append(row)
    for row in addresses:
        address_rows[unit(row["ID"])].append(row)
    by_part = defaultdict(lambda: defaultdict(list))
    for row in relationships:
        part = unit(row["PARTNO"])
        if part and part in part_rows:
            by_part[part][unit(row["VENDID"]) or ""].append(row)

    result = {}
    for part, suppliers in by_part.items():
        masters = part_rows[part]
        master = masters[0] if len(masters) == 1 else {}
        stock, purchase = unit(master.get("UNIT")), unit(master.get("POUNIT"))
        ratio = master.get("PORATIO")
        # The native PO writer uses UNIT for a blank POUNIT and requires
        # a real PORATIO. A display-only inference is not posting evidence.
        if for_posting and not purchase and ratio == 1:
            purchase = stock
        elif not for_posting and ratio is None and stock and stock == purchase:
            ratio = Decimal(1)
        package = purchase_package(stock, purchase, ratio)
        if not stock or not purchase or not _positive(ratio) or (stock == purchase and ratio != 1 and not package):
            ratio = None
        # ORDMULT and the minimum order are planning constraints, not the contents of a pack.
        priorities = sorted(suppliers, key=lambda key: (min(r["PREFER"] or 999999 for r in suppliers[key]), key))
        options = [
            _option(supplier, suppliers[supplier], address_rows.get(supplier, []), ratio, len(masters) == 1)
            for supplier in priorities
        ]
        result[part] = {
            "status": "available",
            "stock_unit": stock,
            "purchase_unit": purchase,
            "stock_per_purchase_unit": _number(ratio) if ratio is not None else None,
            "pack_size_stock": _number(ratio) if package and ratio is not None else None,
            "options": options,
        }
    return result


def _file_state(source):
    state = []
    for table in _FIELDS:
        path = source / f"{table}.DBF"
        info = path.stat()
        if not path.is_file() or not 0 < info.st_size <= _MAX_FILE_BYTES:
            raise ValueError(f"Invalid {table} source size or file kind")
        state.append((info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns))
    return state


def _read_projection(reader):
    return {
        table: reader.read_table_fields(table, fields, required_fields=fields, exact_scalars_only=True)
        for table, fields in _FIELDS.items()
    }


def read_verified_supplier_parts(reader):
    """Project an already admitted, immutable source without re-reading it."""
    rows = _read_projection(reader)
    return project_suppliers(rows["PARTMAST"], rows["PARTVEND"], rows["ADDRBOOK"], for_posting=True)


def read_supplier_parts(source):
    reader = PcmrpReader(str(source))
    before = _file_state(source)
    rows = _read_projection(reader)
    if _file_state(source) != before or _read_projection(reader) != rows or _file_state(source) != before:
        raise ValueError("pc/MRP changed during the supplier read. Retry the refresh.")
    return project_suppliers(rows["PARTMAST"], rows["PARTVEND"], rows["ADDRBOOK"])


def export_catalog(source: Path, output: Path, *, service_instance: str, actor_sid: str):
    if str(UUID(service_instance)) != service_instance or not _SID.fullmatch(actor_sid):
        raise ValueError("Expected a canonical service UUID and a Windows operator SID")
    if output.resolve().is_relative_to(source.resolve()):
        raise ValueError("The supplier catalog destination must be outside pc/MRP")
    parts = read_supplier_parts(source)
    catalog = {
        "schema_version": 2,
        "service_instance": service_instance,
        "actor_sid": actor_sid,
        "captured_at": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "parts": parts,
    }
    pending = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, encoding="utf-8", delete=False) as target:
            pending = Path(target.name)
            json.dump(catalog, target, allow_nan=False, separators=(",", ":"), ensure_ascii=False)
            target.flush()
            os.fsync(target.fileno())
        os.replace(pending, output)
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--service-instance", required=True)
    parser.add_argument("--actor-sid", required=True)
    args = parser.parse_args()
    export_catalog(args.source, args.output, service_instance=args.service_instance, actor_sid=args.actor_sid)


if __name__ == "__main__":
    main()

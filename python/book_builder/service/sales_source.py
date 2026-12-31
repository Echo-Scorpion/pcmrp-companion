"""Read the same verified, open SALES lines as the Book picker. Never open a native DBF here."""

import re
from collections import defaultdict
from decimal import Decimal
from threading import Lock

from pcmrp.models import AERIAL_PREFIXES
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.search import SearchQuery
from pcmrp.source_dates import parse_source_date

from .sales_domain import normalized, number
from .sales_values import SalesConflict, SalesNativeLine, SalesSourcePart

# Match PlanningSnapshot.backlog_aerials. A model prefix alone doesn't identify a serial.
_SERIAL = re.compile(rf"(?:{'|'.join(AERIAL_PREFIXES)})[0-9]+")


def _clean(s):
    return str(s or "").strip()


def po_keys(account, name, reference):
    po = normalized(reference)
    if not po:
        return set()
    return {(tag, normalized(key), po) for tag, key in (("account", account), ("name", name)) if key}


def serial_keys(part, serial):
    identities = {normalized(serial)} if serial else set()
    if _SERIAL.fullmatch(part):
        identities.add(part)
    return identities


def order_keys(document):
    keys = po_keys(document.account_number, document.customer, document.customer_po)
    serials = set()
    for line in document.lines:
        selected = serial_keys(line.part_number, line.serial)
        if selected & serials:
            raise SalesConflict("sales_duplicate")
        serials.update(selected)
    return keys, serials


def _part_index(reader):
    stock = {}
    conn = reader.snapshot.conn
    result = {}
    rows = conn.execute("SELECT partno,descript,part_assy,uom FROM partmast ORDER BY partno").fetchall()
    for pos in range(0, len(rows), 500):
        keys = [_clean(row[0]).upper() for row in rows[pos : pos + 500]]
        stock.update(PartOrderTerms.read_page(conn, keys))
    for original, description, classification, unit in rows:
        part = _clean(original).upper()
        if not part:
            continue
        if part in result:
            # Never select among ambiguous master records.
            result[part] = None
            continue
        kind = _clean(classification).upper()
        label = (stock[part].stock_unit if part in stock else None) or _clean(unit).upper()
        result[part] = SalesSourcePart(
            part_number=part,
            description=_clean(description),
            unit=label,
            part_assy=kind,
            backlog=kind != "A" and bool(_SERIAL.fullmatch(part)),
        )
    return {key: item for key, item in result.items() if item}


class SalesCatalog:
    """An immutable source selection, detached from the SQLite reader and any employee permissions."""

    def __init__(self, reader):
        self.parts = _part_index(reader)
        self.orders = defaultdict(list)
        self.references = set()
        self.serials = set()
        self.unidentified = set()
        occurrences = defaultdict(int)
        for row in reader.get_open_sales_orders():
            order = _clean(row.get("SONO"))
            part = _clean(row.get("PARTNO")).upper()
            if not order or not part:
                continue
            customer = _clean(row.get("CUSTCORP"))
            account = _clean(row.get("ACCOUNTNO") or row.get("ACCTNO"))
            po = _clean(row.get("CUSTPONO") or row.get("CUSTPO"))
            serial = _clean(row.get("SERIAL"))
            ordered = Decimal(str(row.get("QTYORD") or 0))
            filled = Decimal(str(row.get("QTYFILL") or 0))
            if not ordered.is_finite() or not filled.is_finite() or ordered <= filled:
                continue
            occurrences[order, part] += 1
            master = self.parts.get(part)
            self.orders[order].append(
                SalesNativeLine(
                    source_line_id=f"demand:{order}:{part}:{occurrences[order, part]}",
                    order_number=order,
                    customer=customer,
                    account_number=account,
                    customer_po=po,
                    part_number=part,
                    description=_clean(row.get("DESSION")),
                    unit=master.unit if master else "",
                    part_assy=master.part_assy if master else "",
                    backlog=master.backlog if master else bool(_SERIAL.fullmatch(part)),
                    serial=serial,
                    ordered_on=parse_source_date(row.get("ORDERDATE")),
                    required_on=parse_source_date(row.get("DATEREQ")),
                    ship_date=parse_source_date(row.get("DATESHIP")),
                    quantity=number(ordered),
                    fulfilled=number(filled),
                    remaining=number(ordered - filled),
                )
            )
            self.references.update(po_keys(account, customer, po))
            self.serials.update(serial_keys(part, serial))
            self.unidentified.add(normalized(order))
            if po and not (account or customer):
                self.unidentified.add(normalized(po))

    def search(self, query):
        matcher = SearchQuery(query.query)
        result = []
        for order, lines in self.orders.items():
            if query.order_number and order != query.order_number:
                continue
            # A match on a single part returns its sibling lines too, just like the existing picker.
            if matcher.matches(
                order,
                *(
                    field
                    for item in lines
                    for field in (
                        item.customer,
                        item.account_number,
                        item.customer_po,
                        item.serial,
                        item.part_number,
                        item.description,
                    )
                ),
            ):
                result.extend(lines)
        return len(result), tuple(result[query.offset : query.offset + query.limit])

    def find_parts(self, query):
        matcher = SearchQuery(query.query)
        matches = [p for p in self.parts.values() if matcher.matches(p.part_number, p.description)]
        return len(matches), tuple(matches[query.offset : query.offset + query.limit])

    def blocked(self, document):
        duplicate = normalized(document.customer_po) in self.unidentified or bool(
            po_keys(document.account_number, document.customer, document.customer_po) & self.references
        )
        result = {}
        for item in document.lines:
            master = self.parts.get(item.part_number)
            if duplicate:
                result[item.line_id] = "native_order"
            elif serial_keys(item.part_number, item.serial) & self.serials:
                result[item.line_id] = "native_serial"
            elif not master:
                result[item.line_id] = "part_missing"
            elif not master.unit or master.unit != item.unit.upper():
                result[item.line_id] = "stock_unit"
            elif master.backlog:
                result[item.line_id] = "aerial_backlog"
        return result


class SalesLookup:
    """At most one detached catalog. Reads are authorized before acquisition and checked again on return."""

    def __init__(self, publications, build=SalesCatalog):
        self._build = build
        self._sources = publications
        self._lock = Lock()
        self._current = None

    def get(self, generation_id):
        if generation_id is None:
            raise SalesConflict("sales_source_changed")
        with self._lock:
            if not self._current or self._current[0] != generation_id:
                generation = self._sources.retained(generation_id).generation
                with generation.open_reader() as (reader, _):
                    self._current = (generation_id, generation.captured_at, self._build(reader))
            return self._current[1:]

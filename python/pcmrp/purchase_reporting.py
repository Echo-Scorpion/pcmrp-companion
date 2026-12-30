"""Narrow buyer history from the same protected cut as MRP. Never allocate from history."""

import json
from decimal import Decimal, InvalidOperation
from string import ascii_lowercase, ascii_uppercase
from threading import Lock
from typing import Literal, get_args

from .purchase_supply import (
    PART_FIELDS,
    PURCHASE_FIELDS,
    PURCHASE_FLAGS,
    PURCHASE_READ_FIELDS,
    project_purchase_supply,
    purchase_identity,
    read_purchase_supply,
)
from .search import SearchQuery
from .source_dates import parse_source_date
from .supplier_terms import read_verified_supplier_parts

HISTORY_FIELDS = PURCHASE_READ_FIELDS | {
    "ACCOUNTNO",
    "VENDOR1",
    "PODATE",
    "DATERECVD",
    "COST",
    "TERMS",
    "ALTCUR",
    "REJQTY",
    "CONTRACT",
    "ORDATEREQ",
    "ORSHIPDATE",
    "RVSHIPDATE",
    "CONFIRMED",
    "FREIGHT",
    "DISCOUNT",
    "TAXR",
}
STATES = {
    "open": "status IN ('open','partial')",
    "partial": "status='partial'",
    "late": "status IN ('open','partial') AND due_date < :day",
    "undated": "status IN ('open','partial') AND due_date IS NULL",
    "excluded": "status='excluded'",
    "history": "1",
}
DeliveryOutcome = Literal["on_time", "late", "missing", "closed_short", "open_overdue", "open", "excluded"]
_OUTCOMES = get_args(DeliveryOutcome)
_OUTCOME_CODE = {name: index for index, name in enumerate(_OUTCOMES)}
_LINE_ORDER = "due_date IS NULL,due_date,po_number DESC,item_number"
_SQLITE_NOCASE = str.maketrans(ascii_uppercase, ascii_lowercase)
_SUPPLIER_NAME_WIDTH = 41
_MAIL_FIELD_STARTS = (41, 82, 123, 164, 194, 214, 224)


def capture_purchases(reader):
    """Read quantity and cost once. An unsupported optional column must not stop MRP refresh."""
    try:
        rows = reader.read_table_fields(
            "PURCHASE",
            HISTORY_FIELDS,
            required_fields=PURCHASE_FIELDS,
            exact_scalars_only=True,
            optional_logicals=PURCHASE_FLAGS,
        )
    except (ValueError, InvalidOperation, OverflowError):
        # Canonical purchase schema and source verification remain mandatory.
        return read_purchase_supply(reader), None, None
    parts = reader.read_table_fields("PARTMAST", PART_FIELDS | {"ORDMULT", "ORDQTY"}, required_fields=PART_FIELDS)
    return (
        project_purchase_supply(rows, parts),
        rows,
        {_text(part, "PARTNO").upper(): _text(part, "UNIT") for part in parts},
    )


def _text(row, name):
    raw = row.get(name)
    return raw.strip() if isinstance(raw, str) else ""


def _recorded_supplier_name(raw):
    """Read the name recorded on the PO, independent of today's supplier directory."""
    if not isinstance(raw, str) or len(raw) > 254:
        return ""
    raw = raw.rstrip(" ")
    if len(raw) > _SUPPLIER_NAME_WIDTH:
        # 9.70P VENDOR1 packs four 41-character fields, then city/state/zip/country.
        # Older snapshots kept the entire field. Require aligned padding before
        # splitting a long value, never a street-name guess or the first two spaces.
        if not any(
            len(raw) > start and raw[start - 2 : start] == "  " and raw[start] != " " for start in _MAIL_FIELD_STARTS
        ):
            return ""
        raw = raw[:_SUPPLIER_NAME_WIDTH]
    return raw.strip() if raw.isprintable() else ""


def _number(value):
    if not isinstance(value, (int, Decimal)) or isinstance(value, bool):
        return None
    decimal = Decimal(value)
    return format(decimal.normalize(), "f") if decimal.is_finite() else None


def _date(value):
    observed = parse_source_date(value)
    return observed.isoformat() if observed else None


def _lines(rows, units, purchases):
    supply = {row.supply_id: row for row in purchases.supply}
    excluded = {row.supply_id for row in purchases.exclusions}
    for item in rows:
        po = _text(item, "PONO").upper()
        line = _text(item, "ITEMNO").upper()
        part = _text(item, "PARTNO").upper()
        key = purchase_identity(po, line)
        active = supply.get(key)
        status = (
            "closed"
            if _text(item, "COMPLETE").upper() == "Y"
            else active.status.lower()
            if active
            else "excluded"
            if key in excluded
            else "fulfilled"
        )
        yield (
            po,
            line,
            part,
            _text(item, "ACCOUNTNO").upper(),
            _recorded_supplier_name(item.get("VENDOR1")),
            _date(item.get("PODATE")),
            _date(item.get("DLRYDATE")),
            _date(item.get("DATERECVD")),
            _text(item, "TERMS"),
            _text(item, "UNIT").upper() or None,
            units.get(part) or None,
            _number(item.get("ONORDER")),
            _number(item.get("QTYREC")),
            _number(active.outstanding_quantity) if active else None,
            _number(item.get("COST")),
            _text(item, "ALTCUR") or None,
            status,
            _number(item.get("REJQTY")),
            _text(item, "CONTRACT") or None,
            _date(item.get("ORDATEREQ")),
            _date(item.get("ORSHIPDATE")),
            _date(item.get("RVSHIPDATE")),
            item.get("CONFIRMED") if isinstance(item.get("CONFIRMED"), bool) else None,
            _number(item.get("FREIGHT")),
            _number(item.get("DISCOUNT")),
            _number(item.get("TAXR")),
        )


def seal_purchase_reporting(connection, reader, purchases, rows, units, *, suppliers):
    # Preserve the canonical supply schema and immutable planning identifiers.
    # The optional reporting table also works without a cost/history projection.
    if purchases.date_locked_ids:
        connection.execute("CREATE TABLE source_purchase_date_locks (supply_id TEXT PRIMARY KEY)")
        connection.executemany(
            "INSERT INTO source_purchase_date_locks VALUES (?)",
            ((key,) for key in purchases.date_locked_ids),
        )
    if rows is not None:
        connection.execute(
            """CREATE TABLE source_purchase_history (
                po_number TEXT, item_number TEXT, part_number TEXT, supplier_id TEXT, supplier_name TEXT,
                order_date TEXT, due_date TEXT, last_receipt TEXT, terms TEXT,
                unit TEXT, stock_unit TEXT, ordered TEXT, received TEXT, stock_open TEXT,
                cost TEXT, alternate_currency TEXT, status TEXT, rejected TEXT, related_document TEXT,
                original_required TEXT, original_ship TEXT, revised_ship TEXT, acknowledged INTEGER,
                freight TEXT, discount_percent TEXT, tax_percent TEXT
            )"""
        )
        connection.executemany(
            "INSERT INTO source_purchase_history VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            _lines(rows, units, purchases),
        )
        connection.execute("CREATE INDEX buyer_order_status ON source_purchase_history (status,due_date)")
        connection.execute("CREATE INDEX buyer_order_part ON source_purchase_history (part_number,order_date)")
        connection.execute("CREATE INDEX buyer_order_vendor ON source_purchase_history (supplier_id,order_date)")
    if suppliers:
        try:
            projected = read_verified_supplier_parts(reader)
        except (ValueError, InvalidOperation, OverflowError):
            # Fail closed for terms, not for the independently validated open-supply projection.
            connection.execute("CREATE TABLE invalid_supplier_terms (singleton INTEGER)")
            return
        connection.execute("CREATE TABLE source_supplier_terms (part_number TEXT PRIMARY KEY, terms TEXT NOT NULL)")
        connection.executemany(
            "INSERT INTO source_supplier_terms VALUES (?,?)",
            ((part, json.dumps(terms, separators=(",", ":"), allow_nan=False)) for part, terms in projected.items()),
        )


def _exists(connection, name):
    return connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()


def purchase_date_locks(connection):
    if not _exists(connection, "source_purchase_date_locks"):
        return frozenset()
    return frozenset(row[0] for row in connection.execute("SELECT supply_id FROM source_purchase_date_locks"))


def supplier_terms(connection, part_number):
    if not _exists(connection, "source_supplier_terms"):
        return {"status": "invalid" if _exists(connection, "invalid_supplier_terms") else "not_captured"}
    row = connection.execute("SELECT terms FROM source_supplier_terms WHERE part_number=?", (part_number,)).fetchone()
    return json.loads(row[0]) if row else {"status": "no_match"}


def _quantity_gap(status, ordered, received) -> DeliveryOutcome | None:
    """Compare cumulative PO units exactly. Null means the entire line was received."""
    try:
        quantity, delivered = Decimal(ordered), Decimal(received)
    except (InvalidOperation, TypeError):
        return "missing"
    if not quantity.is_finite() or not delivered.is_finite() or quantity <= 0 or delivered < 0:
        return "missing"
    if delivered < quantity:
        return "closed_short" if status == "closed" else "missing"
    return None


def _sum_columns(names):
    return ", ".join(f"coalesce(sum({key}),0) AS {key}" for key in names)


def _evidence(where, params):
    # An unrestricted supplier-index scan makes a random table lookup for
    # every historical line. Keep the exact vendor/part lookup indexes useful.
    scan = "" if "supplier_id" in params or "part_number" in params else "NOT INDEXED"
    # Duplicate PO/item keys must stay ambiguous when a search, date range
    # or supplier filter hides the other record. Equal positive whole-number
    # strings prove a full delivery directly. Compare all other values as Decimal.
    # Keep the recorded dates on open commitments, but a due date before the
    # PO cannot establish whether the supplier delivered on time.
    return f"""WITH duplicates AS MATERIALIZED (
            SELECT po_number, item_number FROM source_purchase_history
            GROUP BY po_number, item_number HAVING count(*)>1
        ), evidence AS NOT MATERIALIZED (
            SELECT rowid AS source_row, coalesce(trim(supplier_id),'') AS supplier_id,
                   nullif(recorded_supplier_name(supplier_name),'') AS supplier_name,
                   status, due_date, po_number, item_number,
                   CASE WHEN status='excluded' OR coalesce(trim(supplier_id),'')='' OR po_number=''
                        OR item_number='' OR part_number=''
                        OR (po_number,item_number) IN duplicates THEN 'excluded'
                        WHEN status IN ('open','partial')
                        THEN CASE WHEN due_date<:day THEN 'open_overdue' ELSE 'open' END
                        ELSE coalesce(
                            CASE WHEN ordered=received AND ordered GLOB '[1-9]*' AND ordered NOT GLOB '*[^0-9]*'
                                 THEN NULL ELSE purchase_quantity_gap(status,ordered,received) END,
                                 CASE WHEN due_date IS NULL OR last_receipt IS NULL OR last_receipt>:day
                                      OR last_receipt<order_date OR due_date<order_date THEN 'missing'
                                 WHEN last_receipt<=due_date THEN 'on_time' ELSE 'late' END)
                   END AS outcome
            FROM source_purchase_history {scan} WHERE {where}
        )"""


def _finish_counts(row):
    row["total"] = sum(row[key] for key in _OUTCOMES)
    row["eligible"] = row["on_time"] + row["late"]
    return row


def _supplier_key(row):
    # Use SQLite NOCASE ordering even when names contain non-ASCII letters.
    identity = row["supplier_id"]
    return not identity, (row["supplier_name"] or identity).translate(_SQLITE_NOCASE), identity


class DeliveryIndex:
    """Bounded facts for one immutable Inventory view. No employee selections or row payloads."""

    MAX_ROW_ID = 500_000
    MAX_SUPPLIERS = 2048

    def __init__(self):
        self._lock = Lock()
        self._selection = None
        self._facts = None

    def read(self, connection, where, params, columns):
        # The view owns a single immutable source and serializes requests.
        # Keep function registration and publication atomic for direct readers too.
        with self._lock:
            connection.create_function("purchase_quantity_gap", 3, _quantity_gap, deterministic=True)
            connection.create_function("recorded_supplier_name", 1, _recorded_supplier_name, deterministic=True)
            summary = self._unfiltered(connection, params, columns) if where == "1" else None
            if summary is None:
                summary = _filtered_summary(connection, where, params, columns)
            return _delivery_page(connection, params, summary)

    def _load(self, connection, params, columns):
        counts = dict(
            connection.execute(
                f"SELECT min(rowid) AS low,max(rowid) AS high,{columns} FROM source_purchase_history", params
            ).fetchone()
        )
        low = counts.pop("low")
        high = counts.pop("high") or 0
        if (low is not None and low < 1) or high > self.MAX_ROW_ID:
            return None
        labels = bytearray(high)
        groups = {}
        cursor = connection.cursor()
        cursor.row_factory = None
        sql = _evidence("1", params) + " SELECT source_row,supplier_id,supplier_name,outcome FROM evidence"
        for key, supplier, name, outcome in cursor.execute(sql, params):
            labels[key - 1] = _OUTCOME_CODE[outcome]
            row = groups.get(supplier)
            if row is None:
                if len(groups) >= self.MAX_SUPPLIERS:
                    return None
                row = groups[supplier] = dict.fromkeys(_OUTCOMES, 0)
                row.update(supplier_id=supplier, supplier_name=None)
            if supplier and name:
                if row["supplier_name"] is None:
                    row["supplier_name"] = name
                elif row["supplier_name"] != name:
                    row["supplier_name"] = ""  # Conflicting names must stay unresolved.
            row[outcome] += 1
        for row in groups.values():
            row["supplier_name"] = row["supplier_name"] or None
            _finish_counts(row)
        overall = _finish_counts({name: sum(row[name] for row in groups.values()) for name in _OUTCOMES})
        suppliers = sorted(groups.values(), key=_supplier_key)
        return counts, overall, suppliers, bytes(labels)

    def _unfiltered(self, connection, params, columns):
        selection = connection, params["day"]
        if self._selection != selection:
            self._facts = self._load(connection, params, columns)
            self._selection = selection
        if self._facts is None:
            return None
        counts, overall, suppliers, labels = self._facts
        start = params["supplier_offset"]
        groups = [row.copy() for row in suppliers[start : start + params["supplier_limit"]]]
        condition = ""
        if outcome := params["outcome"]:
            condition = "WHERE substr(:labels,rowid,1)=:code"
            params = params | {"labels": labels, "code": bytes([_OUTCOME_CODE[outcome]])}
        rows = connection.execute(
            f"""SELECT rowid FROM source_purchase_history {condition}
                ORDER BY {_LINE_ORDER},rowid LIMIT :limit OFFSET :offset""",
            params,
        )
        details = [(key, _OUTCOMES[labels[key - 1]]) for (key,) in rows]
        return counts | {"supplier_total": len(suppliers)}, overall.copy(), groups, details


def _filtered_summary(connection, where, params, columns):
    """Keep filtered queries and histories above the local index limits bounded in SQLite."""
    counters = tuple(f"{name}_count" for name in STATES)
    metrics = ", ".join(f"coalesce(sum(n) FILTER (WHERE outcome='{name}'),0) AS {name}" for name in _OUTCOMES)
    supplier_fields = ", ".join(f"'{key}', {key}" for key in ("supplier_id", "supplier_name", *_OUTCOMES))
    summary = connection.execute(
        f"""{_evidence(where, params)}, by_outcome AS (
            SELECT supplier_id, min(supplier_name) AS first_name, max(supplier_name) AS last_name,
                   outcome, count(*) AS n, {columns}
            FROM evidence GROUP BY supplier_id, outcome
        ), grouped AS (
            SELECT supplier_id,
                   CASE WHEN supplier_id<>'' AND min(first_name)=max(last_name)
                        THEN min(first_name) END AS supplier_name, {metrics}, {_sum_columns(counters)}
            FROM by_outcome GROUP BY supplier_id
        ), suppliers AS (
            SELECT * FROM grouped
            ORDER BY supplier_id='', coalesce(supplier_name,supplier_id) COLLATE NOCASE, supplier_id
            LIMIT :supplier_limit OFFSET :supplier_offset
        ), details AS (
            SELECT source_row, outcome FROM evidence WHERE :outcome IS NULL OR outcome=:outcome
            ORDER BY {_LINE_ORDER},source_row LIMIT :limit OFFSET :offset
        )
        SELECT {_sum_columns(counters + _OUTCOMES)}, count(*) AS supplier_total,
               (SELECT json_group_array(json_object({supplier_fields})) FROM suppliers) AS suppliers,
               (SELECT json_group_array(json_array(source_row,outcome)) FROM details) AS details
        FROM grouped""",
        params,
    ).fetchone()
    counts = dict(summary)
    suppliers = json.loads(counts.pop("suppliers"))
    details = json.loads(counts.pop("details"))
    overall = {key: counts.pop(key) for key in _OUTCOMES}
    for row in [overall, *suppliers]:
        _finish_counts(row)
    return counts, overall, suppliers, details


def _delivery_page(connection, params, summary):
    """Fetch complete history rows only for the requested bounded detail page."""
    counts, overall, suppliers, details = summary
    performance = {
        "as_of": params["day"],
        "overall": overall,
        "supplier_total": counts.pop("supplier_total"),
        "suppliers": suppliers,
    }
    records = {}
    if details:
        marks = ",".join("?" for _ in details)
        for record in connection.execute(
            f"SELECT rowid,* FROM source_purchase_history WHERE rowid IN ({marks})", [key for key, _ in details]
        ):
            line = dict(record)
            line["supplier_id"] = (line["supplier_id"] or "").strip()
            records[line.pop("rowid")] = line
    items = [records[key] | {"outcome": outcome} for key, outcome in details]
    return counts | {"total": overall[params["outcome"] or "total"], "performance": performance}, items


def buyer_report(connection, query, day, *, delivery_index=None):
    """Server-side counts and cursor-independent paging, with exact part and vendor filters."""
    if not _exists(connection, "source_purchase_history"):
        return {
            "captured": False,
            "items": [],
            "total": 0,
            "open_count": 0,
            "partial_count": 0,
            "late_count": 0,
            "undated_count": 0,
            "excluded_count": 0,
        }
    params = {"day": day.isoformat(), "limit": query["limit"], "offset": query["offset"]}
    conditions = []
    for field in ("part_number", "supplier_id"):
        if query.get(field):
            conditions.append(field + "=:" + field)
            params[field] = query[field]
    # A search on a retained history must not disclose even the existence of a
    # match on a contact or street. The performance path registers under its lock.
    if query["search"] and query["scope"] != "performance":
        connection.create_function("recorded_supplier_name", 1, _recorded_supplier_name, deterministic=True)
    searchable = ["po_number", "part_number", "recorded_supplier_name(supplier_name)", "supplier_id", "terms"]
    # A retained generation may have the first version of this projection.
    if query["search"] and any(
        row[1] == "related_document" for row in connection.execute("PRAGMA table_info(source_purchase_history)")
    ):
        searchable.append("related_document")
    for index, pattern in enumerate(SearchQuery(query["search"]).patterns):
        key = f"term{index}"
        conditions.append("(" + " OR ".join(f"lower({name}) LIKE :{key} ESCAPE '\\'" for name in searchable) + ")")
        params[key] = pattern
    scope = query["scope"]
    if scope == "performance":
        for field, operator in (("due_from", ">="), ("due_to", "<=")):
            if query.get(field):
                conditions.append(f"due_date {operator} :{field}")
                params[field] = query[field]
        params["outcome"] = query.get("outcome")
        params["supplier_offset"] = query.get("supplier_offset", 0)
        params["supplier_limit"] = query.get("supplier_limit", 100)
        if query.get("missing_supplier"):
            conditions.append("coalesce(trim(supplier_id),'')=''")
    where = " AND ".join(conditions) or "1"
    columns = ", ".join(f"count(*) FILTER (WHERE {state}) AS {key}_count" for key, state in STATES.items())
    if scope == "performance":
        counts, result = (delivery_index or DeliveryIndex()).read(connection, where, params, columns)
    else:
        row = connection.execute(f"SELECT {columns} FROM source_purchase_history WHERE {where}", params).fetchone()
        counts = dict(row) | {"total": row[scope + "_count"]}
        order = "order_date DESC" if scope == "history" else "due_date IS NULL,due_date ASC"
        result = connection.execute(
            f"""SELECT * FROM source_purchase_history WHERE {where} AND ({STATES[scope]})
            ORDER BY {order},po_number DESC,item_number,rowid LIMIT :limit OFFSET :offset""",
            params,
        )
    items = []
    for item in result:
        line = dict(item)
        line["supplier_name"] = _recorded_supplier_name(line.get("supplier_name"))
        # A closed balance is known even when a retained snapshot has no
        # matching supply row. Leave excluded or unverified quantities blank.
        if line["status"] in {"closed", "fulfilled"}:
            line["stock_open"] = "0"
        # CONFIRMED means the supplier acknowledged the PO. It has no promise date.
        if line.get("acknowledged") is not None:
            line["acknowledged"] = bool(line["acknowledged"])
        line["late"] = bool(
            line["status"] in {"open", "partial"} and line["due_date"] and line["due_date"] < params["day"]
        )
        # COST is recorded against the line UNIT. ALTCUR cannot label it without confirmed conversion.
        line["currency"] = None
        items.append(line)
    return {"captured": True, "items": items, **counts}

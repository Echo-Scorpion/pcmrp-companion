"""Prepare an approved, single-parent pc/MRP import from a retained read-only source."""

import base64
import csv
import hashlib
import io
import json
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

from dbfread import DBF

from pcmrp.production_planning import planning_as_of_date
from pcmrp.reader import PcmrpReader
from pcmrp.source_dates import parse_source_date

from .bom_editor import source_structure
from .bom_items import approved_lines, native_item_number
from .bom_workspace import REVIEW, BomProblem, is_superseded, last_event, revision


class Unrepresentable(ValueError):
    """A native import would lose part of the approved design."""


class InvalidItemNumber(Unrepresentable):
    """The item numbers cannot reproduce the reviewed positions in pc/MRP."""


class AmbiguousBomGroup(Unrepresentable):
    """The surviving native occurrences use conflicting BOM descriptions."""


# 9.70 Option 40 maps CSV header names to BOM fields. pc/MRP assigns KEYID.
CORE_FIELDS = ("BOMNO", "BOMDESCRI", "PARTNO", "ITEMNO", "QTY", "PART_ASSY", "REFDESMEMO", "SDATE", "EDATE")
AUX_FIELDS = (
    "PARTDESC",
    "PRODCODE",
    "CATINDEX",
    "STAGEBIN",
    "REFDES",
    "REFDES2",
    "REFDES3",
    "REFDES4",
    *(f"ALTPART{i}" for i in range(1, 7)),
)


def _number(value):
    try:
        result = Decimal(str(value if value is not None else 0).strip())
        if not result.is_finite():
            raise Unrepresentable("Non-finite native quantity")
        return result
    except InvalidOperation as exc:
        raise Unrepresentable("Invalid native numeric field") from exc


def _item(value):
    number = native_item_number(value)
    if number is None:
        raise InvalidItemNumber("Each pc/MRP item number must be a whole number from 0 through 9999")
    return str(number)


def _date(value):
    if not value:
        return ""
    native = parse_source_date(value)
    if not native:
        raise Unrepresentable("Unrecognized line effectivity date")
    return native


def _key(part, item, quantity, memo, first, last):
    return (part.strip().upper(), _item(item), _number(quantity), str(memo or "").strip(), _date(first), _date(last))


def _source_occurrences(source_lines, raw_records):
    grouped = defaultdict(deque)
    for row in raw_records:
        key = _key(row["PARTNO"], row["ITEMNO"], row["QTY"], row.get("REFDESMEMO"), row.get("SDATE"), row.get("EDATE"))
        grouped[key].append(row)
    original = {}
    for line in source_lines:
        key = _key(
            line.part_number, line.item_number, line.quantity, line.reference, line.effective_from, line.effective_to
        )
        if not grouped[key]:
            raise Unrepresentable("Native and published occurrences differ")
        original[line.line_id] = grouped[key].popleft()
    if any(grouped.values()):
        raise Unrepresentable("Native occurrence count differs from the reviewed source")
    return original


@dataclass(frozen=True)
class NativeBomRows:
    fields: tuple[str, ...]
    originals: tuple[dict, ...]
    proposed: tuple[dict, ...]

    def metadata_hash(self):
        return _protected_metadata(self.proposed, self.fields)


def new_occurrence_description(original, lines, master_description):
    if not original:
        return master_description
    if all(line["line_id"] in original for line in lines):
        return None
    retained = [original[line["line_id"]] for line in lines if line["line_id"] in original]
    labels = {row.get("BOMDESCRI") or "" for row in (retained or original.values())}
    if len(labels) != 1:
        raise AmbiguousBomGroup("The native BOM group for a new occurrence is ambiguous")
    return labels.pop()


def native_bom_rows(parent, description, lines, source_lines, raw_records, masters, field_names):
    names = set(field_names)
    ordered_items = [int(_item(line["item_number"])) for line in lines]
    if ordered_items != sorted(ordered_items):
        raise InvalidItemNumber("Renumber items to preserve the displayed order in pc/MRP")
    if not {"BOMNO", "BOMDESCRI", "PARTNO", "ITEMNO", "QTY", "PART_ASSY", "REFDESMEMO"}.issubset(names):
        raise Unrepresentable("The native BOM schema differs from the qualified schema")
    original = _source_occurrences(source_lines, raw_records)
    # Refuse unknown populated fields so a changed pc/MRP schema cannot silently discard metadata.
    supported = set(CORE_FIELDS + AUX_FIELDS) | {"KEYID"}
    if any(row.get(f) not in (None, "", 0, False) for row in raw_records for f in names - supported):
        raise Unrepresentable("Unrecognized native BOM metadata")
    proposed = []
    new_label = new_occurrence_description(original, lines, description)
    references = {line.line_id: line.reference for line in source_lines}
    for line in lines:
        part = line["part_number"]
        native = original.get(line["line_id"], {})
        master = masters.get(part) or {}
        kind = str(master.get("PART_ASSY") or "").strip().upper()
        if kind not in ("P", "A", "L") or len(parent) > 31 or len(part) > 31:
            raise Unrepresentable("A component identity or classification is unavailable")
        qty = _number(line["quantity"])
        qty_text = format(qty, ".4f")
        if Decimal(qty_text) != qty or len(qty_text) > 12:
            raise Unrepresentable("Quantity exceeds pc/MRP precision")
        if (line.get("effective_from") and "SDATE" not in names) or (line.get("effective_to") and "EDATE" not in names):
            raise Unrepresentable("The import cannot represent these effective dates")
        same = str(native.get("PARTNO") or "").strip().upper() == part
        if same and str(native.get("PART_ASSY") or "").strip().upper() not in ("P", "A", "L"):
            raise Unrepresentable("pc/MRP would default an unspecified component classification to Part")
        row = {f: native.get(f) or "" for f in AUX_FIELDS}
        row.update(
            BOMNO=parent,
            BOMDESCRI=(native.get("BOMDESCRI") or "") if native else new_label or "",
            PARTNO=part,
            ITEMNO=_item(line["item_number"]),
            QTY=qty_text,
            PART_ASSY=native.get("PART_ASSY", "") if same else kind,
            PARTDESC=native.get("PARTDESC") if same else master.get("DESCRIPT") or "",
            KEYID=native.get("KEYID") or "",
            REFDESMEMO=native.get("REFDESMEMO") or ""
            if native and references[line["line_id"]] == line["reference"]
            else line["reference"],
            SDATE=_date(line.get("effective_from")),
            EDATE=_date(line.get("effective_to")),
        )
        if len(row["BOMDESCRI"]) > 90 or len(row["PARTDESC"] or "") > 90:
            raise Unrepresentable("Description would be truncated")
        try:
            for name in names:
                value = row.get(name)
                if isinstance(value, str):
                    value.encode("cp1252", errors="strict")
        except UnicodeEncodeError as exc:
            raise Unrepresentable("Native code page cannot represent this text") from exc
        proposed.append(row)
    return NativeBomRows(tuple(field_names), tuple(original[line.line_id] for line in source_lines), tuple(proposed))


def serialize_native_csv(design):
    if not design.proposed:
        raise Unrepresentable("A zero-line BOM cannot identify its parent in Option 40")
    columns = [f for f in CORE_FIELDS + AUX_FIELDS if f in design.fields]
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(
        buffer, fieldnames=columns, lineterminator="\r\n", quoting=csv.QUOTE_ALL, extrasaction="ignore"
    )
    writer.writeheader()
    for row in design.proposed:
        writer.writerow(
            row | {name: row[name].strftime("%m/%d/%Y") if row[name] else "" for name in ("SDATE", "EDATE")}
        )
    data = buffer.getvalue().encode("cp1252")
    if len(data) > 1024 * 1024:
        raise Unrepresentable("Native BOM file exceeds the supported size")
    return data


def format_native_bom(parent, description, lines, source_lines, raw_records, masters, field_names):
    return serialize_native_csv(
        native_bom_rows(parent, description, lines, source_lines, raw_records, masters, field_names)
    )


def _native_records(reader, number):
    path = Path(reader.raw_bom_path)
    table = DBF(str(path), load=False)
    rows = PcmrpReader(path.parent).read_table_fields(
        "BOM",
        frozenset(table.field_names),
        required_fields=frozenset({"BOMNO", "ITEMNO", "PARTNO", "QTY"}),
        match_text=("BOMNO", number),
    )
    return table.field_names, rows


def _protected_metadata(rows, columns):
    fields = [f for f in ("BOMDESCRI", "PART_ASSY", *AUX_FIELDS) if f in columns]
    data = [fields, [[str(row.get(f) or "").rstrip() for f in fields] for row in rows]]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _raw_lines(display):
    from .bom_values import EngineeringBomLine

    return [EngineeringBomLine.model_validate({k: r[k] for k in EngineeringBomLine.model_fields}) for r in display]


def expected_native_metadata(reader, header, source_lines, proposed, *, db=None):
    number = header["parent_part_number"]
    try:
        fields, rows = _native_records(reader, number)
        if "BOMDESCRI" not in fields:
            return None
        design = native_bom_rows(
            number,
            header["description"],
            proposed,
            _raw_lines(source_lines),
            rows,
            reader.get_parts_batch({r["part_number"] for r in proposed}),
            fields,
        )
        from .bom_design import design_rows

        return design_rows(db, header, proposed, design).metadata_hash()
    except InvalidItemNumber as exc:
        raise BomProblem(400, "bom_invalid_item_numbers") from exc
    except AmbiguousBomGroup as exc:
        raise BomProblem(409, "bom_native_group_ambiguous") from exc
    except (OSError, UnicodeError, ValueError) as exc:
        raise BomProblem(400, "bom_native_export_unsupported") from exc


def observed_native_metadata(reader, header, source_lines):
    try:
        fields, rows = _native_records(reader, header["parent_part_number"])
        ordered = _source_occurrences(_raw_lines(source_lines), rows)
        return _protected_metadata(ordered.values(), fields)
    except (OSError, UnicodeError, ValueError):
        return None


def approved_design(reader, db, query):
    root, series = query.parent_part_number, query.source_revision
    result = source_structure(reader, root)
    if not result:
        raise BomProblem(404, "not_found")
    header, source_lines = result
    latest = revision(db, root, series, query.expected_revision)
    if (
        not latest
        or header["source_revision"] != series
        or latest["revision"] != query.expected_revision
        or latest["source_fingerprint"] != query.source_fingerprint
        or header["source_fingerprint"] != query.source_fingerprint
    ):
        raise BomProblem(409, "stale_bom")
    approved = last_event(db, root, series, latest["revision"], REVIEW)
    if (
        not approved
        or approved["status"] != "approved"
        or is_superseded(db, root, series, query.expected_revision)
        or approved["details"]["kind"] != header["part_kind"]
        or date.fromisoformat(approved["details"]["effective_date"]) > date.fromisoformat(planning_as_of_date())
    ):
        raise BomProblem(409, "invalid_bom_transition")
    from .bom_design import design_rows, submitted_design_header

    header = submitted_design_header(header, latest)
    try:
        fields, records = _native_records(reader, root)
        lines = approved_lines(latest, approved)
        design = native_bom_rows(
            root,
            header["description"],
            lines,
            source_lines,
            records,
            reader.get_parts_batch({line["part_number"] for line in lines}),
            fields,
        )
        design = design_rows(db, header, lines, design)
        approved_metadata = approved["details"].get("native_metadata_sha256")
        if not approved_metadata or approved_metadata != design.metadata_hash():
            raise Unrepresentable("Native metadata differs from its approved basis")
    except InvalidItemNumber as exc:
        raise BomProblem(400, "bom_invalid_item_numbers") from exc
    except AmbiguousBomGroup as exc:
        raise BomProblem(409, "bom_native_group_ambiguous") from exc
    except (OSError, UnicodeError, Unrepresentable) as exc:
        raise BomProblem(400, "bom_native_export_unsupported") from exc
    return header, approved, design


def build_release_file(reader, db, query):
    from .bom_design import first_bom_intent

    first = first_bom_intent(db, query.parent_part_number, query.source_revision, query.expected_revision)
    if first and (first["before"]["part_kind"] == "P" or first["assigned_type"]):
        raise BomProblem(409, "bom_release_unavailable")
    _, _, design = approved_design(reader, db, query)
    try:
        content = serialize_native_csv(design)
    except Unrepresentable as exc:
        raise BomProblem(400, "bom_native_export_unsupported") from exc
    return {
        "action": "release_file",
        "parent_part_number": query.parent_part_number,
        "revision": query.expected_revision,
        "source_fingerprint": query.source_fingerprint,
        "line_count": len(design.proposed),
        "file_base64": base64.b64encode(content).decode("ascii"),
        "sha256": hashlib.sha256(content).hexdigest(),
    }

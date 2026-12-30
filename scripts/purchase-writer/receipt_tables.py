"""Read selected columns from detached DBF images. No file, memo or provider access."""

import re
from collections.abc import Iterator
from struct import Struct, unpack_from
from typing import NamedTuple

# This qualification deliberately excludes AVAIL (an MRP result), HOLD (an
# accounting flag), free text, costs and employee/vendor information.
OTHER_AREAS = tuple(f"AREA{i}QTY" for i in range(2, 21) if i != 7)
_COLUMNS = {
    "PURCHASE": "PONO ITEMNO PARTNO UNIT ONORDER QTYREC REJQTY COMPLETE PODATE FREIGHT",
    "PARTMAST": "PARTNO UNIT POUNIT PORATIO ONHAND AREA7QTY ONORDER LASTPHYDAT " + " ".join(OTHER_AREAS),
    "RECEIVE": (
        "PONO ITEMNO PARTNO RECEIVENO UNIT QTYREC ONORDER BACKORDER INTOAREA DATERECD PACKLIST FREIGHT ORGAREAQTY"
    ),
    "STOCKTRA": "STKTRANO ACTION INVENTAREA RECEIVENO RELDOCNO PARTNO UNIT QTYISSUED RETURNQTY DATEISSUE",
}
TABLES = frozenset(_COLUMNS)
_SERIAL = {"RECEIVE": "RECEIVENO", "STOCKTRA": "STKTRANO"}
_NUMERIC = frozenset(
    "ONORDER QTYREC REJQTY FREIGHT PORATIO ONHAND AREA7QTY BACKORDER QTYISSUED RETURNQTY ORGAREAQTY".split()
).union(OTHER_AREAS)


class QualificationError(ValueError):
    """A fixed reason, with no document or row values in the diagnostic."""


def require(condition, reason):
    if not condition:
        raise QualificationError(reason)


def _layout(data, name, *, extra=None):
    # This is the Visual FoxPro 0x30 format used by the qualified installation.
    # Never consume an incomplete transaction or encrypted table as plain data.
    require(len(data) >= 33 and data[0] == 0x30 and data[14] == data[15] == 0, "unsupported_header")
    count, header, width = unpack_from("<IHH", data, 4)
    end = header + count * width
    require(33 <= header <= min(8192, len(data)) and width > 1, "invalid_header")
    require(len(data) == end or (len(data) == end + 1 and data[end] == 0x1A), "incomplete_table")
    offset, start = 32, 1
    fields = {}
    wanted = {key: b"N" if key in _NUMERIC else b"C" for key in _COLUMNS[name].split()}
    if extra:
        wanted.update(extra)
    while offset < header and data[offset] != 0x0D:
        require(offset + 32 < header, "invalid_descriptor")
        desc = bytes(data[offset : offset + 32])
        column = desc[:11].split(b"\0", 1)[0].decode("ascii").upper()
        size = desc[16]
        require(column and size > 0, "invalid_descriptor")
        if column in wanted:
            require(column not in fields and not desc[18] & 0x06, "ambiguous_column")
            require(desc[11:12] == wanted[column], "unexpected_field_type")
            if name == "STOCKTRA" and column in {"QTYISSUED", "RETURNQTY"}:
                require(size == 12 and desc[17] == 4, "transfer_quantity_layout")
            fields[column] = slice(start, start + size)
        start += size
        offset += 32
    require(header - offset in (1, 264) and data[offset] == 0x0D and start == width, "invalid_layout")
    require(len(fields) == len(wanted), "missing_column")
    return _Layout(header, width, count, fields)


def _value(record, key, span):
    text = bytes(record[span]).decode("cp1252")
    return text.strip(" ") if key in _NUMERIC else text.rstrip(" ")


def _maximum(name, count, largest):
    maximum = largest.rstrip(b" ").decode("ascii")
    valid = r"[0-9]{6}" if name == "RECEIVE" else r"[0-9A-Z][0-9]{5}"
    require(not count or re.fullmatch(valid, maximum), "invalid_document_maximum")
    return maximum


class _Layout(NamedTuple):
    header: int
    width: int
    count: int
    fields: dict[str, slice]

    def record(self, data, index):
        pos = self.header + index * self.width
        record = data[pos : pos + self.width]
        return {key: _value(record, key, span) for key, span in self.fields.items()}

    def projection(self, name, keys):
        # Read the deletion marker and search keys in one fixed-width step.
        # Full field decoding is limited to candidate rows.
        pattern, cursor, slots = "<B", 1, {}
        for key, span in self.fields.items():
            if keys.get(key) or key == _SERIAL.get(name):
                slots[key] = len(slots) + 1
                pattern += f"{span.start - cursor}x{span.stop - span.start}s"
                cursor = span.stop
        probes = [(slots[k], {v.upper().encode("utf-8") for v in values}) for k, values in keys.items() if values]
        return Struct(pattern + f"{self.width - cursor}x"), probes, slots.get(_SERIAL.get(name))

    def rows(self, data, name, keys, maxima):
        scan, probes, serial = self.projection(name, keys)
        largest = b""
        for i, row in enumerate(scan.iter_unpack(data[self.header : self.header + self.count * self.width])):
            if row[0] not in (32, 42):
                raise QualificationError("invalid_row_marker")
            # MAX includes every part, PO and deleted record, even when the
            # observation has no expected transfer or debit.
            if serial and row[serial] > largest:
                largest = row[serial]
            for slot, values in probes:
                raw = row[slot].strip(b" ")
                # ASCII already has the same representation in UTF-8.
                lookup = raw.upper() if raw.isascii() else raw.decode("cp1252").upper().encode("utf-8")
                if lookup in values:
                    yield row[0] == 42, self.record(data, i)
                    break
        if serial:
            maxima[name] = _maximum(name, self.count, largest)


def record_count(name: str, image: bytes | memoryview) -> int:
    """Physical rows, including deleted records, from the same validated table image."""
    return _layout(image, name).count


def check_readonly(image):
    require(type(image) in (bytes, memoryview), "detached_bytes_required")
    with memoryview(image) as data:
        require(
            data.readonly and data.c_contiguous and data.ndim == 1 and data.format == "B", "readonly_bytes_required"
        )
        with memoryview(data.obj) as backing:
            require(backing.readonly, "mutable_backing")


def selected_rows(
    name: str, image: bytes | memoryview, keys: dict[str, set[str]], maxima: dict[str, str] | None = None
) -> Iterator[tuple[bool, dict]]:
    """Yield all candidate rows and record the document maximum on exhaustion."""
    check_readonly(image)
    with memoryview(image) as data:
        yield from _layout(data, name).rows(data, name, keys, maxima if maxima is not None else {})

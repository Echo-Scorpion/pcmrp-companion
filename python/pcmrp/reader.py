"""PCMRP .dbf file reader for accessing parts, BOMs, and sales orders."""

from contextlib import nullcontext
from decimal import Decimal
from pathlib import Path

from dbfread import DBF, FieldParser


def _record_layout(header) -> tuple[int, int, int]:
    """Read dbfread's dynamically declared offsets and count once per projection."""
    return header.headerlen, header.recordlen, header.numrecords


class _ExactScalarParser(FieldParser):
    """Preserve FoxPro numeric field precision before currency or unit calculations."""

    def parseN(self, field, data):  # noqa: N802 - dbfread dispatches by field type.
        raw = data.strip()
        return Decimal(raw.decode("ascii").replace(",", ".")) if raw else None


class PcmrpReader:
    """Read and query PCMRP .dbf database files."""

    def __init__(self, pcmrp_data_path: str):
        """Initialize reader with path to pcmrp_copy directory."""
        self.pcmrp_path = Path(pcmrp_data_path)
        if not self.pcmrp_path.exists():
            raise FileNotFoundError(f"PCMRP data path not found: {pcmrp_data_path}")

        # Cache for loaded tables: {table_name: list of dicts}
        self._table_cache: dict[str, list[dict]] = {}

        # Build filename index once to avoid repeated directory scans
        self._dbf_index: dict[str, Path] = {}
        for dbf_file in self.pcmrp_path.glob("*.DBF"):
            self._dbf_index[dbf_file.stem.upper()] = dbf_file
        # Also check lowercase extension
        for dbf_file in self.pcmrp_path.glob("*.dbf"):
            key = dbf_file.stem.upper()
            if key not in self._dbf_index:
                self._dbf_index[key] = dbf_file

    def _find_dbf(self, table_name: str) -> Path | None:
        """Find a .dbf file using pre-built index."""
        key = table_name.upper()
        if key not in self._dbf_index:
            # A previously missing source may appear after startup. Probe just
            # that filename instead of enumerating the share on every refresh.
            for name in (f"{key}.DBF", f"{key.lower()}.dbf"):
                path = self.pcmrp_path / name
                if path.is_file():
                    self._dbf_index[key] = path
                    break
        return self._dbf_index.get(key)

    def _load_table(self, table_name: str) -> list[dict]:
        """Load entire .dbf table into memory (cached)."""
        if table_name in self._table_cache:
            return self._table_cache[table_name]

        dbf_path = self._find_dbf(table_name)
        if not dbf_path:
            raise FileNotFoundError(f"Table {table_name}.dbf not found in {self.pcmrp_path}")

        # Read all records and convert to list of dicts
        records = []
        for record in DBF(str(dbf_path)):
            records.append(dict(record))

        self._table_cache[table_name] = records
        return records

    def read_table_fields(
        self,
        table_name: str,
        field_names: frozenset[str],
        *,
        required_fields: frozenset[str] = frozenset(),
        exact_scalars_only: bool = False,
        optional_logicals: frozenset[str] = frozenset(),
        match_text: tuple[str, str | frozenset[str]] | None = None,
    ) -> list[dict]:
        """Read selected source columns without altering the full-table cache."""
        dbf_path = self._find_dbf(table_name)
        if not dbf_path:
            raise FileNotFoundError(f"Table {table_name}.dbf not found in {self.pcmrp_path}")

        # _find_dbf already resolved the actual filename and casing. Searching
        # the whole share again adds a network directory scan to every reload.
        table = DBF(str(dbf_path), ignorecase=False, ignore_missing_memofile=exact_scalars_only)
        if not required_fields <= field_names or not required_fields <= set(table.field_names):
            raise ValueError(f"Required fields absent from {table_name} projection or schema")
        if not optional_logicals <= field_names - required_fields:
            raise ValueError("Optional flags must belong to the non-required projection")
        selected = []
        flags = []
        match_slice = None
        offset = 1  # The deletion marker precedes the fields in every record.
        for field in table.fields:
            end = offset + field.length
            if match_text and field.name == match_text[0] and field.type == "C":
                match_slice = slice(offset, end)
            if field.name in optional_logicals:
                # Display-only evidence. A legacy column of another type is unknown.
                if field.type == "L" and field.length == 1:
                    flags.append((field, offset, end))
            elif field.name in field_names:
                if exact_scalars_only and field.type not in {"C", "D", "I", "N", "L"}:
                    raise ValueError(f"Unexpected field type in {table_name} scalar projection")
                selected.append((field, offset, end))
            offset = end
        if match_text and match_slice is None:
            raise ValueError(f"Missing text selection field in {table_name}")
        match_bytes = set()
        if match_text:
            values = match_text[1]
            match_bytes = {
                value.strip().upper().encode(table.encoding)
                for value in ((values,) if isinstance(values, str) else values)
            }

        # Read complete records sequentially. dbfread's per-field iterator reads
        # even excluded fields, and list(DBF(...)) additionally counts records
        # with a seek per row before iterating. Both are costly on network shares.
        # Keep dbfread's encoding, field and memo decoding as the authority.
        rows = []
        memo_file = nullcontext(None) if exact_scalars_only else table._open_memofile()
        with open(dbf_path, "rb", buffering=1024 * 1024) as source, memo_file as memo:
            parse = (_ExactScalarParser if exact_scalars_only else FieldParser)(table, memo).parse
            data_offset, record_length, expected = _record_layout(table.header)
            source.seek(data_offset)
            seen = 0
            while record := source.read(record_length):
                if record[:1] == b"\x1a":
                    if exact_scalars_only and (len(record) != 1 or source.read(1)):
                        raise ValueError(f"Unexpected bytes after the end of {table_name}")
                    break
                if len(record) != record_length:
                    raise ValueError(f"Truncated record in {table_name}")
                seen += 1
                if record[:1] == b" ":
                    if match_slice and record[match_slice].strip().upper() not in match_bytes:
                        continue
                    row = {field.name: parse(field, record[start:end]) for field, start, end in selected}
                    for flag, start, end in flags:
                        try:
                            row[flag.name] = parse(flag, record[start:end])
                        except ValueError:
                            # A malformed flag cannot erase evidence on unrelated lines.
                            row[flag.name] = None
                    rows.append(row)
                elif exact_scalars_only and record[:1] != b"*":
                    raise ValueError(f"Invalid record marker in {table_name}")
            if exact_scalars_only and seen != expected:
                raise ValueError(f"Record count differs from the header in {table_name}")
        return rows

    def clear_cache(self):
        """Read fresh source tables on the next snapshot load."""
        self._table_cache.clear()

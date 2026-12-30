"""Look up only the direct source occurrences requested by the Engineering editor."""

import json
from collections import defaultdict
from dataclasses import dataclass
from functools import cached_property, lru_cache
from hashlib import sha256

from dbfread import DBF

from book_builder.production_planning_service import ProductionPlanning
from pcmrp.classifier import PartClassifications
from pcmrp.purchase_sizing import PartOrderTerms
from pcmrp.reader import PcmrpReader

from .bom_analysis_index import AnalysisIndex
from .store import StoreConflict


@dataclass(frozen=True, slots=True)
class MaterialLine:
    part_number: str
    quantity: float
    effective_from: str | None
    effective_to: str | None


class EngineeringSource:
    def __init__(self, reader, raw_bom_path=None):
        self._reader = reader
        self._analysis_plan = None
        self.analysis_index = AnalysisIndex()
        self.copy_fingerprint = lru_cache(maxsize=16)(self._copy_fingerprint)
        self.material_lines = lru_cache(maxsize=512)(self._material_lines)
        self.raw_bom_path = raw_bom_path
        self.numeric_items = bool(
            raw_bom_path
            and any(
                f.name == "ITEMNO" and f.type == "N" and f.decimal_count == 0
                for f in DBF(str(raw_bom_path), load=False, ignore_missing_memofile=True).fields
            )
        )
        self.parts = {}
        connection = reader.snapshot.conn
        self.has_routing = bool(
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_bom_routing'"
            ).fetchone()
        )
        self.categories = {}
        self._category_components = None
        self.policy = None
        for number, description, revision, unit, kind, raw_type, location, model in connection.execute(
            "SELECT partno,descript,rev_level,uom,part_assy,raw_parttype,locate,model_no FROM partmast"
        ):
            key = number.strip().upper()
            if key:
                if key in self.parts:
                    # Never attribute a structural edit to an ambiguous master record.
                    self.parts[key] = None
                else:
                    self.parts[key] = {
                        "PARTNO": key,
                        "DESCRIPT": description,
                        "REV_LEVEL": revision,
                        "MODEL_NO": model,
                        "UOM": unit,
                        "PART_ASSY": kind,
                        "RAW_PARTTYPE": raw_type,
                        "LOCATE": location,
                    }
        self._parents = defaultdict(list)
        for (original,) in connection.execute("SELECT DISTINCT bomno FROM bom ORDER BY bomno"):
            self._parents[original.strip().upper()].append(original)

    def copy_records(self, parents):
        """One pass over the retained BOM, including native keys and columns absent from the editor."""
        if not self.raw_bom_path:
            raise ValueError("A retained capture is required")
        table = DBF(str(self.raw_bom_path), load=False)
        rows = PcmrpReader(self.raw_bom_path.parent).read_table_fields(
            "BOM",
            frozenset(table.field_names),
            required_fields=frozenset({"BOMNO", "PARTNO"}),
            match_text=("BOMNO", frozenset(parents)),
        )
        groups = defaultdict(list)
        for row in rows:
            groups[row["BOMNO"].strip().upper()].append(row)
        return table.field_names, groups

    def _copy_fingerprint(self, parents):
        fields, records = self.copy_records(parents)
        return sha256(json.dumps([fields, records], default=str, separators=(",", ":")).encode()).hexdigest()

    @cached_property
    def description_keys(self):
        from .part_review import description_key

        return {number: description_key(row.get("DESCRIPT") or "") for number, row in self.parts.items() if row}

    @cached_property
    def copy_parents(self):
        """All dates and original spellings, including references with missing masters."""
        parents = defaultdict(set)
        for parent, child, _, _ in self.usage_edges():
            parents[child.strip().upper()].add(parent.strip().upper())
        return {child: sorted(users) for child, users in parents.items()}

    def routing(self, number):
        if not self.has_routing:
            return {"state": "unavailable", "fingerprint": None, "records": []}
        records = [
            json.loads(row[0])
            for row in self._reader.snapshot.conn.execute(
                "SELECT slots FROM source_bom_routing WHERE parent=? ORDER BY rowid", (number,)
            )
        ]
        digest = sha256(json.dumps([number, records], separators=(",", ":")).encode()).hexdigest()
        return {"state": "ambiguous" if len(records) > 1 else "available", "fingerprint": digest, "records": records}

    @property
    def possible_categories(self):
        return self.categories.possible_names

    def open_sales_orders(self):
        return self._reader.get_open_sales_orders()

    def _material_preview(self, as_of):
        """Share one official plan for this generation. Design overlays remain per request."""
        from .bom_analysis import MaterialPreview

        plan = self._analysis_plan
        if plan is None or plan[0] is not self.policy or plan[1] != as_of:
            planning = ProductionPlanning(
                snapshot_reader=self._reader,
                inputs=self.policy.inputs(),
                as_of=as_of,
                source_purchase_supply=self.purchases,
            )
            plan = self._analysis_plan = (self.policy, as_of, MaterialPreview(planning.capture))
        return plan[2]

    def material_snapshot(self, as_of):
        return self._material_preview(as_of).capture()

    def order_terms(self, numbers):
        return PartOrderTerms.read_page(self._reader.snapshot.conn, numbers)

    def compare_materials(self, lines, as_of):
        return self._material_preview(as_of).compare_lines(lines, self._reader.snapshot.conn)

    def usage_edges(self):
        # Where Used needs no quantities, occurrence ordering or memo fields for the reverse index.
        yield from self._reader.snapshot.conn.execute("SELECT bomno,partno,effdte,effenddte FROM bom")

    def prepare_category_search(self):
        """A search across all kinds can use one source-only pass instead of thousands of queries."""
        if self._category_components is None:
            children = defaultdict(list)
            for parent, child in self._reader.snapshot.conn.execute("SELECT bomno,partno FROM bom"):
                children[parent.strip().upper()].append(child.strip().upper())
            self._category_components = children

    def _classification_components(self, number):
        if self._category_components is not None:
            yield from self._category_components.get(number, ())
            return
        # _parents retains all source spellings. Use the existing bomno index
        # without changing the descriptive classification's line membership.
        for parent in self._parents.get(number, ()):
            for (child,) in self._reader.snapshot.conn.execute("SELECT partno FROM bom WHERE bomno=?", (parent,)):
                yield child.strip().upper()

    def select_policy(self, policy):
        if self.policy is not policy:
            self.categories = PartClassifications(
                {k: v for k, v in self.parts.items() if v},
                policy.inputs().configuration,
                self._classification_components,
            )
            self.policy = policy

    def get_part(self, number):
        if number in self.parts and self.parts[number] is None:
            raise StoreConflict("Engineering parent has an ambiguous source identity")
        return self.parts.get(number)

    def get_parts_batch(self, numbers):
        return {number: self.parts[number] for number in numbers if self.parts.get(number) is not None}

    def parents_with_components(self, numbers):
        return self._parents.keys() & set(numbers)

    @cached_property
    def inventory_order(self):
        """Only native master identities live for the lifetime of this generation."""
        # Establish the exact spelling as the tiebreaker, then use a stable
        # case-insensitive sort. Retain references only, no per-number tuples.
        return tuple(sorted(sorted(self.parts), key=str.casefold))

    @cached_property
    def assembly_order(self):
        return tuple(number for number in self.inventory_order if (self.parts[number] or {}).get("PART_ASSY") == "A")

    @cached_property
    def parent_order(self):
        return tuple(number for number in self.inventory_order if number in self._parents)

    def stock_units(self, numbers):
        result = {}
        # The current part-master field is UNIT; older source projections may have only UOM.
        for start in range(0, len(numbers), 500):
            terms = PartOrderTerms.read_page(self._reader.snapshot.conn, numbers[start : start + 500])
            result.update({number: value.stock_unit for number, value in terms.items() if value.stock_unit})
        return result

    @cached_property
    def _master_units(self):
        """Return stock units and those known only by their normalized legacy spelling."""
        db = self._reader.snapshot.conn
        columns = {row[1] for row in db.execute("PRAGMA table_info(source_part_order_terms)")}
        if "raw_stock_unit" in columns:
            return dict(
                db.execute(
                    "SELECT part_number,raw_stock_unit FROM source_part_order_terms WHERE raw_stock_unit IS NOT NULL"
                )
            ), {}
        if self.raw_bom_path and (self.raw_bom_path.parent / "PARTMAST.DBF").is_file():
            rows = PcmrpReader(self.raw_bom_path.parent).read_table_fields(
                "PARTMAST",
                frozenset({"PARTNO", "UNIT", "UOM"}),
                required_fields=frozenset({"PARTNO"}),
                exact_scalars_only=True,
            )
            return {
                r["PARTNO"].strip().upper(): str(r.get("UNIT", r.get("UOM")) or "").rstrip()
                for r in rows
                if r.get("PARTNO")
            }, {}
        # Shared generations retain only BOM.DBF and its memo. For older snapshots,
        # a matching UOM supplies a display spelling. Native release corroborates
        # the exact bytes when a legacy stock-unit term was normalized.
        units, normalized = {}, {}
        if "stock_unit" in columns:
            for number, stock in db.execute("SELECT part_number,stock_unit FROM source_part_order_terms"):
                projected = ((self.parts.get(number) or {}).get("UOM") or "").rstrip()
                units[number] = projected if stock and projected.upper() == stock else stock or ""
                if stock:
                    normalized[number] = stock
        return units, normalized

    @property
    def master_units(self):
        return self._master_units[0]

    @property
    def normalized_master_units(self):
        return self._master_units[1]

    def get_bom_components(self, number):
        keys = self._parents.get(number, ())
        if not self.numeric_items or not keys:
            return self.get_bom_components_batch([number]).get(number, ())
        # Keep the .041 traversal for occurrence IDs and the structural fingerprint.
        # The physical snapshot row is the tie-breaker for equal native positions.
        markers = ",".join("?" for _ in keys)
        return [
            dict(row)
            for row in self._reader.snapshot.conn.execute(
                "SELECT id AS physical_id,partno AS PARTNO,itemno AS ITEMNO,qtyper AS QTYPER,refdesmemo AS REFDESMEMO,"
                f"effdte AS EFFDTE,effenddte AS EFFENDDTE FROM bom WHERE bomno IN ({markers}) ORDER BY bomno,itemno,id",
                keys,
            )
        ]

    def _material_lines(self, number):
        # This reader belongs to one immutable generation. Keep only native relationships
        # here; a working copy or Preliminary is resolved in its own authorized request.
        return tuple(
            MaterialLine(
                str(r["PARTNO"]).strip().upper(), r["QTYPER"], r.get("EFFDTE") or None, r.get("EFFENDDTE") or None
            )
            for r in self.get_bom_components(number)
        )

    def get_bom_components_batch(self, numbers):
        # The reader returns all source spellings for one normalized parent.
        # Deduplicate before paging so an assembly never contributes twice.
        requested = list(dict.fromkeys(number.strip().upper() for number in numbers))
        keys = [key for key in requested if key in self._parents]
        result = defaultdict(list)
        for start in range(0, len(keys), 500):
            result.update(self._reader.get_bom_components_batch(keys[start : start + 500]))
        return result

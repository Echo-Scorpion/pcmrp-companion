"""
Auto-classification rules for ticket types.
See design doc Section 6. Rules applied in priority order.
"""

from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping
from functools import cached_property
from types import SimpleNamespace

from pcmrp.models import BomNode, TicketType, canonical_sub_assembly_name

RAW_MATERIAL_PREFIXES = (
    "FLAT",
    "TUBE",
    "PLATE",
    "MCL",
    "ROUND",
    "ANGLE",
    "CHANNEL",
    "BAR",
)

RAW_MATERIAL_LOCATIONS = ("STLRK", "FLT")

# Historical pc/MRP classifications and Companion's original built-ins used both spellings.
_LEGACY_NAMES = {
    "RAW_MATERIAL": "RAW MATERIAL",
    "RAW MATERIAL": "RAW_MATERIAL",
}


def _registry_spelling(name: str, valid_types: set[str] | None) -> str:
    name = canonical_sub_assembly_name(name)
    if valid_types and name.upper() not in valid_types:
        alternate = _LEGACY_NAMES.get(name.upper())
        if alternate and alternate in valid_types:
            return alternate
    return name


class PartClassifications(Mapping[str, str]):
    """One source and policy. Consult children lazily, only for the rule that needs them."""

    def __init__(self, parts, configuration, components: Callable[[str], Iterable[str]]):
        self._parts = parts
        self._components = components
        self._overrides = configuration.overrides
        self._valid_types = {row["name"].upper() for row in configuration.part_types}
        self._forced = {number for number, row in self._overrides.items() if row.get("is_raw_material")}
        self._resolved: dict[str, str] = {}

    @cached_property
    def possible_names(self) -> frozenset[str]:
        """Conservative search vocabulary, including manual types no longer in the registry."""
        names = {"", *self._valid_types, *(str(kind) for kind in TicketType)}
        names.update(
            _registry_spelling(row["ticket_type"], self._valid_types)
            for row in self._overrides.values()
            if row.get("ticket_type")
        )
        return frozenset(names)

    def __iter__(self):
        return iter(self._parts)

    def __len__(self):
        return len(self._parts)

    def __getitem__(self, number):
        if number not in self._resolved:
            part = self._parts[number]
            self._resolved[number] = str(
                classify(
                    part,
                    self._children(number),
                    self._forced,
                    self._valid_types,
                    type_override=self._overrides.get(number, {}).get("ticket_type"),
                )
            )
        return self._resolved[number]

    def _children(self, number):
        for child in self._components(number):
            fact = self._parts.get(child)
            if fact is None:
                # An orphan override cannot manufacture a source child.
                continue
            override = self._overrides.get(child, {})
            yield SimpleNamespace(
                part_number=child,
                description=str(fact.get("DESCRIPT", "")).strip(),
                locate=str(override.get("locate") or fact.get("LOCATE", "")).strip(),
            )


def resolve_classifications(parts, bom_lines, configuration, *, numbers: set[str] | None = None) -> dict[str, str]:
    """Resolve lookup/report types from captured source facts and policy."""
    children_by_parent = defaultdict(list)
    for line in bom_lines:
        if numbers is None or line.parent_part_number in numbers:
            children_by_parent[line.parent_part_number].append(line.component_part_number)

    resolved = PartClassifications(parts, configuration, lambda key: children_by_parent.get(key, ()))
    selected = parts if numbers is None else (number for number in numbers if number in parts)
    return {number: resolved[number] for number in selected}


def classify_bom_node(node: BomNode, part: dict, overrides: dict[str, dict], valid_types: set[str] | None) -> None:
    """Apply the same classification and drawing overrides to roots and children."""
    forced = {
        child.part_number
        for child in node.children
        if overrides.get(child.part_number.upper(), {}).get("is_raw_material")
    }
    override = overrides.get(node.part_number.upper(), {})
    type_override = override.get("ticket_type")
    node.ticket_type = classify(part, node.children, forced or None, valid_types, type_override=type_override)
    if type_override:
        node.is_override = True
    if override.get("locate"):
        node.locate = override["locate"]
    if override.get("notes"):
        node.override_notes = override["notes"]
    if override.get("has_print") is not None:
        node.override_has_print = bool(override["has_print"])
    if override.get("print_file"):
        node.override_print_file = override["print_file"]


def is_raw_material(node: BomNode) -> bool:
    """Check if a BOM node represents raw material (steel stock, bar, tube, etc.)."""
    desc = node.description.upper()
    if desc.startswith(RAW_MATERIAL_PREFIXES):
        return True
    loc = node.locate.upper().strip()
    if loc in RAW_MATERIAL_LOCATIONS:
        return True
    return False


def classify(
    part: dict,
    children: list[BomNode] | None = None,
    forced_raw_materials: set[str] | None = None,
    valid_types: set[str] | None = None,
    *,
    type_override: str | None = None,
) -> TicketType | str:
    """Classify a part into a ticket type using the rule chain.

    Args:
        part: PARTMAST record dict.
        children: Direct child BomNodes (used for FAB detection).
        forced_raw_materials: Set of part numbers forced to raw-material status
            via overrides (is_raw_material=1).
        valid_types: Set of valid type name strings from registry. If provided,
            PARTTYPE values matching the registry are returned as plain strings
            (dynamic types). If None, only built-in enum values are accepted.
        type_override: Saved manual assignment, which takes precedence over source rules.
    """
    if type_override:
        name = _registry_spelling(type_override, valid_types)
        try:
            return TicketType(name)
        except ValueError:
            return name
    part_assy = str(part.get("PART_ASSY", "")).strip().upper()
    descript = str(part.get("DESCRIPT", "")).strip().upper()
    locate = str(part.get("LOCATE", "")).strip().upper()

    # Rule 1: pc/MRP purchase records default to the purchased classification.
    if part_assy == "P":
        return TicketType.PURCHASED

    # Rule 2: Sub-assembly locations
    if locate in ("S/A", "BENCH", "ASSY"):
        return TicketType.SUB_ASSEMBLY

    # Rule 3: PARTTYPE override — if PARTTYPE is populated and valid, use it
    raw_type = part.get("RAW_PARTTYPE")
    parttype = str(raw_type if raw_type is not None else part.get("PARTTYPE", "")).strip().upper()
    parttype = _registry_spelling(parttype, valid_types)
    if parttype:
        # Check against registry types if provided
        if valid_types and parttype in valid_types:
            try:
                return TicketType(parttype)  # Prefer enum if it matches
            except ValueError:
                return parttype  # Return as string (dynamic type)
        try:
            return TicketType(parttype)
        except ValueError:
            pass  # Invalid PARTTYPE value, fall through to heuristics

    # Rule 4: Weldments — description starts with "STR," (comma-delimited prefix)
    if descript.startswith("STR,"):
        return TicketType.WELD

    # Rule 5: Fab — has raw material children
    if children:
        forced = forced_raw_materials or set()
        for child in children:
            if child.part_number in forced or is_raw_material(child):
                return TicketType.FAB

    # Rule 6: Default
    return TicketType.ASSEMBLY

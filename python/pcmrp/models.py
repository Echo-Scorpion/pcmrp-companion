"""Data models for the Aerial Book Builder."""

from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from decimal import Decimal
from enum import StrEnum
from typing import Any

AERIAL_PREFIXES = ("UTLN", "UTLI", "UVN", "UVI", "UJI", "UJN", "UTN", "UTI", "ARP", "ASC", "ASP")


def bom_path_segments(lines: Iterable[tuple[str, str]]) -> list[str]:
    """Identify ordered BOM occurrences, including repeated or blank item numbers.

    Preserve existing paths where possible. Reserve every source segment before
    adding suffixes so a generated identity cannot shadow a real part number.
    Compute before filtering missing parts to retain source-row ordinals.
    """
    bases = [
        f"{str(item or '').strip() or ordinal}:{str(part).strip().upper()}"
        for ordinal, (item, part) in enumerate(lines, start=1)
    ]
    reserved = set(bases)
    used: set[str] = set()
    counts: dict[str, int] = {}
    segments = []
    for base in bases:
        segment = base
        suffix = counts.get(base, 1)
        if segment in used:
            while True:
                suffix += 1
                segment = f"{base}#{suffix}"
                if segment not in reserved and segment not in used:
                    break
        counts[base] = suffix
        used.add(segment)
        segments.append(segment)
    return segments


class TicketType(StrEnum):
    PURCHASED = "PURCHASED"
    SUB_ASSEMBLY = "SUB ASSEMBLY"
    WELD = "WELD"
    FAB = "FAB"
    ASSEMBLY = "ASSEMBLY"


def canonical_sub_assembly_name(name: str) -> str:
    """Resolve the retired sub-assembly spelling without changing custom type names."""
    if name.strip().upper() in ("SUB_ASSEMBLY", TicketType.SUB_ASSEMBLY):
        return TicketType.SUB_ASSEMBLY.value
    return name


# Union type for dynamic types: enum member OR plain string (user-created types)
TicketTypeValue = TicketType | str


DEFAULT_WORK_ORDER_TYPES = (TicketType.WELD.value, TicketType.FAB.value, TicketType.ASSEMBLY.value)


def resolve_work_order_types(selected: list[str] | None, registry: list[dict] | None) -> list[str]:
    """Restrict the Book's requested sections to the enabled shared part types."""
    if registry is None:
        return list(DEFAULT_WORK_ORDER_TYPES if selected is None else selected)
    enabled = [row["name"] for row in registry if row.get("is_work_order")]
    if selected is None:
        return enabled
    names = {name.upper(): name for name in enabled}
    requested = (canonical_sub_assembly_name(name).upper() for name in selected)
    return list(dict.fromkeys(names[name] for name in requested if name in names))


def is_book_work_order_assembly(
    part_assy: str, ticket_type: str, enabled_types: Collection[str], *, made_bom: bool = False
) -> bool:
    """Book review, rendering and demand pegging use the same assembly/type eligibility."""
    return (part_assy == "A" or made_bom) and ticket_type.upper() in enabled_types


@dataclass
class BomNode:
    part_number: str
    description: str
    model_no: str
    rev_level: str
    level: int
    qty_per: float
    qty_required: float
    on_hand: float
    effective_available: float
    part_assy: str
    locate: str
    uom: str
    item_number: str
    refdesmemo: str
    net_needed: float
    ticket_type: TicketTypeValue = TicketType.ASSEMBLY
    children: list["BomNode"] = field(default_factory=list)
    is_override: bool = False
    override_notes: str = ""
    override_has_print: bool | None = None
    override_print_file: str = ""
    force_work_order: bool = False
    avail: float = 0.0
    on_order: float = 0.0
    system_demand: float = 0.0
    comment: str = ""
    # Internal source identity; deliberately excluded from the IPC representation.
    planning_path_segment: str = ""
    # Internal queue input. JSON consumers retain the numeric net_needed field.
    exact_net_needed: Decimal | None = None
    # Printed total for an occurrence whose signed BOM adjustment changed its pull quantity.
    work_order_total: Decimal | None = None
    # Stored only when current sourcing differs from the native assembly flag.
    make_in_house: bool | None = None

    @property
    def is_made(self) -> bool:
        return self.part_assy == "A" if self.make_in_house is None else self.make_in_house

    def retain_sourcing(self, method):
        if method is not None and (method == "make") != (self.part_assy == "A"):
            self.make_in_house = method == "make"

    def to_dict(self) -> dict[str, Any]:
        tt = self.ticket_type
        return {
            "part_number": self.part_number,
            "description": self.description,
            "model_no": self.model_no,
            "rev_level": self.rev_level,
            "level": self.level,
            "qty_per": self.qty_per,
            "qty_required": self.qty_required,
            "on_hand": self.on_hand,
            "effective_available": self.effective_available,
            "part_assy": self.part_assy,
            "locate": self.locate,
            "uom": self.uom,
            "item_number": self.item_number,
            "refdesmemo": self.refdesmemo,
            "net_needed": self.net_needed,
            "ticket_type": tt.value if isinstance(tt, TicketType) else str(tt),
            "children": [c.to_dict() for c in self.children],
            "is_override": self.is_override,
            "override_notes": self.override_notes,
            "override_has_print": self.override_has_print,
            "override_print_file": self.override_print_file,
            "avail": self.avail,
            "on_order": self.on_order,
            "system_demand": self.system_demand,
            "comment": self.comment,
        }


@dataclass
class AerialInfo:
    """Info about a selected aerial for book generation."""

    part_number: str
    description: str
    sales_order: str
    account_no: str
    customer_po: str
    customer_name: str
    model_prefix: str


def flatten_bom_nodes(tree: list[BomNode]) -> list[BomNode]:
    """Return descriptive occurrences in document order, preserving duplicates."""
    result = []
    for node in tree:
        result.append(node)
        result.extend(flatten_bom_nodes(node.children))
    return result


def book_work_order_groups(
    tree: list[BomNode], kinds: Collection[str], forced_parts: Collection[str] | None = None
) -> list[tuple[str, list[BomNode]]]:
    """Select printable occurrences in the reviewed part-type and BOM order."""
    forced = {str(part).strip().upper() for part in forced_parts or () if str(part).strip()}
    groups = {kind.upper(): [] for kind in kinds}
    for node in flatten_bom_nodes(tree):
        if is_book_work_order_assembly(
            node.part_assy, node.ticket_type, groups, made_bom=bool(node.make_in_house and node.children)
        ) and (node.net_needed > 0 or node.part_number.strip().upper() in forced):
            groups[node.ticket_type.upper()].append(node)
    return [(kind, groups[kind.upper()]) for kind in kinds if groups[kind.upper()]]

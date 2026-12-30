"""Resolve make-or-buy decisions for a pinned pc/MRP source and shared Part Type registry."""

from collections.abc import Mapping
from typing import Literal

from pcmrp.classifier import resolve_classifications
from pcmrp.models import AERIAL_PREFIXES, TicketType, canonical_sub_assembly_name

SupplyMethod = Literal["make", "buy", "review"]


def resolve_supply_methods(
    parts, bom_lines, configuration, *, numbers: set[str] | None = None
) -> dict[str, SupplyMethod]:
    """Resolve all sources or just assignments whose own supply method can change."""
    if numbers is not None:
        bom_lines = tuple(line for line in bom_lines if line.parent_part_number in numbers)
    parents = {line.parent_part_number for line in bom_lines if line.component_part_number}
    configured = {
        row["name"].strip().upper(): row["sourcing"]
        for row in (configuration.part_types if configuration else ())
        if row.get("sourcing") in ("make", "buy")
    }
    # Only built-ins can arise from classification heuristics. A custom class
    # always comes directly from a part's raw type or shared assignment.
    inferred_types = (
        resolve_classifications(parts, bom_lines, configuration, numbers=numbers)
        if configured.keys() & set(TicketType)
        else {}
    )
    overrides = configuration.overrides if configuration else {}
    selected = parts.items() if numbers is None else ((number, parts[number]) for number in numbers if number in parts)
    return {
        number: _method(
            number,
            part,
            overrides.get(number, {}).get("ticket_type"),
            inferred_types.get(number, ""),
            configured,
            has_bom=number in parents,
        )
        for number, part in selected
    }


def _method(
    number, part, assignment, inferred, configured: Mapping[str, SupplyMethod], *, has_bom: bool
) -> SupplyMethod:
    # PARTTYPE is materialized by the snapshot classifier. Only RAW_PARTTYPE
    # establishes that a type actually came from the pc/MRP part master.
    explicit = canonical_sub_assembly_name(str(assignment or part.get("RAW_PARTTYPE") or "").strip().upper())
    if explicit in configured:
        return configured[explicit]
    if explicit == TicketType.PURCHASED:
        return "buy"
    if explicit in (TicketType.ASSEMBLY, TicketType.SUB_ASSEMBLY, TicketType.WELD, TicketType.FAB):
        return "make"
    if inferred.upper() in configured:
        return configured[inferred.upper()]
    flag = str(part.get("PART_ASSY") or "").strip().upper()
    if flag == "A" or (has_bom and number.startswith(AERIAL_PREFIXES)):
        return "make"
    # A purchased part may retain a reference BOM. It still orders the finished
    # item unless current sourcing or an established production type says otherwise.
    if flag == "P" and (not has_bom or not assignment):
        return "buy"
    return "review"

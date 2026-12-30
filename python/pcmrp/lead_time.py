"""Shared lead-time selection for Planning views and their sorting replica."""

from typing import Literal

LeadSource = Literal["override", "pcmrp", "type_default", "global_default"]


def resolve_lead_time(
    *, part_override: float | None, pcmrp_lead: float | None, type_default: float | None
) -> tuple[float, LeadSource]:
    """Select the first positive configured duration; otherwise use five days."""
    if part_override is not None and part_override > 0:
        return part_override, "override"
    if pcmrp_lead is not None and pcmrp_lead > 0:
        return pcmrp_lead, "pcmrp"
    if type_default is not None and type_default > 0:
        return type_default, "type_default"
    return 5, "global_default"

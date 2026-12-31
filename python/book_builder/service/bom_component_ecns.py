"""Resolve unreleased components only for the preliminary that explicitly selected them.

The normal inventory reader, planning and the native release writer never see these
part masters. A parent cannot enter review or approval until its child identity is
verified and the matching master is present in the published inventory.
"""

from dataclasses import dataclass

from .bom_active import ACTIVE_DESIGN_EVENT


@dataclass(frozen=True)
class Component:
    request: dict
    requirement: str | None
    part: dict
    category: str


def _part_requests(db, numbers):
    if not numbers:
        return {}
    latest = db.execute(
        "SELECT DISTINCT ON (parent_part_number) parent_part_number, details->'ecn' AS ecn "
        "FROM companion_service.bom_workspace_events "
        "WHERE parent_part_number=ANY(%s) AND left(action,9)='part_ecn_' "
        "ORDER BY parent_part_number,revision DESC,saved_at DESC,event_id DESC",
        (numbers,),
    )
    return {row["parent_part_number"]: row["ecn"] for row in latest}


def _bom_requests(db, numbers):
    if not numbers:
        return {}
    created = db.execute(
        "SELECT parent_part_number, bool_or(action='verify') AS verified, "
        "bool_or(action='create_first_bom') AS existing "
        "FROM companion_service.bom_workspace_events e WHERE parent_part_number=ANY(%s) "
        "AND action IN ('verify','create_bom','duplicate','create_first_bom') "
        f"AND {ACTIVE_DESIGN_EVENT} "
        "GROUP BY parent_part_number HAVING bool_or(action<>'verify')",
        (numbers,),
    )
    return {row["parent_part_number"]: row for row in created}


def _resolve(db, reader, requests):
    if not requests:
        return {}
    parts = _part_requests(db, [n for n, ref in requests.items() if ref["kind"] == "part"])
    boms = _bom_requests(db, [n for n, ref in requests.items() if ref["kind"] == "bom"])
    actual = getattr(reader, "base", reader)
    captured = actual.get_parts_batch(list(requests))
    units = actual.stock_units(list(requests))
    children = actual.parents_with_components(list(boms)) if boms else set()
    result = {}
    for number, ref in requests.items():
        master = captured.get(number)
        category = reader.categories.get(number, "")
        pending = reader.get_part(number) or {}
        if master and number in units:
            pending = pending | {"UOM": units[number]}
        requirement = "changed"
        if ref["kind"] == "part":
            ecn = parts.get(number)
            if (
                ecn
                and ecn["proposal_id"] == ref["proposal_id"]
                and ecn["mode"] in ("create", "duplicate")
                and not ecn["before"]
                and ecn["status"] in ("preliminary", "submitted", "approved", "verified")
            ):
                fields = ecn["proposed"]
                pending = dict(
                    PARTNO=number,
                    DESCRIPT=fields["description"],
                    UOM=fields["unit"],
                    PART_ASSY=fields["part_kind"],
                    REV_LEVEL="",
                )
                category = fields.get("part_type") or ""
                if not master:
                    requirement = "capture" if ecn["status"] == "verified" else "approval"
                elif (
                    ecn["status"] == "verified"
                    and master.get("DESCRIPT") == fields["description"]
                    and master.get("PART_ASSY") == fields["part_kind"]
                    and (units.get(number) or master.get("UOM") or "").casefold() == fields["unit"].casefold()
                ):
                    requirement = None
                    category = reader.categories.get(number, "")
        elif number in boms:
            bom = boms[number]
            if bom["verified"]:
                if not master or number not in children:
                    requirement = "capture"
                elif master.get("PART_ASSY") == "A":
                    requirement = None
            elif (not master and pending.get("new_design")) or (master and bom["existing"]):
                requirement = "approval"
        result[number] = Component(ref, requirement, pending, category)
    return result


def selected_components(db, reader, command, previous):
    numbers = {line.part_number for line in command.lines}
    submitted = getattr(command, "component_requests", {})
    if not submitted.keys() <= numbers:
        return None
    links = {n: ref.model_dump(exclude_none=True) for n, ref in submitted.items()}
    # Older clients and internal copy commands may omit references on a resave.
    if "component_requests" not in getattr(command, "model_fields_set", set()):
        for row in previous["lines"] if previous else ():
            if row["part_number"] in numbers and row.get("component_request"):
                links[row["part_number"]] = row["component_request"]
    for number in numbers.intersection(getattr(reader, "design_numbers", ())):
        links.setdefault(number, {"kind": "bom"})
    components = _resolve(db, reader, links)
    if any(item.requirement == "changed" for item in components.values()):
        return None
    return components


def current_requirements(db, reader, lines):
    """Resolve against the current transaction without rewriting the saved revision."""
    requests = {line["part_number"]: line["component_request"] for line in lines if line.get("component_request")}
    components = _resolve(db, reader, requests)
    states = {}
    for line in lines:
        number = line["part_number"]
        current = components.get(number)
        if current is None:
            continue
        requirement = current.requirement
        if current.request["kind"] == "bom" and (
            current.part.get("DESCRIPT") != line.get("description")
            or (current.part.get("UOM") or "").casefold() != (line.get("unit") or "").casefold()
        ):
            requirement = "changed"
        states[number] = requirement
    return states

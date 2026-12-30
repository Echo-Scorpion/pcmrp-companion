"""Read-only projections of a verified Book capture. Never reopen source files."""

from pathlib import PureWindowsPath
from typing import Annotated, Literal

from pydantic import Field, model_validator

from book_builder.document_preparation import captured_book_work_order_types, restored_node
from pcmrp.models import book_work_order_groups, resolve_work_order_types

from .api_contract import Digest, DocumentNotFound
from .policy_values import Identity, Model, PartNumber
from .report_results import ResultIdentity

PAGE_SIZE = 100
DEFAULT_SECTIONS = ("cover", "shortage", "shipout", "checklist", "top_level_bom", "expanded_boms")
SECTION_NAMES = (*DEFAULT_SECTIONS, "bom_comments", "production_orders_report")
TypeList = Annotated[tuple[Identity, ...], Field(max_length=500)]


class BookInspectionQuery(Model):
    kind: Literal["units", "forces", "changes"]
    offset: Annotated[int, Field(ge=0)] = 0
    compare_to: ResultIdentity | None = None

    @model_validator(mode="after")
    def comparison_target(self):
        if (self.kind == "changes") != (self.compare_to is not None):
            raise ValueError("Only a Book comparison requires a second preparation")
        return self


class BookChecklistSource(Model):
    name: Identity
    sha256: Digest
    audit_sha256: Digest | None


class BookUnit(Model):
    packet: int
    part_number: PartNumber
    sales_order: str
    family: str
    unit_type: str
    sections: tuple[str, ...]
    defaults: tuple[str, ...]
    checklist: BookChecklistSource | None


class BookUnits(Model):
    kind: Literal["units"]
    total: int
    units: Annotated[tuple[BookUnit, ...], Field(max_length=PAGE_SIZE)]
    work_orders: TypeList
    default_work_orders: TypeList
    shipout_types: TypeList | None
    default_shipout_types: TypeList


class BookForce(Model):
    part_number: PartNumber
    packet: int | None
    work_order: int | None
    route: tuple[str, ...]
    net_needed: float | None
    effect: Literal["added", "needed", "excluded", "unmatched"]


class BookForces(Model):
    kind: Literal["forces"]
    total: int
    added: int
    needed: int
    rows: Annotated[tuple[BookForce, ...], Field(max_length=PAGE_SIZE)]


def page(rows, offset):
    if offset and offset >= len(rows):
        raise DocumentNotFound
    return rows[offset : offset + PAGE_SIZE]


def packet_sections(packet):
    # Legacy captures omitted some toggles. Match BookAssembler._include and
    # the separate, opt-in Production Orders Report at their original defaults.
    choices = packet["scoped_sections"] or {}
    return [key for key in SECTION_NAMES if choices.get(key, key != "production_orders_report")]


def checklist_source(captured, family):
    templates = captured["templates"]
    selected = templates["checklists"].get(family)
    if selected is None:
        return None
    audit = templates["audits"][family]
    return {
        "name": PureWindowsPath(selected["base"]).name,
        "sha256": selected["resource"]["artifact"]["sha256"],
        "audit_sha256": audit["artifact"]["sha256"] if audit else None,
    }


def type_choices(captured):
    registry = captured["part_types"]
    defaults = [row["name"] for row in registry if row.get("show_in_shipout")]
    shipout = captured["shipout_types"]
    return {
        "work_orders": captured_book_work_order_types(captured),
        "default_work_orders": resolve_work_order_types(None, registry),
        # None is the legacy description-based fallback. [] deliberately selects no types.
        "shipout_types": shipout if shipout is not None else (defaults or None),
        "default_shipout_types": defaults,
    }


def _units(captured, offset):
    rows = []
    for number, packet in captured["packets"]:
        kind = packet["packet_type"] or "aerial"
        sections = packet_sections(packet)
        defaults = list(DEFAULT_SECTIONS)
        if kind != "aerial":
            defaults.remove("checklist")
        if kind in ("kit", "part_order") and packet["cover_options"][3] == "root_expanded":
            defaults.remove("expanded_boms")
        for info in packet["infos"]:
            family = info["model_prefix"]
            rows.append({
                "packet": number,
                "part_number": info["part_number"],
                "sales_order": info["sales_order"],
                "family": family,
                "unit_type": kind,
                "sections": sections,
                "defaults": defaults,
                "checklist": checklist_source(captured, family) if "checklist" in sections else None,
            })
    return {"kind": "units", "units": page(rows, offset), "total": len(rows), **type_choices(captured)}


def packet_tree(packet, types, forced):
    """Preserve print order and occurrence identity, including repeated part numbers."""
    tree = [restored_node(row) for row in packet["tree"]]
    orders = {}
    for _, nodes in book_work_order_groups(tree, types, forced):
        for node in nodes:
            orders[id(node)] = len(orders) + 1
    return tree, orders


def route_label(node):
    return f"{node.part_number} [{node.item_number}]" if node.item_number else node.part_number


def _paths(tree, parent):
    for node in tree:
        route = (*parent, route_label(node))
        yield node, route
        yield from _paths(node.children, route)


def _forces(captured, offset):
    forced = dict.fromkeys(part.strip().upper() for part in captured["request"]["forced_work_order_part_numbers"])
    found = set()
    types = captured_book_work_order_types(captured)
    rows = []
    for number, packet in captured["packets"]:
        if not forced:
            break
        tree, orders = packet_tree(packet, types, forced)
        root = () if packet["cover_options"][3] == "root_expanded" else (packet["part_numbers"][0],)
        for node, route in _paths(tree, root):
            part = node.part_number.strip().upper()
            if part not in forced:
                continue
            found.add(part)
            index = orders.get(id(node))
            rows.append({
                "part_number": part,
                "packet": number,
                "work_order": index,
                "route": route,
                "net_needed": node.net_needed,
                "effect": "excluded" if not index else "needed" if node.net_needed > 0 else "added",
            })
    for part in forced:
        if part not in found:
            rows.append({
                "part_number": part, "packet": None, "work_order": None,
                "route": (), "net_needed": None, "effect": "unmatched",
            })
    return {
        "kind": "forces",
        "total": len(rows),
        "added": sum(row["effect"] == "added" for row in rows),
        "needed": sum(row["effect"] == "needed" for row in rows),
        "rows": page(rows, offset),
    }


def inspection_page(captured, query):
    if query.kind == "units":
        return _units(captured, query.offset)
    return _forces(captured, query.offset)

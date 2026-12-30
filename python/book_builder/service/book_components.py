"""Page through the same packet trees used by the retained Book renderer."""

import json
from pathlib import PureWindowsPath
from typing import Annotated

from pydantic import Field

from book_builder.document_preparation import captured_book_work_order_types
from pcmrp.models import is_book_work_order_assembly

from .api_contract import DocumentNotFound
from .book_comparison import compare_books
from .book_inspection import BookInspectionQuery, inspection_page
from .book_queries import BookSections
from .policy_values import Model

Index = Annotated[int, Field(ge=0)]
PAGE_SIZE = 100


class BookComponentQuery(Model):
    packet: Index = 0
    path: Annotated[tuple[Index, ...], Field(max_length=256)] = ()
    offset: Index = 0


class BookComponent(Model):
    part_number: str
    description: str
    ticket_type: str
    qty_per: float
    qty_required: float
    on_hand: float
    net_needed: float
    has_children: bool
    lead_days: float | None
    can_force_work_order: bool


class BookEditSelection(Model):
    sales_order: tuple[str, ...]
    aerials: tuple[str, ...]
    sections: BookSections
    forced_work_order_part_numbers: tuple[str, ...]


class BookComponentPage(Model):
    packet_count: int
    first_unit: str
    unit_count: int
    unit_parts: tuple[str, ...]
    sales_order: str
    total: int
    component_count: int
    shortage_count: int
    work_order_count: int
    comment_count: int
    selection: BookEditSelection
    rows: Annotated[tuple[BookComponent, ...], Field(max_length=PAGE_SIZE)]


def book_review_json(view, captured, components, *, comparison=None):
    """Only the public review and the selected page may leave the retained capture."""
    if isinstance(components, BookInspectionQuery):
        if components.kind == "changes":
            if comparison is None or comparison["view"]["preparation_id"] != components.compare_to:
                raise DocumentNotFound
            inspection = compare_books(captured, comparison, components.offset)
        else:
            inspection = inspection_page(captured, components)
        view = view | {"inspection": inspection}
        components = None
    return json.dumps(
        view
        | {
            "root_parts": captured["root_parts"],
            "planning": captured["planning"],
            "components": component_page(captured, components) if components is not None else None,
            "drawing_problems": [
                row | {"filename": PureWindowsPath(row["filename"]).name} for row in view["drawing_problems"]
            ],
        },
        separators=(",", ":"),
    ).encode()


def component_page(captured, query):
    packets = captured["packets"]
    if query.packet >= len(packets):
        raise DocumentNotFound
    _, packet = packets[query.packet]
    nodes = packet["tree"]
    for index in query.path:
        if index >= len(nodes):
            raise DocumentNotFound
        nodes = nodes[index]["children"]
    if query.offset and query.offset >= len(nodes):
        raise DocumentNotFound
    enabled_types = {name.upper() for name in captured_book_work_order_types(captured)}
    request = captured["request"]
    if "work_order_count" in packet or "work_order_count" in captured:
        counts = {
            name: sum(entry[name] for _, entry in packets)
            for name in ("component_count", "shortage_count", "comment_count")
        }
        counts["work_order_count"] = (
            captured["work_order_count"]
            if "work_order_count" in captured
            else sum(entry["work_order_count"] for _, entry in packets)
        )
    else:
        # Original preparations retain every occurrence, its part comment, and the original Book selection.
        counts = dict.fromkeys(("component_count", "shortage_count", "comment_count", "work_order_count"), 0)
        forced = {part.strip().upper() for part in request["forced_work_order_part_numbers"]}
        for _, entry in packets:
            pending = list(entry["tree"])
            while pending:
                node = pending.pop()
                short = node["net_needed"] > 0
                counts["component_count"] += 1
                counts["shortage_count"] += short
                counts["comment_count"] += bool((node.get("comment") or "").strip())
                counts["work_order_count"] += is_book_work_order_assembly(
                    node["part_assy"],
                    node["ticket_type"],
                    enabled_types,
                    made_bom=bool(node.get("make_in_house") and node["children"]),
                ) and (short or node["part_number"].strip().upper() in forced)
                pending.extend(node["children"])
    return {
        "packet_count": len(packets),
        "first_unit": packet["part_numbers"][0],
        "unit_count": len(packet["part_numbers"]),
        "unit_parts": packet["part_numbers"],
        "sales_order": packet["sales_order"],
        "total": len(nodes),
        **counts,
        "selection": {name: request[name] for name in ("sales_order", "aerials", "forced_work_order_part_numbers")}
        | {"sections": request["sections"] or {}},
        "rows": [
            {
                "part_number": node["part_number"],
                "description": node["description"],
                "ticket_type": node["ticket_type"],
                "qty_per": node["qty_per"],
                "qty_required": node["qty_required"],
                "on_hand": node["on_hand"],
                "net_needed": node["net_needed"],
                "has_children": bool(node["children"]),
                "lead_days": packet.get("lead_days", {}).get(node["part_number"].strip().upper()),
                "can_force_work_order": is_book_work_order_assembly(
                    node["part_assy"],
                    node["ticket_type"],
                    enabled_types,
                    made_bom=bool(node.get("make_in_house") and node["children"]),
                ),
            }
            for node in nodes[query.offset : query.offset + PAGE_SIZE]
        ],
    }

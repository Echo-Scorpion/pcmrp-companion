"""Paginated, quantity-one BOM review for a selected Production Orders row."""

from datetime import date
from typing import Annotated

from pydantic import Field

from book_builder.production_book_planning import additional_unit_tree
from book_builder.production_catalog import PartNotFound

from .policy_values import Model, PartNumber

PAGE_SIZE = 100
Index = Annotated[int, Field(ge=0, le=1000000)]


class ReportComponentQuery(Model):
    part_number: PartNumber
    path: Annotated[tuple[Index, ...], Field(max_length=256)] = ()
    offset: Index = 0


class ReportComponentRow(Model):
    part_number: PartNumber
    description: str
    ticket_type: str
    qty_per: float
    qty_required: float
    on_hand: float
    net_needed: float
    has_children: bool


class ReportComponentPage(Model):
    business_date: date
    total: Index
    rows: Annotated[tuple[ReportComponentRow, ...], Field(max_length=PAGE_SIZE)]


class ReportComponents:
    """Keep only the last tree, owned by the same source, policy and date as its view."""

    def __init__(self, reader, planning):
        self._reader, self._planning = reader, planning
        self._part = None
        self._tree = []

    def page(self, params):
        part = params["part_number"]
        snapshot = self._planning.capture()
        if self._part != part:
            if not self._reader.get_part(part):
                raise PartNotFound(part)
            # This panel reviews one assembly after booked demand, even if an open sale is fractional.
            tree = additional_unit_tree(self._reader, snapshot, self._planning.inventory(), part)
            self._part, self._tree = part, tree
        nodes = self._tree
        for index in params["path"]:
            if index >= len(nodes):
                raise PartNotFound("Component no longer in selection")
            nodes = nodes[index].children
        offset = params["offset"]
        if offset and offset >= len(nodes):
            raise PartNotFound("Component page unavailable")
        return {
            "business_date": snapshot.as_of_date,
            "total": len(nodes),
            "rows": [
                {
                    "part_number": node.part_number,
                    "description": node.description,
                    "ticket_type": getattr(node.ticket_type, "value", node.ticket_type),
                    "qty_per": node.qty_per,
                    "qty_required": node.qty_required,
                    "on_hand": node.on_hand,
                    "net_needed": node.net_needed,
                    "has_children": bool(node.children),
                }
                for node in nodes[offset : offset + PAGE_SIZE]
            ],
        }

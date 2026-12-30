"""Direct component lookup for a manual Work Order on the current Inventory view."""

from datetime import date
from typing import Annotated

from pydantic import Field

from book_builder.production_catalog import PartNotFound
from book_builder.production_work_orders import capture_individual_inputs

from .policy_values import Model, PartNumber

PAGE_SIZE = 100
Offset = Annotated[int, Field(ge=0, le=1_000_000)]


class WorkOrderComponentQuery(Model):
    part_number: PartNumber
    offset: Offset = 0


class WorkOrderComponentRow(Model):
    part_number: PartNumber
    description: str
    part_assy: str
    ticket_type: str
    qty_per: float
    qty_required: float
    on_hand: float


class WorkOrderComponentPage(Model):
    part_number: PartNumber
    business_date: date
    total: Offset
    rows: Annotated[tuple[WorkOrderComponentRow, ...], Field(max_length=PAGE_SIZE)]


class WorkOrderComponents:
    """Reuse the prepared packet's descriptive BOM rules and keep one root's direct rows for paging."""

    def __init__(self, reader, planning):
        self.reader, self.planning = reader, planning
        self.part = None
        self.rows = []

    def page(self, params):
        part = params["part_number"]
        if part != self.part:
            roots, _ = capture_individual_inputs(self.reader, self.planning, [{"part_number": part, "qty": 1}])
            if not roots:
                raise PartNotFound(part)
            self.rows = [
                {
                    "part_number": node.part_number,
                    "description": node.description,
                    "part_assy": node.part_assy,
                    "ticket_type": getattr(node.ticket_type, "value", node.ticket_type),
                    "qty_per": node.qty_per,
                    "qty_required": node.qty_required,
                    "on_hand": node.on_hand,
                }
                for node in roots[0][2].children
            ]
            self.part = part
        offset = params["offset"]
        if offset and offset >= len(self.rows):
            raise PartNotFound("Component page unavailable")
        return {
            "part_number": part,
            "business_date": self.planning.capture().as_of_date,
            "total": len(self.rows),
            "rows": [row.copy() for row in self.rows[offset : offset + PAGE_SIZE]],
        }

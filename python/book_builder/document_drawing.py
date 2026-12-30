"""Adapt captured document nodes to Catalog's immutable inclusion inputs."""

from book_builder.production_catalog import PrintPart
from pcmrp.classifier import is_raw_material
from pcmrp.models import BomNode


def print_part(node: BomNode) -> PrintPart:
    return PrintPart(
        part_number=node.part_number,
        ticket_type=str(node.ticket_type),
        raw_material=is_raw_material(node),
        has_print=node.override_has_print,
        print_file=node.override_print_file,
    )

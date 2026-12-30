"""Read the actual Book work order occurrences from a verified immutable capture."""

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from book_builder.document_preparation import captured_book_work_order_types, restored_node
from pcmrp.models import book_work_order_groups

from .individual_review import IndividualPreparationView
from .policy_values import Model, PartNumber
from .report_results import ResultIdentity


class BookOverlapLine(Model):
    part_number: PartNumber
    revision: str
    match: Literal["same_revision", "different_revision", "unknown_revision"]
    quantity: str
    occurrences: Annotated[int, Field(ge=1)]


class BookOverlapBuild(Model):
    packet_number: Annotated[int, Field(ge=1, le=10000)]
    sales_order: str
    unit_parts: tuple[PartNumber, ...]
    lines: tuple[BookOverlapLine, ...]


class BookOverlap(Model):
    job_id: ResultIdentity
    preparation_id: ResultIdentity
    generated: bool
    business_date: str
    builds: Annotated[tuple[BookOverlapBuild, ...], Field(max_length=10000)]

    def contains(self, packet_number):
        return any(build.packet_number == packet_number and build.lines for build in self.builds)


def _revision_match(current, previous):
    if not current or not previous:
        return "unknown_revision"
    return "same_revision" if current == previous else "different_revision"


def book_overlap(job_id: str, captured: dict, reviewed: IndividualPreparationView) -> BookOverlap:
    """Do not pool different units, revisions or Work Orders omitted by the retained Book."""
    manual = {packet.part_number: packet.root.rev_level.strip() for packet in reviewed.packets}
    types = captured_book_work_order_types(captured)
    forced = captured["request"]["forced_work_order_part_numbers"]
    builds = []
    for number, (_, packet) in enumerate(captured["packets"], 1):
        tree = [restored_node(root) for root in packet["tree"]]
        totals = {}
        for _, nodes in book_work_order_groups(tree, types, forced):
            for node in nodes:
                part = node.part_number.strip().upper()
                if part not in manual:
                    continue
                # Same fallback as pdf_generator.generate_work_order for forced occurrences.
                amount = Decimal(str(node.net_needed if node.net_needed > 0 else node.qty_required))
                key = (part, node.rev_level.strip())
                quantity, count = totals.get(key, (Decimal(0), 0))
                totals[key] = (quantity + amount, count + 1)
        builds.append(
            BookOverlapBuild(
                packet_number=number,
                sales_order=packet["sales_order"],
                unit_parts=tuple(packet["part_numbers"]),
                lines=tuple(
                    BookOverlapLine(
                        part_number=part,
                        revision=revision,
                        match=_revision_match(manual[part], revision),
                        quantity=format(quantity, "f"),
                        occurrences=count,
                    )
                    for (part, revision), (quantity, count) in totals.items()
                ),
            )
        )
    preparation_id = captured["view"]["preparation_id"]
    return BookOverlap(
        job_id=job_id,
        preparation_id=preparation_id,
        generated=job_id != preparation_id,
        business_date=captured["planning"]["as_of_date"],
        builds=tuple(builds),
    )

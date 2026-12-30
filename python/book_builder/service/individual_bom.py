"""Manual unit BOM projections and their exact admitted calculation basis."""

from datetime import date
from typing import Annotated, Literal

from pydantic import Field

from book_builder.contract_json import read_object

from .individual_results import CapturedIndividualPlanning
from .policy_values import Model, PartNumber
from .report_results import ResultIdentity, SourceFreshness
from .report_work import MAX_RESULT_BYTES, Digest


class IndividualBomNode(Model):
    part_number: PartNumber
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
    ticket_type: str
    children: tuple["IndividualBomNode", ...]
    is_override: bool
    override_notes: str
    force_work_order: bool
    comment: str


class IndividualBomBasis(Model):
    generation_id: Digest
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    business_date: date


class IndividualBomView(Model):
    bom_id: ResultIdentity
    unit_quantity: Literal[1]
    root: IndividualBomNode
    planning: CapturedIndividualPlanning
    source: SourceFreshness


class IndividualBomResult(IndividualBomView):
    schema_name: Literal["managed-individual-bom-1"] = Field(alias="schema")
    basis: IndividualBomBasis


def public_individual_node(node):
    values = {name: node[name] for name in IndividualBomNode.model_fields if name != "children"}
    values["children"] = [public_individual_node(child) for child in node["children"]]
    return values


def individual_bom_result(payload, job_id, command):
    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_RESULT_BYTES:
        raise ValueError("Individual BOM exceeds its bound")
    original = read_object(payload)
    value = IndividualBomResult.model_validate_json(payload)
    if (
        value.bom_id != job_id.hex
        or type(original["unit_quantity"]) is not int
        or value.root.part_number != command.part_number
        or value.root.qty_required != 1
        or value.root.qty_per != 1
        or value.basis.generation_id != command.generation_id
        or value.basis.policy_revision != command.policy_revision
        or value.basis.business_date != command.business_date
        or value.planning.as_of_date != command.business_date
        or value.planning.source_time != value.source.last_load
    ):
        raise ValueError("Individual BOM differs from its admitted unit calculation")
    return original

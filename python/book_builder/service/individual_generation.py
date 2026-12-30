"""Typed merged and packet originals from a single retained Individual order."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .individual_queries import ManualWorkOrder
from .individual_results import SkippedIndividual
from .policy_values import Model
from .report_results import OriginalPDF, ResultIdentity, SourceFreshness
from .report_work import MAX_PDF_BYTES, MAX_PDF_PAGES, MAX_RESULT_BYTES, GenerateIndividual


class PacketOriginal(ManualWorkOrder):
    artifact: OriginalPDF
    relative_path: Annotated[str, Field(pattern=r"^originals/[a-f0-9]{32}\.pdf$")]
    has_drawing: bool


class IndividualGenerationResult(Model):
    schema_name: Literal["managed-individual-pdf-1"] = Field(alias="schema")
    preparation_id: ResultIdentity
    source: SourceFreshness
    artifact: OriginalPDF
    relative_path: Annotated[str, Field(pattern=r"^originals/[a-f0-9]{32}\.pdf$")]
    packets: Annotated[tuple[PacketOriginal, ...], Field(min_length=1, max_length=500)]
    skipped: Annotated[tuple[SkippedIndividual, ...], Field(max_length=500)]

    @model_validator(mode="after")
    def ordered_originals(self):
        originals = (self, *self.packets)
        if (
            any(row.relative_path != f"originals/{row.artifact.artifact_id}.pdf" for row in originals)
            or len({row.artifact.artifact_id for row in originals}) != len(originals)
            or len({row.part_number for row in self.packets}) != len(self.packets)
            or len({row.part_number for row in self.skipped}) != len(self.skipped)
            or {row.part_number for row in self.packets} & {row.part_number for row in self.skipped}
            or sum(row.artifact.byte_length for row in originals) > 2 * MAX_PDF_BYTES
            or sum(row.artifact.page_count for row in self.packets) > MAX_PDF_PAGES
            or self.artifact.page_sizes != tuple(page for row in self.packets for page in row.artifact.page_sizes)
        ):
            raise ValueError("Individual original group identity or order differs")
        return self


def individual_generation_result(payload: bytes, command: GenerateIndividual, *, retained_preparation: bytes) -> dict:
    import base64
    from hashlib import sha256

    from book_builder.contract_json import read_object

    from .individual_results import individual_preparation_result

    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_RESULT_BYTES:
        raise ValueError("Individual generation exceeds its bound")
    value = IndividualGenerationResult.model_validate_json(payload)
    if sha256(retained_preparation).hexdigest() != command.preparation_result_sha256:
        raise ValueError("Individual generation preparation bytes differ")
    prepared = individual_preparation_result(retained_preparation, command.preparation_id)
    captured = read_object(base64.b64decode(prepared["resource"]["data_base64"], validate=True))
    expected = {row.part_number: row.qty for row in command.items}
    skipped = {row.part_number for row in value.skipped}
    if (
        value.preparation_id != command.preparation_id.hex
        or any(
            prepared["basis"][name] != expected_value
            for name, expected_value in (
                ("generation_id", command.generation_id),
                ("policy_revision", command.policy_revision),
                ("business_date", command.business_date.isoformat()),
            )
        )
        or skipped - expected.keys()
        or [(row.part_number, row.qty) for row in value.packets]
        != [(row.part_number, row.qty) for row in command.items if row.part_number not in skipped]
        or [row.part_number for row in value.skipped]
        != [row.part_number for row in command.items if row.part_number in skipped]
        or [(row.part_number, row.qty, row.has_drawing) for row in value.packets]
        != [(row["part_number"], row["qty"], bool(row["drawing"]["files"])) for row in captured["packets"]]
        or [row.model_dump() for row in value.skipped] != captured["skipped"]
        or value.source.model_dump() != prepared["view"]["source"]
    ):
        raise ValueError("Generated Individual selection differs from its retained command")
    return read_object(payload)

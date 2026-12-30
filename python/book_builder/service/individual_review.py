"""Public packet review projected from an already validated retained preparation."""

import base64
import json
from pathlib import PureWindowsPath
from typing import Annotated, Literal

from pydantic import Field, model_validator

from book_builder.contract_json import read_object

from .individual_bom import IndividualBomNode, public_individual_node
from .individual_queries import ManualWorkOrder
from .individual_results import CapturedIndividualPlanning, IndividualReview, SkippedIndividual
from .library_resources import MAX_ITEMS
from .policy_values import Model
from .report_work import MAX_PDF_BYTES, MAX_PDF_PAGES, Digest


class IndividualDrawingReview(Model):
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_PDF_BYTES)]
    page_count: Annotated[int, Field(ge=1, le=MAX_PDF_PAGES)]


class IndividualPacketReview(ManualWorkOrder):
    root: IndividualBomNode
    drawing_exclusion: Literal["explicit_exclusion", "purchased_raw_material"] | None
    drawings: Annotated[tuple[IndividualDrawingReview, ...], Field(max_length=MAX_ITEMS)]

    @model_validator(mode="after")
    def matching_manual_packet(self):
        if (
            self.root.part_number != self.part_number
            or self.root.qty_required != self.qty
            or self.root.qty_per != 1
            or (self.drawing_exclusion is not None and self.drawings)
        ):
            raise ValueError("Reviewed Individual packet differs from its manual root")
        return self


class IndividualPreparationView(IndividualReview):
    planning: CapturedIndividualPlanning
    packets: Annotated[tuple[IndividualPacketReview, ...], Field(max_length=500)]
    skipped: Annotated[tuple[SkippedIndividual, ...], Field(max_length=500)]


def individual_preparation_view(result):
    """No source, policy, library, PDF or filesystem reads accompany review."""
    captured = read_object(base64.b64decode(result["resource"]["data_base64"], validate=True))
    originals = {
        row["path"]: {name: row["artifact"][name] for name in ("sha256", "byte_length", "page_count")}
        for row in captured["drawing_resources"]["files"]
    }
    view = result["view"]
    public = view | {
        "drawing_problems": [
            row | {"filename": PureWindowsPath(row["filename"]).name} for row in view["drawing_problems"]
        ],
        "planning": captured["planning"],
        "packets": [
            {
                "part_number": row["part_number"],
                "qty": row["qty"],
                "root": public_individual_node(row["root"]),
                "drawing_exclusion": row["drawing"]["exclusion"],
                "drawings": [originals[path] for path in row["drawing"]["files"]],
            }
            for row in captured["packets"]
        ],
        "skipped": captured["skipped"],
    }
    return IndividualPreparationView.model_validate_json(json.dumps(public, allow_nan=False)).model_dump(mode="json")

"""The drawing review contract contains Companion identities only. Vault never supplies these values."""

from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Digest
from .library_resources import MAX_FILE_BYTES
from .library_selection import LibrarySelection
from .policy_values import Model, PartNumber


def _label(value):
    if value != value.strip() or any(ord(c) < 32 for c in value):
        raise ValueError("Provide a single, unambiguous drawing label")
    return value


DrawingLabel = Annotated[str, Field(min_length=1, max_length=80), AfterValidator(_label)]


class DrawingReference(LibrarySelection):
    item_id: Annotated[str, Field(min_length=1, max_length=512, pattern=r"^[^\x00-\x1f]+$")]
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_FILE_BYTES)]


class DrawingOriginal(DrawingReference):
    filename: Annotated[str, Field(min_length=1, max_length=255)]
    page_count: Annotated[int, Field(ge=1)]


class DrawingBasis(Model):
    description: str
    source_revision: str
    bom_revision: str | None
    effective_date: str | None
    serial_scope: str


class DrawingEdition(Model):
    part_number: PartNumber
    drawing_number: DrawingLabel
    drawing_revision: DrawingLabel


class DrawingRelease(DrawingEdition):
    original: DrawingOriginal
    basis: DrawingBasis
    approved_at: str
    published_at: str | None
    print_basis: Literal[
        "explicit_exclusion",
        "purchased_raw_material",
        "custom_file",
        "part_match",
        "multiple_matches",
        "different_file",
        "not_matched",
    ]


class ReadDrawingReview(Model):
    action: Literal["drawing_review"]
    part_number: PartNumber
    published_only: bool = True


class DrawingReviewResult(Model):
    action: Literal["drawing_review"]
    part_number: PartNumber
    release: DrawingRelease | None
    # Review controls and unpublished decisions never appear in the floor lookup.
    basis: DrawingBasis | None
    review_token: Digest | None
    attention: Literal["recheck", "withdrawn", "future"] | None


class DrawingDecision(Model):
    part_number: PartNumber
    review_token: Digest
    reason: Annotated[str, Field(min_length=1, max_length=512, pattern=r"^[^\x00-\x1f]+$"), AfterValidator(_label)]


class ApproveDrawing(DrawingDecision):
    action: Literal["approve_drawing"]
    drawing_number: DrawingLabel
    drawing_revision: DrawingLabel
    original: DrawingReference


class PublishDrawing(DrawingDecision):
    action: Literal["publish_drawing"]
    original: DrawingReference


class WithdrawDrawing(DrawingDecision):
    action: Literal["withdraw_drawing"]


class ReadDrawingCopies(LibrarySelection):
    action: Literal["drawing_copies"]
    copies: Annotated[tuple[DrawingReference, ...], Field(min_length=1, max_length=8)]

    @model_validator(mode="after")
    def unique_selections(self):
        if len(set(self.copies)) != len(self.copies) or any(c.resource_id != self.resource_id for c in self.copies):
            raise ValueError("Review each distinct copy in the selected library")
        return self


class DrawingCopyReview(Model):
    saved: DrawingReference
    filename: str | None
    edition: DrawingEdition | None
    outcome: Literal["unchanged", "changed", "superseded", "missing", "unverified", "ambiguous", "no_release"]
    current: DrawingOriginal | None
    replacement: DrawingEdition | None


class DrawingCopiesResult(LibrarySelection):
    action: Literal["drawing_copies"]
    checked_at: str
    observed_at: str
    rows: tuple[DrawingCopyReview, ...]


DRAWING_READS = frozenset({"drawing_review", "drawing_copies"})
DRAWING_WRITES = frozenset({"approve_drawing", "publish_drawing", "withdraw_drawing"})

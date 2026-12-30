"""Procedure-specific values shared by authoring, review, media and output."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Revision
from .controlled_values import Code, Short
from .lean_values import LeanId, LeanLabel, LeanPhoto, LeanText
from .policy_values import Model
from .sop_cover import SopCoverNotes
from .sop_formatting import SopMarks, check_marks

SopDigest = Annotated[str, Field(pattern="^[0-9a-f]{64}$")]
SopSeconds = Annotated[int, Field(ge=1, le=86400)]
SopSize = Annotated[int, Field(ge=1, le=8_388_608)]
SopRole = Literal["show", "good", "bad"]
SopMime = Literal["image/jpeg", "image/png", "video/mp4", "video/webm"]


class SopDocumentSource(Model):
    manual: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    code: Code
    revision: Revision
    page: Annotated[int, Field(ge=1, le=64)]
    sha256: SopDigest
    detail: Short | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def whole_manual(self):
        if self.manual and self.page != 1:
            raise ValueError("An entire manual opens from the start")
        return self


class SopSourceStatus(Model):
    step: Annotated[int, Field(ge=1, le=40)]
    state: Literal["current", "superseded", "withdrawn", "unavailable"]
    current_revision: Revision | None


class SopMedia(Model):
    sha256: SopDigest
    mime: SopMime
    size: SopSize
    role: SopRole
    alt: LeanLabel
    duration_ms: Annotated[int, Field(ge=1, lt=60_000)] | None = None

    @model_validator(mode="after")
    def clip_or_image(self):
        if self.mime.startswith("video/"):
            if not self.duration_ms or self.role != "show":
                raise ValueError("Specify the playback time for a video under one minute")
        elif self.duration_ms is not None or self.size > 120_000:
            raise ValueError("Use a single image up to 120 KB")
        return self


class SopField(Model):
    label: LeanLabel
    text: LeanText
    marks: SopMarks = ()

    @model_validator(mode="after")
    def exact_formatting(self):
        check_marks(self.text, self.marks)
        return self


class SopLink(Model):
    procedure_id: LeanId
    revision: Revision


class SopPerson(Model):
    sid: str
    name: str | None


SopColour = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
SopInk = Literal["black", "white"]


class SopBrand(Model):
    """Omission uses the installed badge. An empty brand intentionally hides it."""

    name: Annotated[LeanLabel, Field(max_length=48)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    logo: LeanPhoto | None = Field(default=None, exclude_if=lambda value: value is None)


class SopCards(Model):
    """Printed cues only. Neither face changes the signed result or QR destination."""

    pending_colour: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    pending_text: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    pending_label: Annotated[LeanLabel, Field(max_length=16)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    pending_note: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    passed_colour: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    passed_text: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    passed_label: Annotated[LeanLabel, Field(max_length=16)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    passed_first: bool = Field(default=False, exclude_if=lambda value: not value)


class SopPaper(Model):
    orientation: Literal["portrait", "landscape"] = "portrait"
    steps_per_page: Literal[1, 2, 4, 6] = 4
    cover: bool = False
    colour: Literal["navy", "teal", "graphite", "burgundy"] = "navy"
    watermark: LeanLabel | None = None
    full_images: bool = False
    cover_notes: SopCoverNotes | None = Field(default=None, exclude_if=lambda value: value is None)
    # Additions stay absent in legacy save and issue digests.
    brand: SopBrand | None = Field(default=None, exclude_if=lambda value: value is None)
    cards: SopCards | None = Field(default=None, exclude_if=lambda value: value is None)
    border_colour: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    header_colour: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    header_text: SopInk | None = Field(default=None, exclude_if=lambda value: value is None)
    footer_colour: SopColour | None = Field(default=None, exclude_if=lambda value: value is None)
    footer_text: SopInk | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def visible_notes(self):
        if self.cover_notes and not self.cover:
            raise ValueError("Enable the cover sheet or remove its sections")
        return self

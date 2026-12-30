"""Narrow, mutually exclusive signed desktop and staff phone requests."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Revision
from .lean_procedures import Language, ProcedureStatus
from .lean_values import LeanBody, LeanGrid, LeanId, LeanLabel, LeanResponse, LeanText
from .policy_values import Model
from .sop_media import SopUpload
from .sop_values import SopDigest, SopMedia, SopSize

PairId = Annotated[str, Field(pattern=r"^C[A-F0-9]{24}$")]
TicketCode = Annotated[str, Field(pattern=r"^[A-F0-9]{32}$")]
Ticket = Annotated[TicketCode, Field(repr=False)]
Part = Annotated[int, Field(ge=0, le=46)]
Step = Annotated[int, Field(ge=1, le=40)]
Capacity = Annotated[int, Field(ge=0, le=24 * 1024 * 1024)]
Slots = Annotated[int, Field(ge=0, le=40)]
Characters = Annotated[int, Field(ge=0, le=1200)]


def pair_id(fingerprint):
    return "C" + fingerprint[:24].upper()


class SopCaptureScope(Model):
    procedure_id: LeanId
    expected_revision: Cursor
    expected_status: ProcedureStatus | None
    folder: LeanLabel | None
    language: Language
    draft_sha256: SopDigest
    step: Step | None
    spaces: Slots
    max_bytes: Capacity
    word_space: Characters = Field(default=1200, exclude_if=lambda value: value == 1200)
    edit_revision: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def limits(self):
        if (self.expected_revision == "0") != (self.expected_status is None):
            raise ValueError("Check the original procedure revision")
        if self.step and self.spaces > 6 or not self.step and not self.spaces:
            raise ValueError("Check remaining steps or attachment slots")
        if self.edit_revision and (
            self.expected_revision == "0"
            or self.step is not None
            or self.spaces != 1
            or self.max_bytes
            or self.word_space
        ):
            raise ValueError("Edit a saved revision separately from collecting attachments")
        return self


class SopCaptureRow(Model):
    title: LeanLabel | None = None
    words: LeanText | None = None
    media: tuple[SopMedia, ...] = Field(default=(), max_length=6)

    @model_validator(mode="after")
    def content(self):
        if not self.words and not self.media:
            raise ValueError("Attach a file or describe the work")
        return self


Rows = Annotated[tuple[SopCaptureRow, ...], Field(min_length=1, max_length=40)]


class SopCapturePiece(Model):
    sha256: SopDigest
    size: SopSize
    part: Part
    data: Annotated[str, Field(min_length=4, max_length=240_000, repr=False)]


class SopCaptureQuery(LeanBody):
    scope: SopCaptureScope
    pair_id: PairId | None = None
    sha256: SopDigest | None = None
    part: Part | None = None

    @model_validator(mode="after")
    def piece(self):
        if bool(self.sha256) != (self.part is not None) or (self.sha256 and not self.pair_id):
            raise ValueError("Choose a file from one submitted take")
        return self


class SopCaptureView(LeanResponse):
    state: Literal["unavailable", "offer", "waiting", "sending", "ready"]
    saved_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    pair_id: PairId | None = Field(default=None, exclude_if=lambda v: v is None)
    ticket_sha256: SopDigest | None = Field(default=None, exclude_if=lambda v: v is None)
    qr: LeanGrid | None = Field(default=None, exclude_if=lambda v: v is None, repr=False)
    expires_at: str | None = Field(default=None, exclude_if=lambda v: v is None)
    remaining_seconds: int | None = Field(default=None, exclude_if=lambda v: v is None)
    rows: Rows | None = Field(default=None, exclude_if=lambda v: v is None)
    piece: SopCapturePiece | None = Field(default=None, exclude_if=lambda v: v is None)


class SopPair(LeanBody):
    scope: SopCaptureScope
    pair_id: PairId
    action: Literal["open", "close"]
    ticket_sha256: SopDigest | None = None

    @model_validator(mode="after")
    def manage(self):
        if (
            (self.action == "open") != bool(self.ticket_sha256)
            or self.ticket_sha256
            and self.pair_id != pair_id(self.ticket_sha256)
        ):
            raise ValueError("Choose the original pairing code")
        return self


class SopPhoneQuery(LeanBody):
    ticket: Ticket


class SopPhoneView(LeanResponse):
    state: Literal["waiting", "sending", "ready"]
    edit_revision: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    saved_revision: Revision | None = Field(default=None, exclude_if=lambda value: value is None)
    code: Annotated[str, Field(pattern=r"^[A-F0-9]{4}$")]
    expires_at: str
    remaining_seconds: int
    language: Language
    step: Step | None
    spaces: Slots
    max_bytes: Capacity
    word_space: Characters


class SopSend(SopPhoneQuery):
    transfer_id: Annotated[str, Field(pattern=r"^T[A-F0-9]{24}$")]
    sequence: Annotated[int, Field(ge=1, le=200)]
    piece: SopCapturePiece | None = None
    rows: Rows | None = None

    @model_validator(mode="after")
    def transfer(self):
        if bool(self.piece) == bool(self.rows):
            raise ValueError("Send one file piece or confirm the finished take")
        if self.piece:
            # The phone can only stage instruction media. Reuse typed piece size and exact base64 checks.
            SopUpload(expected_context=self.expected_context, purpose="instruction", **self.piece.model_dump())
        return self

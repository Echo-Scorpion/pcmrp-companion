"""Contracts for a reviewed station copy and the physical sheet's independent history."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from .api_contract import Revision
from .lean_procedures import Language
from .lean_values import LeanBody, LeanId, LeanLabel, LeanOffset, LeanQuery, LeanResponse, LeanText
from .policy_values import Model
from .sop_values import SopDigest, SopPaper, SopSize

CopyId = Annotated[str, Field(pattern=r"^P[0-9A-F]{24}$")]
Pages = Annotated[int, Field(ge=1, le=64)]
Status = Literal["issued", "placed", "withdrawn"]


class SopCopyQuery(LeanBody):
    copy_id: CopyId
    procedure_id: LeanId
    revision: Revision


class SopIssue(SopCopyQuery):
    sha256: SopDigest
    size: SopSize
    pages: Pages
    language: Language
    location: LeanLabel
    paper: SopPaper
    reviewed: Literal[True]

    @field_validator("reviewed", mode="before")
    @classmethod
    def conscious_confirmation(cls, value):
        if value is not True:
            raise ValueError("Review the exact PDF before issue")
        return value

    @model_validator(mode="after")
    def approved_notes_only(self):
        if self.paper.cover_notes or self.paper.brand is not None or self.paper.cards is not None:
            raise ValueError("Cover text, branding and card instructions belong to the approved revision")
        return self


class SopPlacement(SopCopyQuery):
    expected_version: Revision
    action: Literal["placed", "withdrawn"]
    note: LeanText | None = None

    @model_validator(mode="after")
    def disposition(self):
        if self.action == "withdrawn" and not self.note:
            raise ValueError("Say what happened to the copy")
        return self


class SopCopyState(Model):
    status: Status
    version: Revision
    current: Revision
    replace: bool
    held: bool


class SopCopyFile(LeanResponse):
    state: SopCopyState
    copy_id: CopyId
    procedure_id: LeanId
    revision: Revision
    sha256: SopDigest
    size: SopSize
    data: str


class SopCopiesQuery(LeanQuery):
    procedure_id: LeanId | None = None
    replacements: bool = False
    include_withdrawn: bool = True


class SopCopyEvent(Model):
    version: Revision
    action: Status
    actor: str
    at: datetime
    note: LeanText | None


class SopCopyItem(SopCopyState):
    copy_id: CopyId
    procedure_id: LeanId
    revision: Revision
    title: LeanLabel
    location: LeanLabel
    paper: SopPaper
    language: Language
    pages: Pages
    size: SopSize
    sha256: SopDigest
    events: tuple[SopCopyEvent, ...]


class SopCopies(LeanResponse):
    items: tuple[SopCopyItem, ...]
    next_offset: LeanOffset | None

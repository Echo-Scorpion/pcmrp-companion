"""Bounded display and trainer commands. The posted page never accepts a mutation."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .api_contract import Cursor, Digest, Revision
from .lean_values import LeanBody, LeanDate, LeanGrid, LeanId, LeanLabel, LeanResponse, LeanText
from .policy_values import Model
from .skills_station_values import Ticket

Identity = Literal["initials", "full"]
Rating = Annotated[int, Field(ge=0, le=4)]


class PostedMatrixQuery(Model):
    token: Ticket = Field(repr=False)


class BoardStatusQuery(LeanBody):
    matrix_id: LeanId


class BoardChange(BoardStatusQuery):
    confirmed: Literal[True]
    expected_version: Cursor
    expected_matrix: Revision | None = None
    names: Identity | None = None
    days: Annotated[int, Field(ge=1, le=365)] | None = None

    @model_validator(mode="after")
    def complete(self):
        if bool(self.days) != bool(self.expected_matrix) or bool(self.names) != bool(self.days):
            raise ValueError("Review the version, audience and lifetime together")
        if not self.days and self.expected_version == "0":
            raise ValueError("Choose a posted matrix to stop sharing")
        return self


class BoardStatus(LeanResponse):
    available: bool
    version: Cursor
    active: bool
    can_manage: bool
    names: Identity | None = None
    expires_at: str | None = None
    token: Ticket | None = Field(default=None, repr=False)
    url: str | None = Field(default=None, repr=False)
    qr: LeanGrid | None = Field(default=None, repr=False)


class BoardCell(Model):
    level: Rating | None
    state: Literal["unassigned", "unassessed", "current", "below", "renew", "review"]


class BoardMember(Model):
    index: int
    name: str
    cells: tuple[BoardCell, ...]


class BoardSubject(Model):
    name: LeanLabel
    level: Rating
    minimum: int | None


class PostedMatrix(Model):
    name: LeanLabel
    checked_at: str
    version: Revision
    levels: tuple[LeanText, ...]
    display: Literal["quadrants", "percent", "numbers"]
    subjects: tuple[BoardSubject, ...]
    people: tuple[BoardMember, ...]
    training_origin: str | None


class WitnessQuery(LeanBody):
    token: Ticket = Field(repr=False)
    member: Annotated[int, Field(ge=0, le=99)]
    subject: Annotated[int, Field(ge=0, le=29)]


class WitnessPreview(LeanResponse):
    name: LeanLabel
    employee: LeanLabel
    trainer: LeanLabel
    skill: LeanLabel
    levels: tuple[LeanText, ...]
    target: Rating
    date: LeanDate
    procedure_id: LeanId | None
    procedure_revision: Revision | None
    visit: Digest


class WitnessSignoff(WitnessQuery):
    visit: Digest
    level: Rating
    evidence: LeanText
    operator: LeanLabel
    trainer: LeanLabel
    confirmed: Literal[True]

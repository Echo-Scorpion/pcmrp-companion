"""Signed approval history. Only a selected volume or a bound step asset can include bytes."""

from datetime import datetime
from typing import Annotated

from pydantic import Field, model_validator

from .api_contract import Revision
from .lean_procedures import Language
from .lean_values import LeanBody, LeanId, LeanLabel, LeanResponse
from .policy_values import Model
from .sop_values import SopDigest, SopDocumentSource, SopMedia, SopSize


class SopApprovalVolume(Model):
    language: Language
    volume: Annotated[int, Field(ge=1, le=2147483647)]


class SopApprovalPdfsQuery(LeanBody):
    procedure_id: LeanId
    revision: Revision
    file: SopApprovalVolume | None = None
    include_attachments: bool = False
    media_sha256: SopDigest | None = None

    @model_validator(mode="after")
    def one_selection(self):
        if sum((self.include_attachments, self.file is not None, self.media_sha256 is not None)) > 1:
            raise ValueError("Choose an index, one audit PDF or one item of media")
        return self


class SopApprovalAttachments(Model):
    step: Annotated[int, Field(ge=1, le=40)]
    media: tuple[SopMedia, ...] = Field(max_length=7)
    captions: dict[Language, tuple[LeanLabel, ...]]
    document_source: SopDocumentSource | None = Field(default=None, exclude_if=lambda value: value is None)


class SopApprovalPdfItem(SopApprovalVolume):
    pages: Annotated[int, Field(ge=1, le=64)]
    size: SopSize
    sha256: SopDigest
    source_sha256: SopDigest


class SopApprovalPdfState(Model):
    current: Revision | None
    held: bool
    archived: bool


class SopApprovalPdfs(LeanResponse):
    procedure_id: LeanId
    revision: Revision
    previous_revision: Revision | None
    next_revision: Revision | None
    approved_at: datetime
    approved_by: str | None
    state: SopApprovalPdfState
    items: tuple[SopApprovalPdfItem, ...]
    data: str | None = Field(default=None, exclude_if=lambda value: value is None)
    attachments: tuple[SopApprovalAttachments, ...] | None = Field(default=None, exclude_if=lambda value: value is None)
    media_data: str | None = Field(default=None, exclude_if=lambda value: value is None)

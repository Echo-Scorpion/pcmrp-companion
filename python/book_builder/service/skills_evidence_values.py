"""Closed, bounded supervisor evidence. No local paths, display names or employee sign-in claims."""

import base64
from typing import Annotated

from pydantic import Field, model_validator

from .api_contract import Revision
from .controlled_values import CHUNK_BYTES, MAX_ORIGINAL, CertificateFile, Identifier
from .lean_values import LeanBody, LeanId, LeanLabel, LeanPhoto, LeanResponse
from .policy_values import Model

SkillsPoint = tuple[Annotated[int, Field(ge=0, le=400)], Annotated[int, Field(ge=0, le=100)]]
SkillsStroke = Annotated[tuple[SkillsPoint, ...], Field(min_length=2, max_length=600)]
ChunkOffset = Annotated[int, Field(ge=0, lt=MAX_ORIGINAL, multiple_of=CHUNK_BYTES)]
ChunkData = Annotated[str, Field(min_length=4, max_length=CHUNK_BYTES * 4 // 3)]


class SkillsSignature(Model):
    name: LeanLabel
    ink: Annotated[tuple[SkillsStroke, ...], Field(max_length=30)] = ()

    @model_validator(mode="after")
    def bounded(self):
        if sum(map(len, self.ink)) > 2000:
            raise ValueError("Keep the signature within 2,000 points")
        return self


class SkillsSignatures(Model):
    trainer: SkillsSignature
    operator: SkillsSignature

    @model_validator(mode="after")
    def independent(self):
        for signature in (self.trainer, self.operator):
            if signature.ink and not any(len(set(stroke)) > 1 for stroke in signature.ink):
                raise ValueError("Draw a signature or clear the drawing and type the name")
        if self.trainer.ink and self.trainer.ink == self.operator.ink:
            raise ValueError("Collect a separate mark from each signer")
        return self


class SkillsEmployeeDetails(Model):
    site: LeanLabel | None = Field(default=None, exclude_if=lambda value: value is None)
    clock_number: Annotated[LeanLabel, Field(max_length=32)] | None = None
    department: LeanLabel | None = None
    tags: Annotated[tuple[LeanLabel, ...], Field(max_length=12)] = ()

    @model_validator(mode="after")
    def distinct_tags(self):
        if len(set(" ".join(tag.split()).casefold() for tag in self.tags)) != len(self.tags):
            raise ValueError("Use each employee tag only once")
        return self


class SkillsUpload(LeanBody):
    employee_id: LeanId
    skill_id: LeanId
    expected_version: Revision
    upload_id: Identifier
    file: CertificateFile
    offset: ChunkOffset
    data_base64: ChunkData
    # Only an explicit final part can link evidence to an existing grade.
    # Ordinary stage-only commands retain their exact historical digest.
    assessment_version: Revision | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def bounded(self):
        data = base64.b64decode(self.data_base64, validate=True)
        if not data or len(data) != min(CHUNK_BYTES, self.file.byte_length - self.offset):
            raise ValueError("Check the certificate size and part number")
        if base64.b64encode(data).decode("ascii") != self.data_base64:
            raise ValueError("Check the certificate encoding")
        if self.assessment_version is not None and (
            self.file.media_type != "application/pdf"
            or self.offset + len(data) != self.file.byte_length
            or int(self.assessment_version) > int(self.expected_version)
        ):
            raise ValueError("Link an existing assessment only with the last part of its PDF")
        return self


class CertificateAddendum(Model):
    file: CertificateFile
    uploaded_by: str
    uploaded_by_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    uploaded_at: str


class SkillsFileQuery(LeanBody):
    employee_id: LeanId
    version: Revision
    skill_id: LeanId | None = None
    offset: ChunkOffset = 0

    @model_validator(mode="after")
    def single_photo(self):
        if not self.skill_id and self.offset:
            raise ValueError("Use a single request for an employee photo")
        return self


class SkillsFile(LeanResponse):
    employee_id: LeanId
    version: Revision
    skill_id: LeanId | None
    photo: LeanPhoto | None = None
    file: CertificateFile | None = None
    offset: ChunkOffset = 0
    data_base64: ChunkData | None = None

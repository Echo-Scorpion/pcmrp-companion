"""Shared closed wire values and original-byte envelopes, without service authority."""

import base64
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, model_validator

from book_builder.bridge_assertions import Rejected, valid_sid
from book_builder.contract_json import read_object

from .policy_values import Model
from .report_artifacts import REPORT_CHUNK_BYTES
from .report_results import ResultIdentity
from .report_work import MAX_PDF_BYTES


def _bigint(value):
    if int(value) > 0x7FFFFFFFFFFFFFFF:
        raise ValueError("Version exceeds supported range")
    return value


Revision = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}$"), AfterValidator(_bigint)]
Cursor = Annotated[str, Field(pattern=r"^(0|[1-9][0-9]{0,18})$"), AfterValidator(_bigint)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def _instance(value):
    if str(UUID(value)) != value:
        raise ValueError("Noncanonical instance identity")
    return value


def _sid(value):
    if not valid_sid(value):
        raise ValueError("Invalid identity")
    return value


class ServiceContext(Model):
    instance_id: Annotated[str, AfterValidator(_instance), Field(json_schema_extra={"format": "uuid"})]
    actor_sid: Annotated[str, AfterValidator(_sid)]


class OriginalContentResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    job_id: ResultIdentity
    artifact_id: ResultIdentity
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_PDF_BYTES)]
    offset: Annotated[int, Field(ge=0, lt=MAX_PDF_BYTES, multiple_of=REPORT_CHUNK_BYTES)]
    next_offset: Annotated[int, Field(ge=1, lt=MAX_PDF_BYTES, multiple_of=REPORT_CHUNK_BYTES)] | None
    data_base64: Annotated[str, Field(min_length=4, max_length=((REPORT_CHUNK_BYTES + 2) // 3) * 4)]

    @model_validator(mode="after")
    def matching_chunk(self):
        data = base64.b64decode(self.data_base64, validate=True)
        expected = min(REPORT_CHUNK_BYTES, self.byte_length - self.offset)
        following = self.offset + expected if self.offset + expected < self.byte_length else None
        if expected <= 0 or len(data) != expected or self.next_offset != following:
            raise ValueError("Report original chunk differs")
        return self


class DocumentNotFound(LookupError):
    """No document belonging to the currently authorized person."""


class ContextChanged(ValueError):
    """A retained command belongs to another enrolled instance or Windows user."""


def parse_body(body, model):
    try:
        read_object(body)
        return model.model_validate_json(body)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise Rejected("request_json") from error

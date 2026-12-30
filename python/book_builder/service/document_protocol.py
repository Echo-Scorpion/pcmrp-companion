"""Private typed work shared by the document coordinator and its fixed child."""

import base64
import json
from dataclasses import asdict
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, model_validator

from book_builder.pilot.enrollment_files import ordinary
from pcmrp.source_generation import PreparedSourceGeneration

from .book_plan import MAX_PACKED_BOOK
from .library_resources import LibraryResource, PreparedLibraryGeneration
from .library_selection import ResourceIdentity
from .policy_values import Model, PolicyValues
from .report_results import preparation_result
from .report_work import (
    CAPTURED_ORIGIN_COMMANDS,
    GENERATE_COMMANDS,
    CalculateIndividualBom,
    GenerateBook,
    GenerateIndividual,
    Operation,
    PrepareBook,
    PrepareIndividual,
    ReportAttempt,
    ReportCommand,
    operation,
)

MAX_CONFIGURATION = 20 * 1024 * 1024
MAX_PREPARATION = 8 * 1024 * 1024
MAX_COMPLETION = 17 * 1024 * 1024


def _nonzero(value):
    if not UUID(hex=value).int:
        raise ValueError("A nonzero document identity is required")
    return value


Identity = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$"), AfterValidator(_nonzero)]
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class SourceDescriptor(Model):
    directory: Annotated[str, Field(min_length=1, max_length=4096)]
    generation_id: Digest
    snapshot_sha256: Digest
    receipt_sha256: Digest
    captured_at: Annotated[str, Field(min_length=1, max_length=64)]

    def descriptor(self):
        directory = Path(self.directory)
        ordinary(directory)
        return PreparedSourceGeneration(**(self.model_dump() | {"directory": directory}))


class LibraryResourceDescriptor(Model):
    resource_id: ResourceIdentity
    drive_id: Annotated[str, Field(min_length=1, max_length=512)]
    folder_id: Annotated[str, Field(min_length=1, max_length=512)]


class LibraryDescriptor(Model):
    directory: Annotated[str, Field(min_length=1, max_length=4096)]
    generation_id: Digest
    resource: LibraryResourceDescriptor

    def descriptor(self):
        directory = Path(self.directory)
        ordinary(directory)
        return PreparedLibraryGeneration(directory, self.generation_id, LibraryResource(**self.resource.model_dump()))


class IndividualPreparationInputs(Model):
    kind: Literal["prepare"]
    library: LibraryDescriptor | None


class IndividualBomInputs(Model):
    kind: Literal["bom"]


class IndividualOrigin(Model):
    directory: Annotated[str, Field(min_length=1, max_length=4096)]
    instance_id: Identity
    job_id: Identity
    attempt_id: Identity


class IndividualGenerationInputs(Model):
    kind: Literal["generate"]
    origin: IndividualOrigin


class BookChecklistInputs(Model):
    templates: Annotated[str, Field(min_length=1, max_length=4096)]
    template_manifest: Annotated[str, Field(min_length=1, max_length=4096)]
    admission: Annotated[str, Field(min_length=1, max_length=4096)]
    admission_sha256: Digest
    workspace: Annotated[str, Field(min_length=1, max_length=4096)]


class BookPreparationInputs(IndividualPreparationInputs):
    plan: Annotated[str, Field(min_length=1, max_length=MAX_PACKED_BOOK)] | None = Field(
        default=None, exclude_if=lambda v: v is None
    )
    checklist: BookChecklistInputs | None = None


class BookGenerationInputs(IndividualGenerationInputs):
    checklist: BookChecklistInputs | None = None


class DocumentWork(Model):
    schema_name: Literal["companion-report-request-2", "companion-individual-request-1", "companion-book-request-1"] = (
        Field(alias="schema")
    )
    instance_id: Identity
    job_id: Identity
    attempt_id: Identity
    boot_id: Identity
    deadline_seconds: Literal[120]
    deadline_utc: Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$")]
    operation: Operation
    generation: SourceDescriptor | None
    policy: PolicyValues | None
    policy_revision: Annotated[int, Field(ge=1, le=0x7FFFFFFFFFFFFFFF)]
    selection: ReportCommand
    retained_preparation_base64: str | None
    individual: (
        Annotated[
            IndividualPreparationInputs | IndividualGenerationInputs | IndividualBomInputs, Field(discriminator="kind")
        ]
        | None
    ) = None

    book: Annotated[BookPreparationInputs | BookGenerationInputs, Field(discriminator="kind")] | None = None

    @model_validator(mode="after")
    def retained_basis(self):
        if (
            not self.selection.command_id.int
            or self.policy_revision != self.selection.policy_revision
            or self.operation != operation(self.selection)
        ):
            raise ValueError("Document work differs from its retained selection")
        has_book = "book" in self.model_fields_set
        has_individual = "individual" in self.model_fields_set
        if isinstance(self.selection, (PrepareBook, GenerateBook)):
            if self.schema_name != "companion-book-request-1" or self.book is None or has_individual:
                raise ValueError("Book work requires its closed native profile")
        elif has_book:
            raise ValueError("Unexpected Book native inputs")
        if isinstance(self.selection, (PrepareIndividual, GenerateIndividual, CalculateIndividualBom)):
            if self.schema_name != "companion-individual-request-1" or self.individual is None:
                raise ValueError("Individual work requires its closed native profile")
        inputs = self.book if has_book else self.individual
        if isinstance(self.selection, (PrepareIndividual, PrepareBook)):
            if not isinstance(inputs, IndividualPreparationInputs):
                raise ValueError("Individual preparation requires library inputs")
            selected = self.selection.library
            library = inputs.library
            if (selected is None and library is not None) or (
                selected is not None
                and (
                    library is None
                    or selected.resource_id != library.resource.resource_id
                    or selected.generation_id != library.generation_id
                )
            ):
                raise ValueError("Individual library basis differs")
        elif isinstance(self.selection, CAPTURED_ORIGIN_COMMANDS):
            if not isinstance(inputs, IndividualGenerationInputs):
                raise ValueError("Individual generation requires its owned origin")
            origin = inputs.origin
            root = Path(origin.directory)
            if (
                origin.instance_id != self.instance_id
                or origin.job_id != self.selection.preparation_id.hex
                or origin.attempt_id == self.attempt_id
                or not root.is_absolute()
                or ".." in root.parts
                or root.name != origin.attempt_id
                or root.parent.name != origin.instance_id
            ):
                raise ValueError("Individual origin differs from its retained preparation")
        elif isinstance(self.selection, CalculateIndividualBom):
            if not isinstance(self.individual, IndividualBomInputs):
                raise ValueError("Individual BOM work requires its closed unit calculation inputs")
        elif self.schema_name != "companion-report-request-2" or "individual" in self.model_fields_set:
            raise ValueError("Report work requires its unchanged native profile")
        if isinstance(self.selection, GENERATE_COMMANDS):
            if not self.selection.preparation_id.int:
                raise ValueError("A nonzero retained preparation identity is required")
            if (
                self.generation is not None
                or self.policy is not None
                or not isinstance(self.retained_preparation_base64, str)
            ):
                raise ValueError("Generation requires only its retained preparation")
            if len(self.retained_preparation_base64) > MAX_CONFIGURATION:
                raise ValueError("Retained preparation exceeds its bound")
            original = base64.b64decode(self.retained_preparation_base64, validate=True)
            if sha256(original).hexdigest() != self.selection.preparation_result_sha256:
                raise ValueError("Retained preparation bytes differ")
            if isinstance(self.selection, GenerateIndividual):
                from .individual_results import individual_preparation_result

                individual_preparation_result(original, self.selection.preparation_id)
            elif isinstance(self.selection, GenerateBook):
                from .book_results import book_preparation_result

                book_preparation_result(original, self.selection.preparation_id)
            else:
                preparation_result(original, self.selection.preparation_id)
        elif (
            self.generation is None
            or (self.policy is None and not (isinstance(inputs, BookPreparationInputs) and inputs.plan is not None))
            or self.retained_preparation_base64 is not None
            or self.generation.generation_id != self.selection.generation_id
        ):
            raise ValueError("Calculation requires the admitted source and policy")
        self.attempt()  # Reject impossible calendar dates before launch.
        return self

    def attempt(self):
        return ReportAttempt(
            UUID(hex=self.instance_id),
            UUID(hex=self.job_id),
            UUID(hex=self.attempt_id),
            UUID(hex=self.boot_id),
            datetime.strptime(self.deadline_utc, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=UTC),
            self.selection,
        )

    def identity(self, digest):
        return {
            "instance_id": self.instance_id,
            "job_id": self.job_id,
            "operation": self.operation,
            "attempt_id": self.attempt_id,
            "boot_id": self.boot_id,
            "configuration_sha256": digest,
        }


def encode_work(
    attempt,
    generation,
    policy,
    *,
    policy_revision,
    retained_preparation=None,
    library=None,
    origin=None,
    checklist=None,
    book_plan=None,
):
    if (
        not isinstance(attempt, ReportAttempt)
        or not isinstance(attempt.deadline, datetime)
        or attempt.deadline.tzinfo is None
        or attempt.deadline.utcoffset() is None
    ):
        raise ValueError("Explicit retained work and an aware deadline are required")
    value = {
        "schema": "companion-report-request-2",
        "instance_id": attempt.instance_id.hex,
        "job_id": attempt.job_id.hex,
        "operation": attempt.operation,
        "attempt_id": attempt.attempt_id.hex,
        "boot_id": attempt.boot_id.hex,
        "deadline_seconds": 120,
        "deadline_utc": attempt.deadline.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
        "generation": (asdict(generation) | {"directory": str(generation.directory)})
        if generation is not None
        else None,
        # The warm reader already applied the exact revision to the complete
        # Book. The dedicated fallback still receives every retained setting.
        "policy": policy.model_dump(mode="json") if policy is not None and book_plan is None else None,
        "policy_revision": policy_revision,
        "selection": attempt.command.model_dump(mode="json"),
        "retained_preparation_base64": base64.b64encode(retained_preparation).decode("ascii")
        if retained_preparation is not None
        else None,
    }
    if isinstance(attempt.command, CalculateIndividualBom):
        if library is not None:
            raise ValueError("BOM calculation cannot select drawing resources")
        value["schema"] = "companion-individual-request-1"
        value["individual"] = {"kind": "bom"}
    elif isinstance(attempt.command, (PrepareIndividual, PrepareBook)):
        kind = attempt.command.document_kind
        value["schema"] = f"companion-{kind}-request-1"
        if library is not None and not isinstance(library, PreparedLibraryGeneration):
            raise ValueError("An admitted retained library is required")
        value[kind] = {
            "kind": "prepare",
            "library": (asdict(library) | {"directory": str(library.directory)}) if library is not None else None,
        }
    elif isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
        if library is not None or not isinstance(origin, IndividualOrigin):
            raise ValueError("Individual generation requires only its owned origin")
        kind = attempt.command.document_kind
        value["schema"] = f"companion-{kind}-request-1"
        value[kind] = {"kind": "generate", "origin": origin.model_dump()}
    elif library is not None:
        raise ValueError("Report work cannot select Individual resources")
    if origin is not None and not isinstance(attempt.command, CAPTURED_ORIGIN_COMMANDS):
        raise ValueError("Only Individual generation can select an origin")
    if book_plan is not None:
        if not isinstance(attempt.command, PrepareBook):
            raise ValueError("Only Book preparation accepts a calculated plan")
        value["book"]["plan"] = book_plan
    if checklist is not None:
        if not isinstance(checklist, BookChecklistInputs) or "book" not in value:
            raise ValueError("Only Book work can use the checklist enrollment")
        value["book"]["checklist"] = checklist.model_dump()
    work = DocumentWork.model_validate_json(json.dumps(value, allow_nan=False))
    payload = work.model_dump_json(by_alias=True, exclude={"individual", "book"} - value.keys()).encode()
    if len(payload) > MAX_CONFIGURATION:
        raise ValueError("Document configuration exceeds its bound")
    return payload

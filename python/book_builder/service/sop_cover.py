"""Supplemental text saved with a procedure revision, separate from print overrides."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .lean_values import LeanLabel, LeanText
from .policy_values import Model


class SopCoverQuote(Model):
    step: Annotated[int, Field(ge=1, le=40)]
    field: Literal["title", "expected", "warning", "detail"]
    label: LeanLabel | None = None

    def excerpt(self, steps):
        if self.step > len(steps):
            return None
        step = steps[self.step - 1]
        if self.field == "detail":
            return next((field.text for field in step.fields if field.label == self.label), None)
        if self.label:
            return None
        return {"title": step.title, "expected": step.expected, "warning": step.warning}[self.field]


class SopCoverSection(Model):
    position: Annotated[int, Field(ge=1, le=7)]
    heading: LeanLabel
    text: LeanText
    quote: SopCoverQuote | None = None


class SopCoverNotes(Model):
    language: Annotated[str, Field(pattern=r"^[a-z]{2,3}(-[A-Z]{2})?$")]
    sections: Annotated[tuple[SopCoverSection, ...], Field(min_length=1, max_length=7)]

    @model_validator(mode="after")
    def distinct_sections(self):
        if len({s.position for s in self.sections}) != len(self.sections):
            raise ValueError("Choose each cover section once")
        if len({s.heading.casefold() for s in self.sections}) != len(self.sections):
            raise ValueError("Use a different heading for each cover section")
        return self

    def check_source(self, language, steps):
        if self.language != language:
            raise ValueError("Write the cover in the source language")
        for section in self.sections:
            if section.quote and section.quote.excerpt(steps) != section.text:
                raise ValueError("Review the changed step on the cover")

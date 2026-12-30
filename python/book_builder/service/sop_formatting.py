"""Formatting selections are evidence of placement only. Always render the saved wording."""

from typing import Annotated, Literal

from pydantic import Field

from .policy_values import Model


class SopTextMark(Model):
    start: Annotated[int, Field(ge=0, lt=1200)]
    text: Annotated[str, Field(min_length=1, max_length=1200)]
    style: Literal["bold", "italic", "both"]


# Empty marks must not change old JSON or a retried command's receipt.
SopMarks = Annotated[tuple[SopTextMark, ...], Field(max_length=40, exclude_if=lambda value: not value)]


def marked_text(text: str) -> str:
    # A browser textarea uses LF even when a workbook supplied CRLF.
    return text.replace("\r\n", "\n").replace("\r", "\n")


def check_marks(text: str, marks: SopMarks) -> None:
    """Count Unicode code points from the trimmed, LF-normalized paragraph."""
    value = marked_text(text)
    end = 0
    for mark in marks:
        if mark.start < end or not mark.text.strip() or not value.startswith(mark.text, mark.start):
            raise ValueError("Select the exact text to format without overlapping other selections")
        end = mark.start + len(mark.text)

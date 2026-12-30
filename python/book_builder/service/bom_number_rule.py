"""Host-supplied, approved rule only. Companion has no default naming pattern or reservation period."""

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Literal

from pydantic import TypeAdapter

from .policy_values import Identity

NumberRole = Literal["component", "parent", "variant"]


@dataclass(frozen=True, slots=True)
class NumberScope:
    role: NumberRole
    parent: str | None
    line_id: str | None


@dataclass(frozen=True, slots=True)
class ApprovedNumberRule:
    """The versioned reference must change whenever its policy or candidate source changes."""

    reference: str
    roles: tuple[NumberRole, ...]
    reservation_seconds: int
    candidates: Callable[[NumberScope], Iterable[str]]

    def __post_init__(self):
        TypeAdapter(Identity).validate_python(self.reference, strict=True)
        if type(self.reservation_seconds) is not int or not 0 < self.reservation_seconds <= 2_147_483_647:
            raise ValueError("Reservation period must be a positive integer number of seconds")

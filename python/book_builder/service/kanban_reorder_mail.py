"""Explicit owner injection only. No personal account, default sender or network client."""

from collections.abc import Callable
from dataclasses import dataclass, field
from uuid import UUID

from .account_profile_mail import address


@dataclass(frozen=True, slots=True)
class SupplierLetter:
    operation_id: UUID
    to: str = field(repr=False)
    cc: tuple[str, ...] = field(repr=False)
    bcc: tuple[str, ...] = field(repr=False)
    subject: str = field(repr=False)
    message: str = field(repr=False)
    to_more: tuple[str, ...] = field(default=(), repr=False)


@dataclass(frozen=True, slots=True)
class SupplierReceipt:
    operation_id: UUID
    accepted: bool


def _address(value):
    try:
        return isinstance(value, str) and "*" not in value and address(value) == value
    except ValueError:
        return False


class HandoffBlocked(Exception):
    """The relay received no message data."""


def _current():
    return True


@dataclass(frozen=True, slots=True)
class SupplierRelay:
    """A bounded, single-attempt handoff to this enrollment's approved queue.

    The host owns queue provisioning, the sender identity, and transport. It must
    deduplicate by operation_id, keep BCC out of headers, treat subject and body
    as plain text and acknowledge this exact ID only after durable acceptance.
    Recheck live access before disclosure. No automatic retries.
    """

    instance_id: UUID
    recipients: frozenset[str] = field(repr=False)
    enqueue: Callable[[SupplierLetter, Callable[[], bool]], SupplierReceipt] = field(repr=False)
    current: Callable[[], bool] = field(default=_current, repr=False)
    binding: str = field(default="", repr=False)

    def __post_init__(self):
        if (
            not isinstance(self.instance_id, UUID)
            or not self.instance_id.int
            or not isinstance(self.recipients, frozenset)
            or not self.recipients
            or not all(_address(address) for address in self.recipients)
            or not callable(self.enqueue)
            or not callable(self.current)
        ):
            raise ValueError("Invalid supplier relay configuration")

    def permits(self, to, cc, bcc, to_more=()):
        return bool(to) and self.recipients.issuperset((to, *to_more, *cc, *bcc)) and self.current()


def handoff(relay: SupplierRelay, letter: SupplierLetter, live):
    if not relay.permits(letter.to, letter.cc, letter.bcc, letter.to_more) or not live():
        return "blocked"
    try:
        receipt = relay.enqueue(letter, live)
        if (
            isinstance(receipt, SupplierReceipt)
            and receipt.operation_id == letter.operation_id
            and type(receipt.accepted) is bool
        ):
            return "accepted" if receipt.accepted else "refused"
    except HandoffBlocked:
        return "blocked"
    except Exception:  # An adapter can throw after acceptance. Never log provider text or retry.
        pass
    return "uncertain"

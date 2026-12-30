"""Optional, instance-bound transaction participant. No delivery credentials or transport."""

import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

if TYPE_CHECKING:
    from .private_mail_transport import MailRoute

_LOCAL = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_{}|~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_{}|~-]+)*")
_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


def address(value: str) -> str:
    """A single ASCII mailbox. Preserve local spelling and normalize only the domain."""
    local, _, domain = value.partition("@")
    labels = domain.split(".")
    if (
        len(value) > 254
        or len(local) > 64
        or not _LOCAL.fullmatch(local)
        or len(labels) < 2
        or not all(_LABEL.fullmatch(label) for label in labels)
        or not labels[-1].isalpha()
    ):
        raise ValueError("Enter one work email address")
    return local + "@" + domain.lower()


class OutboxUnavailable(Exception):
    """Discard the transaction. Never include provider diagnostics in a reply or log."""


@dataclass(frozen=True, repr=False)
class ProfileNotice:
    delivery_id: UUID
    recipient: str
    expires_at: datetime
    recipient_sid: str
    purpose: str
    challenge_id: UUID | None
    code: str | None

    @property
    def subject(self):
        return "Your Companion invitation" if self.purpose == "invite" else _PURPOSES[self.purpose]

    @property
    def message(self):
        if self.purpose == "invite":
            return (
                "Your administrator invited you to PCMRP Companion. This invitation does not grant access. "
                "Complete the normal setup with your administrator, sign in on your workplace computer, "
                "then open Settings and your profile to verify this email address. The invitation lasts 48 hours."
            )
        return (
            f"{self.subject}. Enter this code in your Companion profile within 15 minutes.\n{self.code}\n"
            "Never share this code. If you did not request this change, contact your administrator."
        )


_PURPOSES = {
    "verify": "Verify this Companion contact address",
    "replace": "Approve replacing your current Companion contact address",
    "remove": "Confirm removal of your Companion account",
}


@dataclass(frozen=True, repr=False)
class ProfileOutbox:
    """Stage on this connection only. Return the same id. Never send, commit or log here."""

    instance_id: UUID
    stage_private: Callable[[object, ProfileNotice], UUID]
    ready: Callable[[], bool] | None = None
    entry_route: "MailRoute | None" = None

    def queue(self, connection, recipient, purpose, expires_at, code=None, *, sid, challenge_id=None):
        if purpose == "invite":
            if code is not None or challenge_id is not None:
                raise OutboxUnavailable
        elif (
            purpose not in _PURPOSES
            or not isinstance(challenge_id, UUID)
            or not re.fullmatch("[0-9a-f]{32}", code or "")
        ):
            raise OutboxUnavailable
        notice = ProfileNotice(uuid4(), address(recipient), expires_at, sid, purpose, challenge_id, code)
        try:
            if self.stage_private(connection, notice) == notice.delivery_id:
                return
        except Exception:
            # A provider exception may itself contain the message. Drop it here.
            pass
        raise OutboxUnavailable


def bound(store):
    outbox = getattr(store, "profile_outbox", None)
    if (
        isinstance(outbox, ProfileOutbox)
        and outbox.instance_id == store.database.instance_id
        and callable(outbox.stage_private)
        and (outbox.ready is None or outbox.ready() is True)
    ):
        return outbox
    return None

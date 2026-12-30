"""One enrolled company relay over implicit TLS. No credentials, recipient discovery or fallback."""

import json
import re
import smtplib
import ssl
from dataclasses import dataclass, field, replace
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import formatdate
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .account_profile_mail import address


def _domain(value):
    return (
        isinstance(value, str)
        and value == value.lower()
        and len(value) <= 252
        and address("a@" + value) == "a@" + value
    )


@dataclass(frozen=True, repr=False)
class MailRoute:
    instance_id: UUID
    host: str
    sender: str
    domains: tuple[str, ...]
    server_certificate_sha256: str
    enrollment: Path | None = field(default=None, compare=False)

    def __post_init__(self):
        if (
            not isinstance(self.instance_id, UUID)
            or not self.instance_id.int
            or not _domain(self.host)
            or not isinstance(self.domains, tuple)
            or not 1 <= len(self.domains) <= 32
            or not all(_domain(domain) for domain in self.domains)
            or len(self.domains) != len(set(self.domains))
            or not self.accepts(self.sender)
            or not isinstance(self.server_certificate_sha256, str)
            or not re.fullmatch("[0-9a-f]{64}", self.server_certificate_sha256)
        ):
            raise ValueError("Invalid private delivery enrollment")

    def accepts(self, recipient):
        try:
            return (
                isinstance(recipient, str)
                and address(recipient) == recipient
                and recipient.split("@")[1] in self.domains
            )
        except ValueError:
            return False

    def current(self):
        if self.enrollment is None:
            return True
        try:
            return read_private_mail(self.enrollment, self.instance_id) == self
        except (OSError, ValueError, RecursionError):
            return False

    @property
    def binding(self):
        return sha256(
            "\n".join(
                (str(self.instance_id), self.host, self.sender, *self.domains, self.server_certificate_sha256)
            ).encode()
        ).digest()


def parse(raw, instance_id):
    settings = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object)
    if (
        not isinstance(settings, dict)
        or set(settings) != {"schema", "instance_id", "host", "sender", "domains", "server_certificate_sha256"}
        or settings["schema"] != "companion-private-mail-1"
        or settings["instance_id"] != str(instance_id)
        or not isinstance(settings["domains"], list)
    ):
        raise ValueError("Private delivery enrollment differs from service")
    return MailRoute(
        instance_id,
        settings["host"],
        settings["sender"],
        tuple(settings["domains"]),
        settings["server_certificate_sha256"],
    )


def read_private_mail(enrollment, instance_id):
    path = enrollment / "private-mail.json"
    try:
        path.lstat()
    except FileNotFoundError:
        return None
    return replace(parse(read_bytes(path, 8192), instance_id), enrollment=enrollment)


@dataclass(frozen=True, repr=False)
class Letter:
    delivery_id: UUID
    recipient: str
    subject: str
    message: str


def _wire(route, letter):
    message = EmailMessage(policy=SMTP)
    message["From"] = route.sender
    message["To"] = letter.recipient
    message["Date"] = formatdate(usegmt=True)
    message["Message-ID"] = f"<{letter.delivery_id.hex}@{route.sender.split('@')[1]}>"
    message["Subject"] = letter.subject
    message["Auto-Submitted"] = "auto-generated"
    message.set_content(letter.message, charset="us-ascii")
    return message.as_bytes()


def _negative(status):
    return "retry" if 400 <= status < 500 else "rejected"


def handoff(route, letter, live):
    """Return the relay handoff state only. Never include message content or remote diagnostics."""
    if not route.current():
        return "discarded"
    if not route.accepts(letter.recipient):
        return "rejected"
    client = None
    submitted = False
    try:
        payload = _wire(route, letter)
        # Do not consult proxy or SSLKEYLOGFILE environment settings.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_default_certs()
        client = smtplib.SMTP_SSL(
            route.host, 465, local_hostname=route.sender.split("@")[1], timeout=5, context=context
        )
        if sha256(client.sock.getpeercert(binary_form=True)).hexdigest() != route.server_certificate_sha256:
            return "rejected"
        if not live():
            return "discarded"
        for operation in (client.ehlo, lambda: client.mail(route.sender), lambda: client.rcpt(letter.recipient)):
            status, _ = operation()
            if status != 250:
                return _negative(status)
        if not live():
            return "discarded"
        submitted = True
        status, _ = client.data(payload)
        return "accepted" if status == 250 else _negative(status)
    except ssl.SSLCertVerificationError:
        return "rejected"
    except smtplib.SMTPResponseException as error:
        return _negative(error.smtp_code)
    except (OSError, ValueError):
        # A disconnect during or after DATA may follow a committed delivery.
        return "uncertain" if submitted else "retry"
    finally:
        if client is not None:
            try:
                client.close()
            except OSError:
                pass

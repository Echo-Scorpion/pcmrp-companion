"""Owner-enrolled supplier mail. Independent of employee and account notifications."""

import json
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import formatdate
from hashlib import sha256
from pathlib import Path
from time import monotonic

from book_builder.pilot.enrollment_files import read_bytes, unique_object

from .account_profile_mail import address
from .kanban_reorder_mail import HandoffBlocked, SupplierReceipt, SupplierRelay
from .private_mail_transport import MailRoute


def _read(enrollment, instance_id):
    path = enrollment / "kanban-supplier-mail.json"
    try:
        path.lstat()
    except FileNotFoundError:
        return None
    settings = json.loads(read_bytes(path, 65536).decode("utf-8-sig"), object_pairs_hook=unique_object)
    if (
        not isinstance(settings, dict)
        or set(settings) != {"schema", "instance_id", "host", "sender", "recipients", "server_certificate_sha256"}
        or settings["schema"] != "companion-kanban-supplier-mail-1"
        or settings["instance_id"] != str(instance_id)
        or not isinstance(settings["sender"], str)
        or not isinstance(settings["recipients"], list)
        or not 1 <= len(settings["recipients"]) <= 512
        or not all(isinstance(value, str) for value in settings["recipients"])
        or len({value.casefold() for value in settings["recipients"]}) != len(settings["recipients"])
    ):
        raise ValueError("Supplier mail enrollment differs from service")
    sender = settings["sender"]
    # Reuse strict host, certificate and sender checks. Employee mail settings
    # never confer permission to disclose a reorder to an external recipient.
    route = MailRoute(
        instance_id, settings["host"], sender, (address(sender).split("@")[1],), settings["server_certificate_sha256"]
    )
    return _Route(enrollment, route, frozenset(settings["recipients"]))


def read_supplier_mail(enrollment, instance_id):
    route = _read(enrollment, instance_id)
    if not route:
        return None
    return SupplierRelay(instance_id, route.recipients, route.submit, route.current, route.server.binding.hex())


def _wire(route, letter):
    message = EmailMessage(policy=SMTP)
    message["From"] = route.sender
    message["To"] = ", ".join((letter.to, *letter.to_more))
    if letter.cc:
        message["Cc"] = ", ".join(letter.cc)
    message["Date"] = formatdate(usegmt=True)
    message["Message-ID"] = f"<{letter.operation_id.hex}@{route.sender.split('@')[1]}>"
    message["Subject"] = letter.subject
    message.set_content(letter.message, charset="utf-8", cte="quoted-printable")
    return message.as_bytes()


@dataclass(frozen=True, repr=False)
class _Route:
    enrollment: Path
    server: MailRoute
    recipients: frozenset[str]

    def current(self):
        try:
            return _read(self.enrollment, self.server.instance_id) == self
        except (OSError, ValueError, RecursionError):
            return False

    def submit(self, letter, live):
        # One envelope, all recipients or no DATA. Blind copies stay out of the headers.
        recipients = (letter.to, *letter.to_more, *letter.cc, *letter.bcc)
        if not self.recipients.issuperset(recipients) or not self.current():
            raise HandoffBlocked
        route = self.server
        payload = _wire(route, letter)
        client = None
        submitted = False
        deadline = monotonic() + 20
        try:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_default_certs()
            client = smtplib.SMTP_SSL(
                route.host, 465, local_hostname=route.sender.split("@")[1], timeout=5, context=context
            )
            if sha256(client.sock.getpeercert(binary_form=True)).hexdigest() != route.server_certificate_sha256:
                raise HandoffBlocked
            if not live() or not self.current() or monotonic() >= deadline:
                raise HandoffBlocked
            if client.ehlo()[0] != 250 or client.mail(route.sender)[0] != 250:
                return SupplierReceipt(letter.operation_id, False)
            for recipient in recipients:
                if monotonic() >= deadline:
                    raise HandoffBlocked
                if client.rcpt(recipient)[0] != 250:
                    return SupplierReceipt(letter.operation_id, False)
            if not live() or not self.current() or monotonic() >= deadline:
                raise HandoffBlocked
            submitted = True
            code, _ = client.data(payload)
            if code == 250:
                return SupplierReceipt(letter.operation_id, True)
            if 400 <= code < 600:
                return SupplierReceipt(letter.operation_id, False)
            raise OSError("Unexpected acceptance status")
        except smtplib.SMTPResponseException as exc:
            if 400 <= exc.smtp_code < 600:
                return SupplierReceipt(letter.operation_id, False)
            raise
        except (OSError, ValueError) as exc:
            if submitted:
                raise
            raise HandoffBlocked from exc
        finally:
            if client is not None:
                try:
                    client.close()
                except OSError:
                    pass

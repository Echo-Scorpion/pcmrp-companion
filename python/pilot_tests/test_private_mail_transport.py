"""Exercise the real SMTP framing against a memory-only scripted TLS endpoint."""

import json
import smtplib
import ssl
import sys
import unittest
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import MagicMock, patch
from uuid import uuid4

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from book_builder.service import private_mail_transport as transport


class ScriptedEndpoint:
    def __init__(self, transcript, peer=b"synthetic"):
        self.replies = BytesIO(transcript)
        self.peer = peer
        self.sent = bytearray()
        self.closed = False

    def makefile(self, _):
        return self.replies

    def getpeercert(self, binary_form):
        assert binary_form
        return self.peer

    def sendall(self, data):
        self.sent.extend(data)

    def close(self):
        self.closed = True


class TransportTests(unittest.TestCase):
    def setUp(self):
        self.instance = uuid4()
        self.settings = {
            "schema": "companion-private-mail-1",
            "instance_id": str(self.instance),
            "host": "relay.example.invalid",
            "sender": "service@example.invalid",
            "domains": ["example.invalid"],
            "server_certificate_sha256": sha256(b"synthetic").hexdigest(),
        }
        self.route = self.parse(self.settings)
        self.letter = transport.Letter(uuid4(), "one@example.invalid", "Private test", "Synthetic message.")
        self.hello = b"220 Ready\r\n250 Hello\r\n250 Sender\r\n"
        self.data = self.hello + b"250 Recipient\r\n354 Continue\r\n"

    def parse(self, settings):
        return transport.parse(json.dumps(settings).encode(), self.instance)

    def run_script(self, replies, *, peer=b"synthetic", live=lambda: True):
        endpoint = ScriptedEndpoint(replies, peer)
        with (
            patch.object(smtplib.SMTP_SSL, "_get_socket", return_value=endpoint) as connect,
            patch.object(ssl.SSLContext, "load_default_certs"),
            patch("socket.create_connection", side_effect=AssertionError("No network")),
        ):
            result = transport.handoff(self.route, self.letter, live)
            connect.assert_called_once_with(self.settings["host"], 465, 5)
            self.assertTrue(endpoint.closed)
            return result, bytes(endpoint.sent)

    def test_no_enrollment_override_or_alternate_destinations(self):
        for edit in [
            {"instance_id": str(uuid4())},
            {"sender": "other@unapproved.invalid"},
            {"domains": ["*.invalid"]},
            {"domains": []},
            {"host": "https://example.invalid"},
            {"port": 25},
            {"username": "different"},
            {"server_certificate_sha256": ""},
            {"host": "127.0.0.1"},
        ]:
            with self.assertRaises(ValueError):
                self.parse(self.settings | edit)
        self.assertFalse(self.route.accepts("one@sub.example.invalid"))
        self.assertFalse(self.route.accepts("one@example.invalid\r\nBcc:two@example.invalid"))
        self.assertTrue(self.route.accepts("one@example.invalid"))
        self.assertNotIn(self.settings["sender"], repr(self.route))
        self.assertNotIn("one@example", repr(self.letter))

    def test_one_recipient_verified_transport_and_stable_message_id(self):
        result, sent = self.run_script(self.data + b"250 Accepted\r\n")
        self.assertEqual(result, "accepted")
        self.assertEqual(sent.lower().count(b"rcpt to:"), 1)
        self.assertIn(b"rcpt to:<one@example.invalid>", sent.lower())
        self.assertIn(self.letter.delivery_id.hex.encode(), sent)
        self.assertIn(b"Synthetic message.", sent)
        self.assertNotIn(b"AUTH", sent)
        self.assertNotIn(b"STARTTLS", sent)
        self.assertNotIn(b"Bcc:", sent)

    def test_withdrawn_or_changed_enrollment_stops_an_existing_worker(self):
        root = MagicMock()
        with patch.object(transport, "read_bytes", return_value=json.dumps(self.settings).encode()) as read:
            route = transport.read_private_mail(root, self.instance)
            self.assertTrue(route.current())
            read.return_value = json.dumps(self.settings | {"host": "changed.example.invalid"}).encode()
            self.assertFalse(route.current())
            read.side_effect = FileNotFoundError()
            self.assertFalse(route.current())
            with patch.object(smtplib.SMTP_SSL, "_get_socket") as attempted:
                self.assertEqual(transport.handoff(route, self.letter, lambda: True), "discarded")
                attempted.assert_not_called()

    def test_never_transmit_to_changed_peer_or_after_access_loss(self):
        result, sent = self.run_script(self.data, peer=b"wrong")
        self.assertEqual((result, sent), ("rejected", b""))
        result, sent = self.run_script(self.data, live=lambda: False)
        self.assertEqual(result, "discarded")
        self.assertNotIn(b"Synthetic message.", sent)

    def test_declines_forwarding_retries_safe_failures_and_quarantines_unknown_acceptance(self):
        for reply, result in [(b"251 Forwarded", "rejected"), (b"450 Busy", "retry"), (b"550 No", "rejected")]:
            outcome, sent = self.run_script(self.hello + reply + b"\r\n")
            self.assertEqual(outcome, result)
            self.assertNotIn(b"Synthetic message.", sent)
        outcome, sent = self.run_script(self.data)
        self.assertEqual(outcome, "uncertain")
        self.assertIn(b"Synthetic message.", sent)


if __name__ == "__main__":
    unittest.main()

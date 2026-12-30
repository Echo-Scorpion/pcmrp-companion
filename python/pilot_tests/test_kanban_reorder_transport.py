"""Run the SMTP framing against a memory-only TLS endpoint. No sockets or real providers."""

import json
import smtplib
import ssl
from email import policy
from email.parser import BytesParser
from hashlib import sha256
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from book_builder.service import kanban_reorder_transport as transport
from book_builder.service.host_worker import configuration
from book_builder.service.kanban_reorder_mail import handoff
from pilot_tests.test_kanban_reorder_mail import ALLOWED, message
from pilot_tests.test_private_mail_transport import ScriptedEndpoint
from pilot_tests.test_service_host_worker import enrolled  # noqa: F401

_INSTANCE = uuid4()
_SETTINGS = {
    "schema": "companion-kanban-supplier-mail-1",
    "instance_id": str(_INSTANCE),
    "host": "relay.example.invalid",
    "sender": "orders@example.invalid",
    "recipients": sorted(ALLOWED),
    "server_certificate_sha256": sha256(b"synthetic").hexdigest(),
}
_HELLO = b"220 Ready\r\n250 Hello\r\n250 Sender\r\n"
_READY = _HELLO + b"250 Primary\r\n250 Copy\r\n250 Blind\r\n354 Continue\r\n"


def _data(changes=None):
    return json.dumps(_SETTINGS | (changes or {})).encode()


def _script(replies, *, peer=b"synthetic", live=lambda: True):
    endpoint = ScriptedEndpoint(replies, peer)
    letter = message()
    with (
        patch.object(transport, "read_bytes", return_value=_data()),
        patch.object(smtplib.SMTP_SSL, "_get_socket", return_value=endpoint) as connect,
        patch.object(ssl.SSLContext, "load_default_certs"),
        patch("socket.create_connection", side_effect=AssertionError("No network")),
    ):
        relay = transport.read_supplier_mail(MagicMock(), _INSTANCE)
        outcome = handoff(relay, letter, live)
        connect.assert_called_once_with(_SETTINGS["host"], 465, 5)
        assert endpoint.closed
        return outcome, bytes(endpoint.sent), letter


def test_owner_binding_required_and_changed_configuration_cannot_open_a_socket():
    root = MagicMock()
    with patch.object(transport, "read_bytes", return_value=_data()) as read:
        relay = transport.read_supplier_mail(root, _INSTANCE)
        assert relay.current() and "example.invalid" not in repr(relay)
        read.return_value = _data({"sender": "new@example.invalid"})
        assert not relay.current()
        with patch.object(smtplib.SMTP_SSL, "_get_socket") as connect:
            assert handoff(relay, message(), lambda: True) == "blocked"
            connect.assert_not_called()
    (root / "kanban-supplier-mail.json").lstat.side_effect = FileNotFoundError
    assert transport.read_supplier_mail(root, _INSTANCE) is None


@pytest.mark.parametrize(
    "edit",
    [
        {"instance_id": str(uuid4())},
        {"host": "127.0.0.1"},
        {"sender": "bad"},
        {"port": 25},
        {"recipients": ["*@example.invalid"]},
        {"recipients": ["two@example.invalid"] * 2},
        {"recipients": []},
        {"username": "no"},
        {"server_certificate_sha256": "f"},
    ],
)
def test_rejects_unknown_or_ambiguous_enrollment(edit):
    with patch.object(transport, "read_bytes", return_value=_data(edit)), pytest.raises(ValueError):
        transport.read_supplier_mail(MagicMock(), _INSTANCE)


def test_private_copy_only_on_envelope_and_operation_id_in_message_id():
    outcome, raw, letter = _script(_READY + b"250 Accepted\r\n")
    assert outcome == "accepted"
    envelope, wire = raw.split(b"data\r\n", 1)
    assert envelope.lower().count(b"rcpt to:") == 3
    assert b"rcpt to:<blind@example.invalid>" in envelope.lower()
    assert b"blind@" not in wire and b"Bcc:" not in wire
    view = BytesParser(policy=policy.default).parsebytes(wire)
    assert str(view["To"]) == letter.to and str(view["Cc"]) == letter.cc[0]
    assert str(view["Subject"]) == letter.subject and letter.operation_id.hex in str(view["Message-ID"])
    assert "TEST message" in view.get_content()
    assert b"AUTH" not in raw and b"STARTTLS" not in raw


def test_partial_recipient_refusal_changed_peer_and_revocation_prevent_submission():
    outcome, raw, _ = _script(_HELLO + b"250 Primary\r\n250 Copy\r\n550 Blind refused\r\n")
    assert outcome == "refused" and b"data\r\n" not in raw
    outcome, raw, _ = _script(_READY, peer=b"wrong")
    assert outcome == "blocked" and not raw
    checks = iter([True, True, False])
    outcome, raw, _ = _script(_READY, live=lambda: next(checks))
    assert outcome == "blocked" and b"data\r\n" not in raw


def test_unknown_after_data_or_explicit_rejection_never_retries():
    outcome, raw, _ = _script(_READY)
    assert outcome == "uncertain" and raw.count(b"data\r\n") == 1
    for reply in (b"451 Later\r\n", b"550 No\r\n"):
        outcome, raw, _ = _script(_READY + reply)
        assert outcome == "refused" and raw.count(b"data\r\n") == 1


def test_normal_host_reads_only_optional_enrolled_supplier_route_without_contacting_a_provider(enrolled):  # noqa: F811
    root, database, _ = enrolled
    path = root / "backend" / "kanban-supplier-mail.json"
    with (
        patch("socket.create_connection", side_effect=AssertionError("No network")),
        patch.object(smtplib, "SMTP_SSL", side_effect=AssertionError("No SMTP on configuration")),
    ):
        assert configuration(root).supplier_relay is None
        path.write_bytes(_data({"instance_id": database["instance_id"]}))
        config = configuration(root)
        assert config.company_mail is None and config.task_alert_relay is None
        assert config.supplier_relay.instance_id == config.database.instance_id
        assert config.supplier_relay.recipients == ALLOWED and config.supplier_relay.current()
        assert "example.invalid" not in repr(config)
        path.write_bytes(_data({"instance_id": str(uuid4())}))
        assert not config.supplier_relay.current()
        with pytest.raises(ValueError):
            configuration(root)

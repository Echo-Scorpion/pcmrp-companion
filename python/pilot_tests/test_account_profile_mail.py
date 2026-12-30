"""No real recipients, service, database, or delivery provider."""

import sys
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "book_builder" / "service"))
    import account_profile_mail as mail
else:
    from book_builder.service import account_profile_mail as mail


class MailTests(unittest.TestCase):
    def setUp(self):
        self.database = SimpleNamespace(instance_id=uuid4())
        self.store = SimpleNamespace(database=self.database)
        self.stage = Mock(side_effect=lambda _, notice: notice.delivery_id)
        self.outbox = mail.ProfileOutbox(self.database.instance_id, self.stage)
        self.address = "Fake.person+test@example.invalid"
        self.sid = "S-1-5-21-1-2-3-1111"
        self.expires = datetime.now(UTC) + timedelta(minutes=15)

    def test_only_an_explicitly_bound_outbox_can_stage(self):
        self.assertIsNone(mail.bound(self.store))
        self.store.profile_outbox = mail.ProfileOutbox(uuid4(), self.stage)
        self.assertIsNone(mail.bound(self.store))
        self.store.profile_outbox = self.outbox
        self.assertIs(mail.bound(self.store), self.outbox)
        self.stage.assert_not_called()

    def test_private_single_recipient_message_has_no_link_or_grant(self):
        conn = object()
        self.outbox.queue(conn, self.address, "invite", self.expires, sid=self.sid)
        self.assertIs(self.stage.call_args.args[0], conn)
        notice = self.stage.call_args.args[1]
        self.assertEqual(notice.recipient, self.address)
        self.assertEqual(notice.expires_at, self.expires)
        self.assertNotIn(self.address, repr(notice))
        self.assertNotIn("http", notice.message)
        self.assertIn("does not grant", notice.message)
        self.assertIn("sign in", notice.message.lower())
        self.assertNotIn("password", notice.message.lower())

    def test_separate_codes_never_appear_in_object_descriptions_or_errors(self):
        conn = object()
        code = "1" * 32
        self.outbox.queue(conn, self.address, "remove", self.expires, code, sid=self.sid, challenge_id=uuid4())
        notice = self.stage.call_args.args[1]
        self.assertIn(code, notice.message)
        self.assertNotIn(code, repr(notice))
        self.assertNotIn("http", notice.message)
        for effect in (RuntimeError(code), lambda *_: uuid4()):
            self.stage.side_effect = effect
            with self.assertRaises(mail.OutboxUnavailable) as error:
                self.outbox.queue(conn, self.address, "remove", self.expires, code, sid=self.sid, challenge_id=uuid4())
            self.assertNotIn(code, str(error.exception))
            self.assertNotIn(self.address, str(error.exception))

    def test_rejects_header_injection_address_lists_and_display_names(self):
        for value in [
            "someone@example.invalid\r\nBCC: hidden@example.invalid",
            "other@example.invalid,person@example.invalid",
            "A <a@example.invalid>",
            "a..b@example.invalid",
            "a@localhost",
            "a@example-.invalid",
            "a@examp\u202ele.invalid",
            "a" * 65 + "@example.invalid",
        ]:
            with self.assertRaises(ValueError):
                mail.address(value)
        self.assertEqual(mail.address("A.B@EXAMPLE.INVALID"), "A.B@example.invalid")
        self.assertEqual(mail.address(self.address), self.address)


if __name__ == "__main__":
    unittest.main()

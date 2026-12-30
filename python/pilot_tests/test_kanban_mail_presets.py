"""Two private supplier email choices. All handoffs are in memory."""

from dataclasses import replace
from email import policy
from email.parser import BytesParser
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.kanban_reorder_mail import SupplierReceipt, SupplierRelay, handoff
from book_builder.service.kanban_reorder_transport import _wire
from book_builder.service.kanban_values import KanbanSupplier
from book_builder.service.lean_kanban import CardChange
from book_builder.service.lean_values import stored
from pilot_tests.test_kanban_integration import demo_card
from pilot_tests.test_kanban_reorder_mail import ALLOWED, message

SECOND = {
    "email": "spares@example.invalid",
    "to_more": ["parts@example.invalid"],
    "cc": ["shop@example.invalid"],
    "bcc": ["finance@example.invalid"],
    "subject": "Can you confirm the pack?",
    "message": "Please confirm the lead time.\nInclude freight.",
}
TERMS = {"email": "main@example.invalid", "second_email": SECOND}


def test_legacy_single_recipient_bytes_and_private_second_preset():
    old = stored(KanbanSupplier, {"email": TERMS["email"]})
    assert old.model_dump(mode="json") == dict(
        email=TERMS["email"], cc=[], bcc=[], links=[], currency=None, price=None, carriage=None
    )
    current = stored(KanbanSupplier, TERMS)
    assert current.second_email.model_dump(mode="json") == SECOND
    card = demo_card()
    card["supplier"] = TERMS
    card["design"]["qr_target"] = "supplier2"
    assert stored(CardChange, {"card": card, "expected_version": "0"}).card.supplier == current
    card["supplier"] = {"email": TERMS["email"]}
    with pytest.raises(ValidationError):
        stored(CardChange, {"card": card, "expected_version": "0"})


@pytest.mark.parametrize(
    "bad",
    [
        {"to_more": ["SPARES@example.invalid"]},
        {"to_more": ["FINANCE@example.invalid"]},
        {"to_more": [f"to{n}@example.invalid" for n in range(8)]},
        {"subject": "Ask\nBcc: secret"},
        {"subject": " "},
        {"subject": "a" * 256},
        {"message": "Colleague@example.invalid"},
        {"message": "\u200d"},
        {"message": "Details\n  Reply-to : someone"},
        {"message": "a" * 1001},
        {"email": None},
    ],
)
def test_no_duplicate_disclosures_or_hidden_headers_in_either_preset(bad):
    with pytest.raises(ValidationError):
        stored(KanbanSupplier, TERMS | {"second_email": SECOND | bad})
    with pytest.raises(ValidationError):
        stored(KanbanSupplier, SECOND | bad)


def test_every_primary_must_be_allowed_and_blind_copies_stay_off_both_headers():
    extra = "west@example.invalid"
    sent = []

    def queue(letter, _live):
        sent.append(letter)
        return SupplierReceipt(letter.operation_id, True)

    relay = SupplierRelay(uuid4(), ALLOWED, queue)
    request = replace(message(), to_more=(extra,))
    assert handoff(relay, request, lambda: True) == "blocked"
    assert not sent
    assert handoff(replace(relay, recipients=ALLOWED | {extra}), request, lambda: True) == "accepted"
    wire = _wire(SimpleNamespace(sender="shop@example.invalid"), sent[0])
    mime = BytesParser(policy=policy.default).parsebytes(wire)
    assert str(mime["To"]) == "vendor@example.invalid, west@example.invalid"
    assert str(mime["Cc"]) == "team@example.invalid"
    assert "Bcc" not in mime and b"blind" not in wire

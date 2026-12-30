"""Only synthetic, in-process handoffs. No transport, device, or SMTP connection."""

from uuid import uuid4

import pytest

from book_builder.service.kanban_reorder_mail import (
    SupplierLetter,
    SupplierReceipt,
    SupplierRelay,
    handoff,
)

ALLOWED = frozenset({"vendor@example.invalid", "team@example.invalid", "blind@example.invalid"})


def message():
    return SupplierLetter(
        uuid4(),
        "vendor@example.invalid",
        ("team@example.invalid",),
        ("blind@example.invalid",),
        "Reorder request for TEST",
        "TEST message",
    )


@pytest.mark.parametrize("outcome", ["accepted", "refused", "wrong", "invalid", "exception"])
def test_handoff_checks_exact_receipt_once_and_never_retries_or_logs(outcome, caplog):
    calls = []

    def receive(letter, _live):
        calls.append(letter.operation_id)
        if outcome == "exception":
            raise TimeoutError(letter.bcc)
        if outcome == "invalid":
            return {"accepted": True}
        return SupplierReceipt(uuid4() if outcome == "wrong" else letter.operation_id, outcome != "refused")

    letter = message()
    relay = SupplierRelay(uuid4(), ALLOWED, receive)
    assert handoff(relay, letter, lambda: True) == (outcome if outcome in {"accepted", "refused"} else "uncertain")
    assert calls == [letter.operation_id]
    assert "example.invalid" not in (repr(letter) + repr(relay) + caplog.text)
    assert "TEST" not in repr(letter)


@pytest.mark.parametrize("missing", sorted(ALLOWED))
def test_unapproved_destination_including_private_copy_blocks_the_whole_handoff(missing):
    relay = SupplierRelay(uuid4(), ALLOWED - {missing}, lambda *_: pytest.fail("unexpected handoff"))
    assert handoff(relay, message(), lambda: True) == "blocked"


@pytest.mark.parametrize(
    "allow", [frozenset(), frozenset({"*"}), frozenset({"a@example.org\r\nBcc: evil"}), set(ALLOWED)]
)
def test_relay_requires_explicit_immutable_individual_destinations(allow):
    with pytest.raises(ValueError):
        SupplierRelay(uuid4(), allow, lambda *_: None)

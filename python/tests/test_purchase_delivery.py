"""Purchasing posts only to a specifically qualified practice installation."""

from subprocess import TimeoutExpired
from uuid import uuid4

import pytest

from book_builder.service import purchase_delivery as delivery


def _intent(operation="issue_po"):
    data = {"operation_id": str(uuid4()), "operation": operation}
    if operation != "issue_po":
        data["po_number"] = "012345"
    if operation.endswith("_receipt"):
        data["receipt"] = {"receiver_number": "000125"}
    return data


def _evidence(**extra):
    return {
        "po_sha256": "a" * 64,
        "receiver_sha256": "b" * 64,
        "approved_document_sha256": "c" * 64,
        "balances": {"1_ONORDER": "10", "1_ONHAND": "2", "1_AREA7QTY": "0", "1_LASTPOCOST": "2", "1_COST": "2"},
        **extra,
    }


@pytest.mark.parametrize("target", [None, object()])
def test_database_and_other_writers_do_not_enable_purchasing(target):
    adapter = delivery.for_practice(target)
    assert delivery.posting_destination(adapter, ()) == "approval_only"
    assert delivery.posting_destination(adapter, ("issue_po",)) == "unverified"
    assert delivery.posting_destination(object(), ("issue_po",)) == "unverified"
    for transport in (delivery, adapter):
        assert not transport.available()
        assert transport.enabled_operations() == frozenset()
        assert not transport.supports("issue_po")
        assert transport.deliver(_intent())["status"] == "unavailable"
        assert transport.verify(_intent())["status"] != "verified"


@pytest.fixture
def practice(monkeypatch, tmp_path):
    writer = delivery.PracticeWriter(tmp_path, uuid4(), uuid4())
    writer.data = tmp_path / "UTEM-Practice"
    writer.target_id = str(uuid4())
    monkeypatch.setattr(writer, "admitted", lambda: True)
    transport = delivery.for_practice(writer)
    assert not transport.available()  # BOM enrollment alone cannot enable purchasing.
    monkeypatch.setattr(transport, "enabled_operations", lambda: {"issue_po", "receive_po"})
    return transport


def test_specific_authority_operation_and_identity_required(monkeypatch, practice):
    assert delivery.posting_destination(practice, ()) == "unverified"
    assert delivery.posting_destination(practice, practice.enabled_operations()) == "practice"
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: pytest.fail("unqualified write attempted"))
    assert practice.supports("issue_po")
    assert not practice.supports("cancel_po")
    assert not practice.supports("raw_sql")
    assert practice.deliver(_intent("cancel_po"))["status"] == "unavailable"
    assert practice.deliver({"operation": "issue_po", "operation_id": "../bad"})["status"] == "conflict"


def test_lost_reply_can_only_be_verified(monkeypatch, practice):
    commands = []
    intent = _intent()

    def native(_exe, _args, message):
        commands.append(message["mode"])
        assert message["intent"] == intent
        assert message["operation_id"] == intent["operation_id"]
        if len(commands) == 1:
            raise TimeoutExpired("practice", 90)
        return {
            "operation_id": intent["operation_id"],
            "status": "verified",
            "po_number": "012345",
            "evidence": _evidence(),
        }

    monkeypatch.setattr(delivery, "invoke_native", native)
    assert practice.deliver(intent)["status"] == "unknown"
    assert practice.verify(intent)["po_number"] == "012345"
    assert commands == ["apply", "verify"]


def test_incomplete_native_reply_is_never_a_success(monkeypatch, practice):
    intent = _intent("receive_po")
    reply = {**intent, "status": "verified", "po_number": "012345", "evidence": _evidence()}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: reply)
    assert practice.deliver(intent)["status"] == "unknown"
    reply["receiver_number"] = "013424"
    assert practice.verify(intent)["status"] == "verified"
    reply["operation_id"] = str(uuid4())
    assert practice.verify(intent)["status"] == "unknown"


def test_old_writer_cannot_apply_a_receipt_without_supporting_the_allocation(monkeypatch, practice):
    intent = _intent("receive_po") | {"freight_allocation": {"assigned": "0.00", "charge": "8.00"}}
    calls = []

    def older(_exe, _args, message):
        calls.append(message["mode"])
        assert message["mode"] != "apply", "An old writer would ignore the allocation and post anyway"
        return {**intent, "status": "conflict", "reason": "invalid_envelope"}

    monkeypatch.setattr(delivery, "invoke_native", older)
    assert practice.deliver(intent)["status"] == "conflict"
    assert practice.verify(intent)["status"] == "unknown"
    assert calls == ["apply_allocated_receipt", "verify"]


def test_historical_charge_readback_can_only_verify_the_original_order(monkeypatch, practice):
    intent = _intent("receive_po")
    reply = {**intent, "status": "verified", "receiver_number": "013424", "evidence": _evidence()}

    def read_only(_exe, _args, message):
        assert message["read_freight"] is True and message["mode"] == "verify"
        assert message["intent"] == intent
        return reply

    monkeypatch.setattr(delivery, "invoke_native", read_only)
    assert practice.read_freight(intent) is None
    reply["evidence"]["receiver_freight"] = {"013424": "8.00"}
    assert practice.read_freight(intent) == {"013424": "8.00"}
    reply["po_number"] = "000123"
    assert practice.read_freight(intent) is None


def test_exact_freight_must_be_read_back_on_the_receiver(monkeypatch, practice):
    intent = _intent("receive_po") | {"freight_allocation": {"assigned": "0.00", "charge": "8.00"}}
    reply = {**intent, "status": "verified", "receiver_number": "013424", "evidence": _evidence()}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: reply)
    assert practice.verify(intent)["status"] == "unknown"
    reply["evidence"]["freight_charged"] = "16.00"
    assert practice.verify(intent)["status"] == "unknown"
    reply["evidence"]["freight_charged"] = "8.00"
    assert practice.verify(intent)["status"] == "verified"


def test_return_requires_a_distinct_confirmed_debit(monkeypatch, practice):
    intent = _intent("reject_receipt")
    monkeypatch.setattr(practice, "enabled_operations", lambda: {"reject_receipt"})
    evidence = _evidence(debit_number="000125")
    reply = {**intent, "status": "verified", "receiver_number": "000125", "evidence": evidence}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: reply)
    assert practice.verify(intent)["status"] == "unknown"
    evidence["debit_number"] = "000126"
    assert practice.verify(intent)["status"] == "verified"


def test_acceptance_requires_the_same_order_receiver_and_transfer(monkeypatch, practice):
    intent = _intent("accept_receipt")
    monkeypatch.setattr(practice, "enabled_operations", lambda: {"accept_receipt"})
    evidence = _evidence(transfer_number="B00001")
    reply = {**intent, "status": "verified", "receiver_number": "000125", "evidence": evidence}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: reply)
    assert practice.verify(intent)["status"] == "verified"
    for field, value in (
        ("po_number", "123456"),
        ("receiver_number", "000126"),
        ("evidence", _evidence()),
        ("evidence", _evidence(transfer_number="bad")),
        ("evidence", {"transfer_number": "B00001"}),
        ("evidence", {**evidence, "balances": {}}),
        ("evidence", {**evidence, "po_sha256": "n/a"}),
    ):
        original = reply[field]
        reply[field] = value
        assert practice.verify(intent)["status"] == "unknown", field
        reply[field] = original


@pytest.mark.parametrize("status", ["conflict", "unavailable"])
def test_no_proof_during_readback_never_invites_a_retry(monkeypatch, practice, status):
    intent = _intent()
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: {**intent, "status": status})
    assert practice.verify(intent)["status"] == "unknown"


@pytest.mark.parametrize("operation", ["issue_po", "receive_po"])
def test_busy_before_posting_is_actionable_but_readback_remains_uncertain(monkeypatch, practice, operation):
    intent = _intent(operation)
    busy = {**intent, "status": "conflict", "reason": "pcmrp_busy"}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: busy)
    assert practice.deliver(intent)["reason"] == "pcmrp_busy"
    assert practice.verify(intent)["status"] == "unknown"
    busy["status"] = "unknown"
    assert practice.deliver(intent)["status"] == "unknown"
    assert "reason" not in practice.deliver(intent)


def test_only_known_refusals_for_the_same_apply_can_explain_a_declined_receipt(monkeypatch, practice):
    intent = _intent("receive_po")
    reply = {**intent, "status": "conflict", "reason": "duplicate_packing_slip"}
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: reply)
    assert practice.deliver(intent)["reason"] == "duplicate_packing_slip"
    reply["reason"] = "received_freight"
    assert practice.deliver(intent)["reason"] == "received_freight"
    assert "reason" not in practice.verify(intent)
    reply["reason"] = "driver diagnostic with a local file path"
    assert "reason" not in practice.deliver(intent)
    reply.update(operation_id=str(uuid4()), reason="duplicate_packing_slip")
    assert practice.deliver(intent)["status"] == "unknown"
    assert "reason" not in practice.deliver(intent)

"""Exercise detached Purchasing. Native I/O and database access stop at in-memory spies."""

from contextlib import nullcontext
from copy import deepcopy
from datetime import date
from itertools import product
from subprocess import TimeoutExpired
from types import SimpleNamespace
from uuid import UUID

import pytest

from book_builder.service import purchase_delivery as delivery
from book_builder.service import purchase_dispatch as dispatch
from book_builder.service import purchase_operations as operations
from book_builder.service.purchase_values import PurchaseConflict

APPROVAL = ("issue_po", "amend_po", "cancel_po")
RECEIVING = ("receive_po", "accept_receipt", "reject_receipt", "correct_receipt")
ACTIONS = APPROVAL + RECEIVING
STOCK = ("ONORDER", "ONHAND", "AREA7QTY", "LASTPOCOST", "COST")
KEY = "00000000-0000-4000-8000-000000000001"
LINE = UUID("00000000-0000-4000-8000-000000000002")


def _pair(action, count=1):
    intent = {
        "operation": action,
        "operation_id": KEY,
        "po_number": None if action == "issue_po" else "000015",
        "lines": [{"part_number": f"PART-{i}"} for i in range(count)],
        "actor_name": "Synthetic operator",
        "reason": "Review",
    }
    evidence = {
        "po_sha256": "a" * 64,
        "receiver_sha256": "b" * 64,
        "approved_document_sha256": "C" * 64,
        "balances": {f"{i}_{name}": f"{i}.001" for i in range(1, count + 1) for name in STOCK},
    }
    reply = {"operation_id": KEY, "status": "verified", "po_number": "000015", "evidence": evidence}
    if action in RECEIVING:
        reply["receiver_number"] = "000020"
        intent["receipt"] = {
            "line_id": str(LINE),
            "stock_quantity": "1",
            "packing_slip": "S-1",
            "received_date": "2026-01-05",
            "receiver_number": None if action == "receive_po" else "000020",
            "area": {"correct_receipt": "Hold", "reject_receipt": "Return"}.get(action, "Stores"),
        }
    if action == "receive_po":
        intent["freight_allocation"] = {"assigned": "4.50", "charge": "0.00"}
        evidence["freight_charged"] = "0.00"
    if action == "accept_receipt":
        evidence["transfer_number"] = "A00001"
    if action == "reject_receipt":
        evidence["debit_number"] = "000021"
    return intent, reply


@pytest.fixture
def bridge(monkeypatch, tmp_path):
    # No installed component. Supply only the operation list and native reply.
    writer = SimpleNamespace(target_id="synthetic", enrollment=tmp_path, data=tmp_path / "absent")
    transport = delivery.for_practice(writer)
    calls, responses = [], []

    def native(_exe, _args, message):
        calls.append(message)
        answer = responses.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(delivery, "invoke_native", native)
    monkeypatch.setattr(transport, "enabled_operations", lambda: frozenset(ACTIONS))
    return transport, calls, responses


def test_each_posting_decision_requires_the_original_grant_and_an_admitted_verb(monkeypatch):
    assert operations.POSTING_OPERATIONS == set(ACTIONS)
    monkeypatch.setattr(delivery, "invoke_native", lambda *_: pytest.fail("No qualified writer"))
    for purchasing, approve, receive in product([False, True], repeat=3):
        access = SimpleNamespace(purchasing=purchasing, approve_purchases=approve, receive_purchases=receive)
        expected = (APPROVAL if approve else ()) + (RECEIVING if receive else ())
        assert operations.verification_operations(access) == (sorted(expected) if purchasing else [])
    for target in (None, object()):
        adapter = delivery.for_practice(target)
        assert not dispatch.support(adapter).available
        assert delivery.posting_destination(adapter, ()) == "approval_only"
        for action in ACTIONS:
            intent, _ = _pair(action)
            assert delivery.posting_destination(adapter, (action,)) == "unverified"
            assert not adapter.supports(action)
            assert dispatch._deliver(adapter, intent, verify=False) == {"status": "unavailable"}
            assert dispatch._deliver(adapter, intent, verify=True) == {"status": "unknown"}


@pytest.mark.parametrize("action", ACTIONS)
def test_lost_posting_stays_uncertain_through_readback_until_one_matching_confirmation(bridge, monkeypatch, action):
    adapter, calls, answers = bridge
    intent, complete = _pair(action)
    original = deepcopy(intent)
    line = SimpleNamespace(line_id=LINE, stock_quantity="6", units_per_purchase="2")
    held = SimpleNamespace(
        line_id=LINE,
        receiver_number="000020",
        stock_quantity="4",
        operation="receive_po",
        area="Hold",
        packing_slip="S-1",
        received_date=date(2026, 1, 5),
    )
    receipts = (held,) if action in RECEIVING[1:] else ()
    store = SimpleNamespace(transaction=lambda **_: nullcontext(None), state=lambda *_args, **_kw: {})
    current = {"order_id": 1, "status": "sending", "intent": deepcopy(original)}
    grants, journal, retired = [], [], []
    monkeypatch.setattr(dispatch, "authorize_permission", lambda _, _actor, permission: grants.append(permission))
    monkeypatch.setattr(dispatch, "current_version", lambda *_: current)
    monkeypatch.setattr(dispatch, "document_of", lambda _: SimpleNamespace(lines=[line]))
    monkeypatch.setattr(dispatch, "order_detail", lambda _, row: row)
    monkeypatch.setattr(dispatch, "receipts", lambda *_: receipts)
    monkeypatch.setattr(dispatch, "retire_dates", lambda *_: retired.append(action))

    def record(_connection, _actor, _prior, **change):
        journal.append(change)
        current.update(change)

    monkeypatch.setattr(dispatch, "append_order", record)
    answers.extend(
        [
            TimeoutExpired("synthetic", 1),
            complete | {"status": "conflict", "reason": "pcmrp_busy"},
            complete | {"status": "unavailable"},
            complete | {"operation_id": str(LINE)},
            complete,
            complete,
        ]
    )
    first = dispatch._deliver(adapter, intent, verify=False)
    dispatch._settle(None, None, current, intent, first)
    verification = {"action": "verify", "order_id": 1, "intent": intent, "evidence": {}}
    for _ in range(4):
        assert current["status"] == "uncertain" and current["action"] == "unknown"
        assert current["po_number"] is current["verified_id"] is None
        assert current["intent"] == original and not retired
        dispatch.dispatch(store, adapter, None, verification, None, None, None)
    expected = "cancelled" if action == "cancel_po" else "partial" if action in RECEIVING else "open"
    assert current["status"] == expected and current["action"] == action
    assert current["verified_id"] == UUID(KEY)
    assert current["po_number"] == "000015"
    assert current["issue"] == (action in ("issue_po", "amend_po"))
    # A second confirmation arriving after settlement cannot append a second receipt.
    dispatch.dispatch(store, adapter, None, verification, None, None, None)
    assert [entry["action"] for entry in journal] == ["unknown"] * 4 + [action]
    assert retired == [action]
    assert grants == ["approve_purchases" if action in APPROVAL else "receive_purchases"] * 10
    applied = "apply_allocated_receipt" if action == "receive_po" else "apply"
    assert [item["mode"] for item in calls] == [applied] + ["verify"] * 5
    assert all(item["operation_id"] == KEY and item["intent"] == original for item in calls)
    assert not answers


def _faults(action, reply):
    yield reply | {"operation_id": str(LINE)}
    yield reply | {"po_number": "12345"}
    if action != "issue_po":
        yield reply | {"po_number": "000016"}
    evidence = reply["evidence"]
    for key in ("po_sha256", "receiver_sha256", "approved_document_sha256"):
        for invalid in ("a" * 63, "Z" * 64, None):
            yield reply | {"evidence": evidence | {key: invalid}}
    for key in evidence["balances"]:
        incomplete = evidence["balances"].copy()
        del incomplete[key]
        yield reply | {"evidence": evidence | {"balances": incomplete}}
    if action in RECEIVING:
        yield reply | {"receiver_number": None}
        if action != "receive_po":
            yield reply | {"receiver_number": "000019"}
    if action == "receive_po":
        for charge in (None, "0", "4.50"):
            yield reply | {"evidence": evidence | {"freight_charged": charge}}
    if action == "accept_receipt":
        for transfer in (None, "000001", "a00001", "A0001", "A00001\n"):
            yield reply | {"evidence": evidence | {"transfer_number": transfer}}
    if action == "reject_receipt":
        for debit in (None, "000020", "00001"):
            yield reply | {"evidence": evidence | {"debit_number": debit}}


@pytest.mark.parametrize("action", ACTIONS)
def test_each_native_proof_component_is_necessary_across_both_verbs(bridge, action):
    adapter, _, answers = bridge
    for count, verifying in product((1, 25, 26), [False, True]):
        intent, reply = _pair(action, count)
        answers.append(reply)
        outcome = dispatch._deliver(adapter, intent, verifying)
        if count > 25:
            assert outcome == {"status": "unknown"}
            continue
        assert outcome["status"] == "verified" and outcome["evidence"] == reply["evidence"]
        for broken in _faults(action, reply):
            answers.append(broken)
            assert dispatch._deliver(adapter, intent, verifying) == {"status": "unknown"}


def test_only_a_matched_apply_refusal_can_report_no_change(bridge):
    adapter, _, answers = bridge
    for action, verifying, ours, status, reason in product(
        ACTIONS, [False, True], [False, True], ["conflict", "unavailable"], ["pcmrp_busy", "private detail"]
    ):
        intent, _ = _pair(action)
        answers.append({"operation_id": KEY if ours else str(LINE), "status": status, "reason": reason})
        expected = {"status": status if ours and not verifying else "unknown"}
        if expected["status"] == "conflict" and reason == "pcmrp_busy":
            expected["reason"] = reason
        assert dispatch._deliver(adapter, intent, verifying) == expected


def test_only_supplier_dependent_writes_wait_for_a_current_source(monkeypatch):
    def read(*_):
        reads.append(True)
        return SimpleNamespace(outcome=outcome, overdue=overdue)

    monkeypatch.setattr(dispatch, "_purchase_check", read)
    for action, verifying, outcome, overdue in product(
        ACTIONS, [False, True], ["published", "unchanged", "failed", "unverified"], [False, True]
    ):
        reads = []
        needs_check = action in ("issue_po", "amend_po") and not verifying
        row = {"action": "verify" if verifying else action, "intent": {"operation": action}}
        if needs_check and (overdue or outcome not in ("published", "unchanged")):
            with pytest.raises(PurchaseConflict, match="^source_unverified$"):
                dispatch.require_current_source(None, None, row)
        else:
            dispatch.require_current_source(None, None, row)
        assert reads == ([True] if needs_check else [])


def test_supplier_snapshot_must_agree_at_approval_lookup_and_final_dispatch(monkeypatch, bridge):
    adapter, calls, answers = bridge
    settled = []
    monkeypatch.setattr(dispatch, "authorize_permission", lambda *_: None)
    monkeypatch.setattr(dispatch, "enforce_amount", lambda *_, **_kw: None)
    monkeypatch.setattr(dispatch, "document_of", lambda *_: None)
    monkeypatch.setattr(dispatch, "_purchase_check", lambda *_: SimpleNamespace(outcome="published", overdue=False))
    monkeypatch.setattr(dispatch, "order_detail", lambda _, current: current)
    monkeypatch.setattr(dispatch, "_settle", lambda _, _actor, _current, _intent, result: settled.append(result))
    state = {}
    row = {"action": "issue", "order_id": 1, "status": "sending"}
    monkeypatch.setattr(dispatch, "current_version", lambda *_: row)
    store = SimpleNamespace(transaction=lambda **_: nullcontext(None), state=lambda *_args, **_kw: state)
    for operation, approved, lookup, active in product(
        ("issue_po", "amend_po"), ("old", "new"), (None, "old", "new"), ("old", "new")
    ):
        row["intent"], reply = _pair(operation)
        state["active_generation"] = active
        permitted = approved == lookup == active
        if permitted:
            answers.append(reply)
        dispatch.dispatch(store, adapter, None, row, lambda *_, snapshot=lookup: snapshot, approved, None)
        assert len(calls) == int(permitted)
        assert settled.pop()["status"] == ("verified" if permitted else "supplier_unavailable")
        calls.clear()
    assert not answers and not settled

"""Purchase history joins use retained identities, never prices, quantities or dates."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

from book_builder.service.purchase_trace import trace_event


def source():
    line = str(uuid4())
    return {
        "revision": 12,
        "recorded_at": datetime(2026, 12, 17, tzinfo=UTC),
        "actor_name": "Buyer",
        "action": "receive_po",
        "status": "partial",
        "reason": "",
        "issued_revision": 8,
        "po_number": "002071",
        "document": {
            "supplier_id": "V1",
            "lines": [
                {
                    "line_id": line,
                    "part_number": "COMP",
                    "request_id": "101",
                    "stock_quantity": "10",
                    "stock_unit": "EA",
                    "offer": {"part_number": "COMP", "supplier_id": "V1", "reference": "Q-11", "revision": "2"},
                },
                {
                    "line_id": str(uuid4()),
                    "part_number": "OTHER",
                    "request_id": "102",
                    "stock_quantity": "10",
                    "stock_unit": "EA",
                    "offer": {"part_number": "OTHER", "supplier_id": "V1", "reference": "Q-11", "revision": "2"},
                },
            ],
        },
        "intent": {"operation": "receive_po", "receipt": {"line_id": line}},
        "evidence": {"status": "verified", "po_number": "002071", "receiver_number": "000018"},
    }


def test_exact_receiver_identity_and_matching_selected_line_are_required():
    row = source()
    receipt = SimpleNamespace(
        operation="receive_po",
        posted_revision="12",
        receiver_number="000018",
        line_id=row["intent"]["receipt"]["line_id"],
        debit_number=None,
    )
    event = trace_event(row, receipt)
    assert event.verified and event.receiver_number == "000018" and event.issued_revision == "8"
    (quote,) = event.quotes
    assert quote.request_id == "101" and quote.reply_revision == "2" and quote.reference == "Q-11"
    assert quote.supplier_id == "V1" and quote.part_number == "COMP"
    for changed in (
        row | {"revision": 13},
        row | {"action": "correct_receipt"},
        row | {"po_number": "002072"},
        row | {"status": "uncertain", "action": "unknown"},
        row | {"evidence": row["evidence"] | {"status": "unknown"}},
        row | {"evidence": row["evidence"] | {"receiver_number": "000019"}},
        row | {"intent": {"operation": "receive_po", "receipt": {"line_id": str(uuid4())}}},
    ):
        uncertain = trace_event(changed, receipt)
        assert not uncertain.verified and not uncertain.receiver_number
    assert not trace_event(row, None).verified


def test_a_missing_or_mismatched_offer_never_gets_a_link_based_on_a_similar_reference():
    row = source()
    row.update(action="amend_po", intent={"operation": "amend_po"}, issued_revision=12)
    row["document"]["lines"][0]["offer"]["supplier_id"] = "V2"
    event = trace_event(row, None)
    assert event.verified and [link.request_id for link in event.quotes] == ["102"]
    row["document"]["lines"][1]["offer"]["part_number"] = "COMP"
    assert not trace_event(row, None).quotes


def test_inspection_links_the_exact_held_receiver_and_recorded_stores_transfer():
    row = source()
    row["action"] = row["intent"]["operation"] = "accept_receipt"
    row["intent"]["receipt"]["receiver_number"] = "000018"
    row["evidence"]["evidence"] = {"transfer_number": "T00001"}
    receipt = SimpleNamespace(
        operation="accept_receipt",
        posted_revision="12",
        receiver_number="000018",
        line_id=row["intent"]["receipt"]["line_id"],
        debit_number=None,
        transfer_number="T00001",
    )
    assert trace_event(row, receipt).verified
    row["intent"]["receipt"]["receiver_number"] = "000019"
    assert not trace_event(row, receipt).verified
    row["intent"]["receipt"]["receiver_number"] = "000018"
    row["evidence"]["evidence"]["transfer_number"] = "T00002"
    assert not trace_event(row, receipt).verified


def test_return_response_belongs_to_its_own_revision_and_never_proves_payment():
    row = source()
    row.update(
        action="resolve_credit",
        intent=None,
        evidence={"debit_number": "000301", "credit": {"resolution": "credit_received", "reference": "CR-4"}},
    )
    event = trace_event(row, None)
    assert event.debit_number == "000301"
    assert event.credit.reference == "CR-4"
    assert not event.verified and not event.receiver_number and not event.quotes
    assert "payment" not in event.model_dump_json()

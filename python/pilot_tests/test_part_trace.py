"""Synthetic evidence only. Exercise the read model without opening a service database."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.part_trace import (
    EVENT_LIMIT,
    OperatorTraceQuery,
    classification,
    engineering,
    publication,
    purchase,
    timeline,
)

NOW = datetime(2026, 12, 24, 10, 0, tzinfo=UTC)
CONTEXT = {"instance_id": str(uuid4()), "actor_sid": "S-1-5-21-1-2-3-1000"}
PROPOSAL = str(uuid4())


def evidence(**extra):
    return {"at": NOW, "revision": 7, "actor_sid": "hidden", "actor_name": "private", **extra}


def test_four_feeds_preserve_their_own_evidence_and_never_return_account_fields():
    types = [evidence(part_type="Assembly")]
    ecns = [
        evidence(
            at=NOW + timedelta(minutes=1), action="part_ecn_submit", proposal=PROPOSAL,
            status="submitted", reason="New tooling",
        )
    ]
    orders = [
        evidence(at=NOW + timedelta(minutes=2), order_id=10, action="revise", status="draft", reason="Change quantity")
    ]
    captures = [
        evidence(
            at=NOW + timedelta(minutes=3),
            captured_at="2026-12-24T04:00:00-05:00",
            observations={"onhand": [4, 7], "unexpected": ["private", "hidden"]},
        )
    ]
    events, more = timeline(types, ecns, orders, captures)
    assert not more
    assert [e.kind for e in events] == ["publication", "purchase", "part_ecn", "classification"]
    assert "On hand 4 → 7" in events[0].summary
    assert "09:00" in events[0].summary
    assert events[1].order_id == "10" and events[1].reason == "Change quantity"
    assert events[2].proposal_id == PROPOSAL and events[2].reason == "New tooling"
    assert "Assembly" in events[3].summary and events[3].reason is None
    assert "private" not in str(events) and "hidden" not in str(events)


@pytest.mark.parametrize(
    "reason",
    [
        "Production / operators",
        r"TEST\account",
        "password abc",
        "S-1-5-21-1-2-3-1000",
        "email@example.invalid",
        "https://example.invalid",
        "test\nsecond line",
        "abc\u202eevil",
        "x" * 201,
    ],
)
def test_redact_unreviewed_text_and_classification_names(reason):
    rows = [
        engineering(evidence(action="part_ecn_return", reason=reason, proposal=PROPOSAL)),
        purchase(evidence(action="return", status="draft", reason=reason, order_id=12)),
        classification(evidence(part_type=reason)),
    ]
    for row in rows:
        assert reason not in row.model_dump_json()
        assert "withheld" in (row.reason or row.summary).lower()


def test_resolving_a_part_correction_links_the_proposal_and_shows_only_its_new_decision():
    def closed(at, reason, proposal=PROPOSAL):
        decision = {"proposal_id": proposal, "reason": reason, "at": at, "actor": "private"}
        return {"open": False, "decisions": [decision]}

    current = closed("2026-12-24T09:59:59Z", "Moved the slots")
    previous = closed("2026-12-24T09:59:00Z", "Older reason")
    different = closed("2026-12-24T10:00:00Z", "Different proposal", str(uuid4()))
    resolved = evidence(
        action="part_ecn_resolve", status="submitted", proposal=PROPOSAL,
        corrections=[current, different, previous], reason="Original ECN reason",
    )
    event = timeline([], [resolved], [], [])[0][0]
    assert event.summary == "Correction resolved" and event.proposal_id == PROPOSAL
    assert event.reason == "Moved the slots" and "private" not in event.model_dump_json()
    assert engineering(resolved | {"corrections": [different]}).reason is None
    assert engineering(resolved | {"corrections": [current, current]}).reason is None
    unsafe = closed("2026-12-24T09:59:59Z", "password abc")
    assert "withheld" in engineering(resolved | {"corrections": [unsafe]}).reason
    returned = resolved | {"action": "part_ecn_return", "status": "returned"}
    older = timeline([], [returned, resolved], [], [])[0][1]
    assert older.reason == event.reason and older.proposal_id is None


def test_unknown_events_do_not_imply_posting_or_engineering_approval():
    ecn = engineering(evidence(action="part_ecn_surprise", proposal="bad", reason="private"))
    order = purchase(evidence(action="surprise", status="approved", reason="private", order_id=42))
    for item in (ecn, order):
        assert "Unknown" in item.summary and "surprise" not in item.summary
        assert not item.reason
    assert ecn.proposal_id is None
    active = purchase(evidence(action="receive_po", status="sending", reason="", order_id=1))
    assert "unconfirmed" in active.summary.lower()
    assert "cleared" in classification(evidence(part_type=None)).summary
    source = publication(evidence(captured_at="invalid", observations={}))
    assert "unknown" in source.summary and "No stock change recorded" in source.summary


def test_a_returned_ecn_keeps_the_history_but_cannot_open_a_different_proposal_in_the_queue():
    submitted = evidence(action="part_ecn_submit", proposal=PROPOSAL, reason="Reason", status="submitted")
    returned = submitted | {"action": "part_ecn_return", "status": "returned"}
    preliminary = submitted | {"action": "part_ecn_save", "status": "preliminary", "proposal": str(uuid4())}
    events, _ = timeline([], [preliminary, returned, submitted], [], [])
    assert len(events) == 3 and all(event.proposal_id is None for event in events)
    assert timeline([], [submitted], [], [])[0][0].proposal_id == PROPOSAL


def test_each_feed_is_bounded_and_reads_bind_to_one_exact_normalized_part():
    types = [evidence(revision=i + 1, part_type="Assembly") for i in range(EVENT_LIMIT + 1)]
    events, more = timeline(types, [], [], [])
    assert more and len(events) == EVENT_LIMIT
    query = OperatorTraceQuery(expected_context=CONTEXT, part_number="  example-1 ")
    assert query.part_number == "EXAMPLE-1"
    for payload in [{"part_number": " "}, {"part_number": "P", "include_purchases": True}]:
        with pytest.raises(ValidationError):
            OperatorTraceQuery(expected_context=CONTEXT, **payload)

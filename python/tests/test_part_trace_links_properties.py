"""Bounded part-history projections for the ECN links an operator can follow."""

from datetime import UTC, datetime, timedelta
from itertools import product

from book_builder.service.part_trace import timeline

START = datetime(2026, 12, 1, tzinfo=UTC)
DRAFT = (("part_ecn_save", "preliminary"),)
SUBMITTED = (*DRAFT, ("part_ecn_submit", "submitted"))
CORRECTED = (*SUBMITTED, ("part_ecn_resolve", "submitted"))
APPROVED = (*CORRECTED, ("part_ecn_approve", "approved"))
QUEUED = (*APPROVED, ("part_ecn_queue", "approved"))
RETRY = (*QUEUED, ("part_ecn_result", "approved"))
RELEASED = (*QUEUED, ("part_ecn_verify", "verified"))
RETURNED = (*SUBMITTED, ("part_ecn_return", "returned"))
RETURNED_AFTER_APPROVAL = (*APPROVED, ("part_ecn_return", "returned"))

# Expected queue destinations are assigned to whole business histories. A return
# closes the old proposal. Further work is recorded under a different identity.
PAST = ((DRAFT, False), (RETURNED, False), (RETURNED_AFTER_APPROVAL, False), (RELEASED, True))
CURRENT = (*PAST, (SUBMITTED, True), (CORRECTED, True), (APPROVED, True), (QUEUED, True), (RETRY, True))


def proposal_id(revision):
    return f"abc12345-1234-4567-89ab-{revision:012x}"


def history(proposals):
    rows = []
    for revision, steps in enumerate(proposals, 1):
        for action, status in steps:
            rows.append(
                dict(
                    at=START + timedelta(microseconds=len(rows)),
                    revision=revision,
                    action=action,
                    status=status,
                    proposal=proposal_id(revision),
                )
            )
    # trace_queries reads the newest 17 Engineering events to display at most 16.
    return rows[::-1][:17]


def test_part_history_links_follow_each_proposal_across_returns_and_the_page_boundary():
    for (past, past_open), (current, current_open) in product(PAST, CURRENT):
        for gap in (0, 15 - len(current), 16 - len(current), 17 - len(current)):
            # Additional Preliminary saves move the old proposal through and beyond
            # the display boundary without changing whether its own ECN can open.
            rows = history([past, *([DRAFT] * gap), current])
            events, more = timeline([], rows, [], [])
            current_revision = gap + 2
            expected = [(str(current_revision), proposal_id(current_revision) if current_open else None)] * len(current)
            expected.extend((str(revision), None) for revision in range(current_revision - 1, 1, -1))
            expected.extend([("1", proposal_id(1) if past_open else None)] * len(past))
            assert [(event.revision, event.proposal_id) for event in events] == expected[:16], (past, current, gap)
            assert more == (len(expected) > 16)


def test_unusable_part_history_ids_never_borrow_a_reviewable_neighbor():
    valid = proposal_id(2)
    for steps, invalid in product(
        (SUBMITTED, CORRECTED, APPROVED, QUEUED, RETRY, RELEASED),
        (None, "", valid.upper(), valid[:-1], valid + " "),
    ):
        rows = history([RELEASED, steps])
        for row in rows:
            if row["revision"] == 2:
                row["proposal"] = invalid
        events, more = timeline([], rows, [], [])
        assert not more
        assert [event.proposal_id for event in events] == [None] * len(steps) + [proposal_id(1)] * len(RELEASED)

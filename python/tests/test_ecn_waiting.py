"""ECN ordering is stable before pagination and never changes review state."""

from book_builder.service.ecn_queue_values import EcnDependency
from book_builder.service.ecn_waiting import child_bom_dependency, child_bom_index, order_queue, waiting_role


def test_older_blocked_draft_does_not_hide_the_next_actionable_decision():
    blocked = dict(
        proposal_id="B",
        status="preliminary",
        waiting_since="2026-12-01T10:00:00+00:00",
        dependencies=[{"requirement": "approval"}],
    )
    first = dict(proposal_id="A", status="submitted", waiting_since="2026-12-10T09:00:00+00:00")
    second = dict(proposal_id="C", status="submitted", waiting_since="2026-12-10T10:00:00+00:00")
    items = [second, blocked, first]
    order_queue(items, "submitted", "actionable")
    assert items == [first, second, blocked]
    order_queue(items, "submitted", "oldest")
    assert items == [blocked, first, second]
    order_queue(items, "submitted", "newest")
    assert items == [second, first, blocked]
    assert first["status"] == "submitted" and waiting_role(first) == "Engineering approver"
    assert waiting_role({"status": "approved"}) == "Release operator"
    assert waiting_role({"status": "verified"}) is None


def test_waiting_on_an_approved_child_uses_the_release_ready_revision_of_its_own_series():
    def item(status, series, revision):
        return dict(
            kind="bom",
            part_number="CHILD",
            source_revision=series,
            revision=revision,
            proposal_id=f"{series}-{revision}",
            status=status,
        )

    rows = [
        item("approved", "A", 6),
        item("submitted", "B", 4),
        item("approved", "B", 2),
        item("verified", "B", 1),
        item("submitted", "C", 3),
    ]
    for order in (rows, reversed(rows)):
        index = child_bom_index(order)
        for series, requirement, status, role, revision in (
            ("B", "approval", "approved", "Release operator", 2),
            ("B", "capture", "verified", "Source capture", 1),
            ("C", "approval", "submitted", "Engineering approver", 3),
            ("D", "approval", "preliminary", "Engineering editor", None),
            ("B", "changed", None, "Engineering editor", None),
        ):
            blocker = child_bom_dependency(index, "CHILD", series, requirement)
            assert waiting_role(dict(status="preliminary", dependencies=[blocker])) == role
            target = EcnDependency.model_validate(blocker)
            assert target.status == status
            if revision:
                assert target.proposal_id == f"{series}-{revision}"
                assert target.bom_target.model_dump() == dict(
                    parent_part_number="CHILD", source_revision=series, revision=revision
                )
            else:
                assert target.proposal_id is None and target.bom_target is None
